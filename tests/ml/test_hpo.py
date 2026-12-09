"""Unit tests for the richer-HPO + nested-CV module (README 'Planned improvements').

Covers the pure/testable pieces only — search-space construction, nested-CV
wiring on a tiny synthetic dataset, champion-config parity with the shipped
metrics, and MLflow experiment naming. No real HPO run happens here; the full
``python -m ml.training.hpo`` run is documented in reports/HPO_NESTED_CV.md.
"""
from __future__ import annotations

import json
from contextlib import contextmanager

import numpy as np
import pandas as pd
import pytest
from sklearn.linear_model import Ridge

from ml.training import hpo
from ml.training.train_regression import METRICS_PATH


def test_search_spaces_cover_wave3_tuned_candidates() -> None:
    """Spaces exist for exactly the candidates wave 3 tuned with search."""
    spaces = hpo.build_search_spaces()
    assert set(spaces) == {"ridge", "xgboost", "random_forest"}
    for name, space in spaces.items():
        assert "estimator" in space and "param_distributions" in space
        for key in space["param_distributions"]:
            assert key.startswith("model__"), f"{name}: unprefixed key {key}"
    # richer than wave 3: ridge alpha is a scipy distribution (continuous),
    # not a fixed list like the wave-3 13-point grid.
    alpha_dist = spaces["ridge"]["param_distributions"]["model__alpha"]
    assert hasattr(alpha_dist, "rvs") and not isinstance(alpha_dist, list)


def test_default_budget_at_least_double_wave3() -> None:
    """Wave-3 budgets: 13-point ridge grid, n_iter=8 trees -> default >= 26."""
    assert hpo.DEFAULT_BUDGET >= 2 * 13
    assert hpo.DEFAULT_BUDGET >= 2 * 8


def test_champion_config_matches_shipped_metrics() -> None:
    """CHAMPION_CONFIG must mirror models/regression/metrics.json (ridge)."""
    payload = json.loads(METRICS_PATH.read_text())
    assert hpo.CHAMPION_CONFIG["name"] == "ridge"
    assert hpo.CHAMPION_CONFIG["params"]["alpha"] == pytest.approx(
        payload["ridge"]["best_params"]["alpha"]
    )


@pytest.fixture()
def synthetic_frame() -> tuple[pd.DataFrame, pd.Series]:
    """24-row numeric frame with a log-scale-ish target — seconds-scale CV."""
    rng = np.random.default_rng(0)
    X = pd.DataFrame(
        {
            "area": rng.uniform(500, 3000, 24),
            "quality": rng.integers(1, 10, 24).astype(float),
        }
    )
    y = pd.Series(11.0 + 0.0003 * X["area"] + 0.05 * X["quality"] + rng.normal(0, 0.05, 24))
    return X, y


def test_nested_cv_wiring_synthetic(synthetic_frame: tuple[pd.DataFrame, pd.Series]) -> None:
    """Nested CV returns one RMSLE per outer fold with consistent mean/std."""
    X, y = synthetic_frame
    space = {
        "estimator": Ridge(),
        "param_distributions": {"model__alpha": [0.1, 1.0, 10.0]},
    }
    result = hpo.nested_cv_estimate(
        "ridge", X, y, space, budget=2, outer_folds=2, n_jobs=1
    )
    assert len(result["fold_rmsle"]) == 2
    assert all(np.isfinite(v) and v > 0 for v in result["fold_rmsle"])
    arr = np.asarray(result["fold_rmsle"])
    assert result["mean_rmsle"] == pytest.approx(arr.mean())
    assert result["std_rmsle"] == pytest.approx(arr.std(ddof=1))
    # seeded -> deterministic across calls.
    again = hpo.nested_cv_estimate("ridge", X, y, space, budget=2, outer_folds=2, n_jobs=1)
    assert again["fold_rmsle"] == result["fold_rmsle"]


def test_champion_cv_estimate_synthetic(synthetic_frame: tuple[pd.DataFrame, pd.Series]) -> None:
    """Fixed-config champion baseline uses the same outer-fold protocol."""
    X, y = synthetic_frame
    result = hpo.champion_cv_estimate(X, y, outer_folds=3, n_jobs=1)
    assert len(result["fold_rmsle"]) == 3
    assert result["mean_rmsle"] == pytest.approx(np.mean(result["fold_rmsle"]))


def test_experiment_naming(monkeypatch: pytest.MonkeyPatch) -> None:
    """log_result_run targets the dedicated hpo experiment, never 'regression'."""
    recorded: dict[str, object] = {}

    class _FakeMlflow:
        def log_metrics(self, metrics: dict) -> None:
            recorded.setdefault("metrics", {}).update(metrics)

        def log_metric(self, key: str, value: float) -> None:
            recorded.setdefault("metrics", {})[key] = value

    @contextmanager
    def fake_track_run(experiment: str, run_name: str, params=None, tags=None):
        recorded["experiment"] = experiment
        recorded["run_name"] = run_name
        recorded["params"] = params
        yield _FakeMlflow(), object()

    monkeypatch.setattr(hpo, "track_run", fake_track_run)
    monkeypatch.setattr(hpo, "log_dict_artifact", lambda payload, filename: None)

    payload = {
        "best_params": {"alpha": 12.3},
        "tuned_cv_log_rmse": 0.11,
        "nested": {"fold_rmsle": [0.1, 0.12], "mean_rmsle": 0.11, "std_rmsle": 0.014},
    }
    hpo.log_result_run("ridge_hpo", payload, tags={"budget": "26"})

    assert recorded["experiment"] == "hpo-nested-cv"
    assert recorded["experiment"] != "regression"
    assert recorded["run_name"] == "ridge_hpo"
    assert recorded["params"] == {"best_alpha": 12.3}
    metrics = recorded["metrics"]
    assert metrics["nested_mean_rmsle"] == pytest.approx(0.11)
    assert metrics["nested_fold_2_rmsle"] == pytest.approx(0.12)
    assert metrics["tuned_cv_log_rmse"] == pytest.approx(0.11)


def test_format_table_lists_all_rows() -> None:
    """The printed table carries one row per candidate plus the champion."""
    results = {
        "ridge": {
            "best_params": {"alpha": 12.3},
            "tuned_cv_log_rmse": 0.11,
            "nested": {"fold_rmsle": [0.1, 0.12], "mean_rmsle": 0.11, "std_rmsle": 0.014},
        },
        "champion_ridge_fixed": {
            "best_params": {"alpha": 100.0},
            "nested": {"fold_rmsle": [0.1, 0.11], "mean_rmsle": 0.105, "std_rmsle": 0.007},
        },
    }
    table = hpo.format_table(results)
    assert "ridge" in table and "champion_ridge_fixed" in table
    assert "0.1100" in table and "0.1050" in table
