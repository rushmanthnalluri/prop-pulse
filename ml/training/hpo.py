"""Richer hyperparameter search + nested-CV comparison (README 'Planned improvements').

Wave-3 training (``ml.training.train_regression``) tuned with small budgets —
a 13-point alpha grid for Ridge/Lasso and ``n_iter=8`` RandomizedSearchCV for
the tree models. This module re-searches the tuned regression candidates with
a budget of at least DOUBLE that (default 26 sampled configurations per
candidate) over wider, continuous search spaces, then prices each tuned
candidate with **nested CV** on the TRAIN split only (outer KFold; the
val/test rows are never loaded here), yielding an unbiased RMSLE estimate per
candidate that is comparable against the shipped champion configuration
(ridge, alpha=100) evaluated under the identical outer folds.

Nothing is persisted under ``models/`` and no champion is touched — results
are logged to the MLflow experiment ``hpo-nested-cv`` (one run per candidate)
and printed as a compact table for ``reports/HPO_NESTED_CV.md``.

Run: ``python -m ml.training.hpo --budget 26 --outer-folds 3``
"""
from __future__ import annotations

import argparse
import logging
import time
from typing import Any

import numpy as np
import pandas as pd
from scipy.stats import loguniform, randint, uniform
from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import Ridge
from sklearn.model_selection import KFold, RandomizedSearchCV, cross_val_score
from xgboost import XGBRegressor

from ml.paths import FEATURE_LIST_PATH, RANDOM_SEED
from ml.tracking import feature_version, log_dict_artifact, track_run
from ml.training.train_regression import CV, SCORING, load_model_frame, make_pipeline

logger = logging.getLogger(__name__)

#: Dedicated experiment — wave-3 runs live under ``regression``; never reuse it.
EXPERIMENT_NAME = "hpo-nested-cv"

#: Default sampled configurations per candidate. Wave-3 budgets: 13-point
#: ridge grid, n_iter=8 for trees — 26 is 2x the largest of those.
DEFAULT_BUDGET = 26
DEFAULT_OUTER_FOLDS = 3

#: Shipped regression champion configuration (models/regression/metrics.json,
#: wave 3). Evaluated as a fixed config — no inner search — under the same
#: outer folds as the tuned candidates.
CHAMPION_CONFIG: dict[str, Any] = {"name": "ridge", "params": {"alpha": 100.0}}


def build_search_spaces() -> dict[str, dict[str, Any]]:
    """Randomized-search spaces for the wave-3 tuned candidates (wider, continuous).

    Each entry is ``{"estimator": ..., "param_distributions": {...}}`` with
    pipeline-prefixed (``model__``) keys. Estimator ``n_jobs=1`` — parallelism
    lives at the search level to avoid oversubscription. Only candidates that
    wave 3 actually tuned are included (linear has no hyperparameters; lasso
    adds nothing over ridge for this comparison).
    """
    return {
        "ridge": {
            "estimator": Ridge(max_iter=10000),
            "param_distributions": {
                # wave 3: 13-point grid over [1e-3, 1e3] — here continuous, wider.
                "model__alpha": loguniform(1e-2, 1e4),
            },
        },
        "xgboost": {
            "estimator": XGBRegressor(
                tree_method="hist", random_state=RANDOM_SEED, n_jobs=1
            ),
            "param_distributions": {
                # wave 3 fixed n_estimators=500, learning_rate=0.05,
                # subsample=colsample_bytree=0.8 — all now searched.
                "model__n_estimators": randint(200, 801),
                "model__learning_rate": loguniform(0.01, 0.2),
                "model__max_depth": randint(2, 9),
                "model__min_child_weight": randint(1, 8),
                "model__subsample": uniform(0.5, 0.5),
                "model__colsample_bytree": uniform(0.5, 0.5),
                "model__reg_lambda": loguniform(0.1, 100.0),
            },
        },
        "random_forest": {
            "estimator": RandomForestRegressor(
                n_estimators=300, n_jobs=1, random_state=RANDOM_SEED
            ),
            "param_distributions": {
                "model__max_depth": [None, 10, 20, 30, 40],
                "model__min_samples_leaf": [1, 2, 4, 8],
                "model__max_features": [0.2, 0.3, 0.5, 0.7, 1.0],
            },
        },
    }


def _native(params: dict[str, Any]) -> dict[str, Any]:
    """Convert numpy scalars in a params dict to plain Python types for JSON."""
    return {k: (v.item() if isinstance(v, np.generic) else v) for k, v in params.items()}


def tune_candidate(
    name: str,
    X: pd.DataFrame,
    y: pd.Series,
    space: dict[str, Any],
    budget: int,
    n_jobs: int = -1,
    seed: int = RANDOM_SEED,
) -> tuple[Any, dict[str, Any], float]:
    """RandomizedSearchCV (inner wave-3 CV) on (X, y).

    Returns ``(best_estimator, best_params, best_log_rmse)`` — the score is
    log-space RMSE (= dollar RMSLE, since the target is log1p).
    """
    pipeline = make_pipeline(X, space["estimator"])
    search = RandomizedSearchCV(
        pipeline,
        param_distributions=space["param_distributions"],
        n_iter=budget,
        scoring=SCORING,
        cv=CV,
        random_state=seed,
        n_jobs=n_jobs,
    )
    search.fit(X, y)
    best_params = _native(
        {k.removeprefix("model__"): v for k, v in search.best_params_.items()}
    )
    logger.info(
        "%s: tuned best log-rmse=%.4f params=%s", name, -search.best_score_, best_params
    )
    return search.best_estimator_, best_params, float(-search.best_score_)


def _outer_cv(outer_folds: int, seed: int) -> KFold:
    return KFold(n_splits=outer_folds, shuffle=True, random_state=seed)


def nested_cv_estimate(
    name: str,
    X: pd.DataFrame,
    y: pd.Series,
    space: dict[str, Any],
    budget: int,
    outer_folds: int,
    n_jobs: int = -1,
    seed: int = RANDOM_SEED,
) -> dict[str, Any]:
    """Unbiased RMSLE estimate for the full tuning procedure via nested CV.

    Each outer fold re-runs the complete inner RandomizedSearchCV on the outer
    train partition only and scores the refit best on the held-out outer
    partition. Never call this with val/test rows in (X, y).
    """
    fold_rmsle: list[float] = []
    for fold, (fit_idx, test_idx) in enumerate(
        _outer_cv(outer_folds, seed).split(X), start=1
    ):
        best, params, _ = tune_candidate(
            name,
            X.iloc[fit_idx],
            y.iloc[fit_idx],
            space,
            budget,
            n_jobs=n_jobs,
            seed=seed,
        )
        pred = np.asarray(best.predict(X.iloc[test_idx]), dtype=float)
        rmsle = float(np.sqrt(np.mean((y.iloc[test_idx].to_numpy() - pred) ** 2)))
        fold_rmsle.append(rmsle)
        logger.info("%s: outer fold %d/%d rmsle=%.4f", name, fold, outer_folds, rmsle)
    arr = np.asarray(fold_rmsle)
    return {
        "fold_rmsle": fold_rmsle,
        "mean_rmsle": float(arr.mean()),
        "std_rmsle": float(arr.std(ddof=1)) if len(arr) > 1 else 0.0,
    }


def champion_cv_estimate(
    X: pd.DataFrame,
    y: pd.Series,
    outer_folds: int,
    n_jobs: int = -1,
    seed: int = RANDOM_SEED,
) -> dict[str, Any]:
    """Outer-fold RMSLE of the shipped champion config (fixed — no inner search)."""
    pipeline = make_pipeline(
        X, Ridge(alpha=CHAMPION_CONFIG["params"]["alpha"], max_iter=10000)
    )
    scores = cross_val_score(
        pipeline,
        X,
        y,
        scoring=SCORING,
        cv=_outer_cv(outer_folds, seed),
        n_jobs=n_jobs,
    )
    fold_rmsle = (-scores).tolist()
    arr = np.asarray(fold_rmsle)
    return {
        "fold_rmsle": fold_rmsle,
        "mean_rmsle": float(arr.mean()),
        "std_rmsle": float(arr.std(ddof=1)) if len(arr) > 1 else 0.0,
    }


def log_result_run(
    run_name: str, payload: dict[str, Any], tags: dict[str, str]
) -> None:
    """Log one candidate's params + nested-CV metrics to the HPO experiment."""
    params = {f"best_{k}": v for k, v in payload.get("best_params", {}).items()}
    with track_run(EXPERIMENT_NAME, run_name, params=params, tags=tags) as (mlflow, _run):
        nested = payload.get("nested")
        if nested is not None:
            mlflow.log_metrics(
                {
                    "nested_mean_rmsle": nested["mean_rmsle"],
                    "nested_std_rmsle": nested["std_rmsle"],
                    **{
                        f"nested_fold_{i}_rmsle": v
                        for i, v in enumerate(nested["fold_rmsle"], start=1)
                    },
                }
            )
        if "tuned_cv_log_rmse" in payload:
            mlflow.log_metric("tuned_cv_log_rmse", payload["tuned_cv_log_rmse"])
        log_dict_artifact(payload, f"{run_name}.json")


def run_hpo(budget: int, outer_folds: int, n_jobs: int = -1) -> dict[str, Any]:
    """Tune every candidate, price with nested CV on train only, log to MLflow."""
    X_train, y_train_log, _ = load_model_frame("train")
    logger.info("hpo on train split only: %s rows, %d features", X_train.shape, X_train.shape[1])
    tags = {
        "feature_version": feature_version(FEATURE_LIST_PATH),
        "budget": str(budget),
        "outer_folds": str(outer_folds),
    }
    results: dict[str, Any] = {}
    for name, space in build_search_spaces().items():
        start = time.perf_counter()
        _, best_params, tuned_cv = tune_candidate(
            name, X_train, y_train_log, space, budget, n_jobs=n_jobs
        )
        nested = nested_cv_estimate(
            name, X_train, y_train_log, space, budget, outer_folds, n_jobs=n_jobs
        )
        results[name] = {
            "best_params": best_params,
            "tuned_cv_log_rmse": tuned_cv,
            "nested": nested,
        }
        logger.info(
            "%s: nested rmsle=%.4f ± %.4f (%.1fs)",
            name, nested["mean_rmsle"], nested["std_rmsle"], time.perf_counter() - start,
        )
        log_result_run(f"{name}_hpo", results[name], tags)

    champion = champion_cv_estimate(X_train, y_train_log, outer_folds, n_jobs=n_jobs)
    results["champion_ridge_fixed"] = {
        "best_params": CHAMPION_CONFIG["params"],
        "nested": champion,
    }
    logger.info(
        "champion (ridge alpha=%s, fixed): nested rmsle=%.4f ± %.4f",
        CHAMPION_CONFIG["params"]["alpha"], champion["mean_rmsle"], champion["std_rmsle"],
    )
    log_result_run("champion_ridge_fixed", results["champion_ridge_fixed"], tags)
    return results


def format_table(results: dict[str, Any]) -> str:
    """Compact results table: nested-CV RMSLE (mean ± std) plus tuned params."""
    rows = {
        name: {
            "nested_rmsle": f"{r['nested']['mean_rmsle']:.4f} ± {r['nested']['std_rmsle']:.4f}",
            "folds": " ".join(f"{v:.4f}" for v in r["nested"]["fold_rmsle"]),
            "tuned_cv_log_rmse": round(r["tuned_cv_log_rmse"], 4)
            if "tuned_cv_log_rmse" in r
            else "—",
            "best_params": r["best_params"],
        }
        for name, r in results.items()
    }
    return pd.DataFrame(rows).T.to_string()


def main(argv: list[str] | None = None) -> None:
    """CLI entry point: richer search + nested-CV comparison, train split only."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--budget", type=int, default=DEFAULT_BUDGET,
                        help="RandomizedSearchCV n_iter per candidate (default: %(default)s)")
    parser.add_argument("--outer-folds", type=int, default=DEFAULT_OUTER_FOLDS,
                        help="Nested-CV outer KFold splits on the train split (default: %(default)s)")
    parser.add_argument("--n-jobs", type=int, default=-1,
                        help="Search-level parallelism (default: %(default)s)")
    args = parser.parse_args(argv)
    if args.budget < 1 or args.outer_folds < 2:
        parser.error("--budget must be >= 1 and --outer-folds >= 2")

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    results = run_hpo(args.budget, args.outer_folds, n_jobs=args.n_jobs)
    logger.info("nested-CV summary (train split only):\n%s", format_table(results))


if __name__ == "__main__":
    main()
