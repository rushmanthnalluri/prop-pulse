"""Retraining guardrails around the drift loop (README "Planned improvements").

``ml.monitoring.drift_check`` raises a ``retraining_recommended`` flag from PSI
drift; this module sits between that flag and any human decision to retrain or
promote, as three independently testable gates:

1. **Data-quality gate** (:func:`check_data_quality`) — validates the recent
   prediction-log window *before* any retraining decision: enough valid
   records, a bounded fraction of unparseable lines, and per-record feature
   schema checks against ``MODEL_FEATURES`` (missing fields, NaN/inf or
   wrong-typed numerics, non-string categoricals). Retraining on a corrupt
   window would bake the logging bug into the next model.
2. **Cooldown gate** (:func:`check_cooldown`) — enforces a configurable
   minimum interval between retraining events via a small state file
   (``models/monitoring/retrain_state.json``) stamped by
   :func:`record_retrain_event` when a human-driven retraining run happens.
   A corrupt or future-dated state file fails closed.
3. **Promotion gate** (:func:`check_promotion`) — a challenger may only be
   *recommended* to replace the regression champion when, on the SAME
   evaluation split (paired rows), it beats the champion by a configurable
   minimum RMSLE margin AND the paired-bootstrap 95% CI of
   ``RMSLE(champion) - RMSLE(challenger)`` excludes 0 (reuses
   :func:`ml.evaluation.select.paired_bootstrap_rmsle_diff`). The gate only
   RECOMMENDS — it never auto-promotes and never triggers retraining
   (docs/DEPLOYMENT.md §7: wire the decision to an alert, not a retraining
   job).

CLI::

    python -m ml.monitoring.retrain_guard [--window N] [--log PATH]
        [--drift-report PATH] [--state PATH] [--cooldown-seconds S]
        [--challenger PATH] [--min-margin M] [--record-retrain]

reads the latest drift report (``reports/drift/latest.json``) plus the recent
prediction-log window and prints ONE JSON decision on stdout::

    {"retrain_recommended": bool, "gates": {...}, "reasons": [...]}

Exit code is 0 for every decision (including missing logs/reports — the gates
fail closed instead); 2 only when a required artifact (feature list, drift
reference) or the challenger evidence file is missing/corrupt, matching the
drift_check CLI contract. The CLI never writes anything unless
``--record-retrain`` is passed explicitly.

Challenger evidence file schema (produced by a human evaluation run, e.g. on
the val split)::

    {"name": "xgboost_v2", "split": "val",
     "y_true_log": [...], "pred_champion_log": [...], "pred_challenger_log": [...]}

All three prediction arrays must cover the SAME rows of the SAME split — the
paired bootstrap resamples row indices jointly, so equal length is enforced
and the split label is carried into the decision for auditability.
"""
from __future__ import annotations

import argparse
import json
import logging
import math
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Sequence

import numpy as np

from ml.evaluation.select import BOOTSTRAP_RESAMPLES, paired_bootstrap_rmsle_diff
from ml.monitoring.drift_check import (
    DEFAULT_LOG_PATH,
    DEFAULT_WINDOW,
    DRIFT_REPORT_PATH,
    MIN_SAMPLE_FOR_RETRAINING,
    read_prediction_window,
)
from ml.monitoring.reference import (
    MONITORING_DIR,
    REFERENCE_STATS_PATH,
    load_model_features,
    load_reference_stats,
)
from ml.paths import CHAMPION_PATH, FEATURE_LIST_PATH, RANDOM_SEED, REPO_ROOT
from ml.training.common import write_json

logger = logging.getLogger(__name__)

#: Cooldown state file (a NEW artifact — never overwrites existing ones).
RETRAIN_STATE_PATH = MONITORING_DIR / "retrain_state.json"
#: Default minimum interval between retraining events (24 h).
DEFAULT_COOLDOWN_SECONDS: float = 24 * 60 * 60
#: Max fraction of unparseable lines tolerated in the log window.
DEFAULT_MAX_INVALID_FRACTION: float = 0.05
#: Max fraction of records carrying feature-schema violations tolerated.
DEFAULT_MAX_VIOLATION_FRACTION: float = 0.05
#: Minimum RMSLE improvement a challenger must clear on the evaluation split.
DEFAULT_MIN_RMSLE_MARGIN: float = 0.005

__all__ = [
    "RETRAIN_STATE_PATH",
    "DEFAULT_COOLDOWN_SECONDS",
    "DEFAULT_MAX_INVALID_FRACTION",
    "DEFAULT_MAX_VIOLATION_FRACTION",
    "DEFAULT_MIN_RMSLE_MARGIN",
    "DataQualityResult",
    "CooldownResult",
    "PromotionResult",
    "check_data_quality",
    "check_cooldown",
    "record_retrain_event",
    "check_promotion",
    "decide",
    "main",
]


@dataclass(frozen=True)
class DataQualityResult:
    """Outcome of the data-quality gate over one prediction-log window."""

    passed: bool
    n_records: int
    n_invalid_lines: int
    invalid_fraction: float
    min_sample: int
    n_missing_feature_records: int
    n_non_finite_records: int
    n_wrong_type_records: int
    violation_fraction: float
    reasons: list[str]


@dataclass(frozen=True)
class CooldownResult:
    """Outcome of the cooldown gate (interval since the last retrain event)."""

    passed: bool
    state_path: str
    last_retrain_at: str | None
    elapsed_seconds: float | None
    min_interval_seconds: float
    reasons: list[str]


@dataclass(frozen=True)
class PromotionResult:
    """Outcome of the promotion gate for one champion/challenger comparison."""

    evaluated: bool
    promotion_recommended: bool
    champion: str
    challenger: str
    split: str
    n_rows: int
    observed_rmsle_diff: float
    ci_low: float
    ci_high: float
    prob_challenger_better: float
    min_rmsle_margin: float
    margin_met: bool
    ci_excludes_zero: bool
    n_resamples: int
    seed: int
    reasons: list[str]


def _repo_relative(path: Path) -> str:
    """Repo-relative form for decision fields (never leak absolute paths)."""
    path = Path(path)
    if not path.is_absolute():
        return path.as_posix()
    try:
        return path.relative_to(REPO_ROOT).as_posix()
    except ValueError:
        return str(path)


def check_data_quality(
    records: Sequence[dict[str, Any]],
    n_invalid_lines: int = 0,
    *,
    model_features: Iterable[str],
    numeric_features: Iterable[str],
    min_sample: int = MIN_SAMPLE_FOR_RETRAINING,
    max_invalid_fraction: float = DEFAULT_MAX_INVALID_FRACTION,
    max_violation_fraction: float = DEFAULT_MAX_VIOLATION_FRACTION,
) -> DataQualityResult:
    """Validate the recent prediction-log window before any retraining decision.

    Per record (log-line dicts carrying a ``features`` mapping, as returned by
    :func:`ml.monitoring.drift_check.read_prediction_window`), the full
    ``MODEL_FEATURES`` schema is checked: every feature must be present;
    numeric features must be finite JSON numbers (bools, strings, null, NaN
    and inf are violations); remaining features must be strings. Unknown
    extra keys are ignored (the log schema may grow ahead of the checker).

    Args:
        records: Valid log records from the analysis window.
        n_invalid_lines: Unparseable/non-conforming lines skipped while
            reading the same window.
        model_features: Expected feature names (``MODEL_FEATURES``).
        numeric_features: Subset of ``model_features`` that must be numeric
            (the drift reference's numeric keys).
        min_sample: Minimum valid records required (default matches the drift
            check's retraining minimum, 200).
        max_invalid_fraction: Tolerated unparseable-line fraction of
            ``records + n_invalid_lines``.
        max_violation_fraction: Tolerated fraction of records carrying any
            feature violation (missing field, non-finite numeric, wrong type).

    Returns:
        A :class:`DataQualityResult`; ``passed`` is True only when all three
        conditions hold, with ``reasons`` listing every failure (or one OK
        line when passing).
    """
    expected = [str(feature) for feature in model_features]
    numeric = {str(feature) for feature in numeric_features}
    n_records = len(records)
    total_lines = n_records + int(n_invalid_lines)
    invalid_fraction = (int(n_invalid_lines) / total_lines) if total_lines else 0.0

    n_missing = n_non_finite = n_wrong_type = n_violating = 0
    for record in records:
        features = record.get("features") if isinstance(record, dict) else None
        if not isinstance(features, dict):
            n_missing += 1
            n_violating += 1
            continue
        missing_any = non_finite_any = wrong_type_any = False
        for feature in expected:
            if feature not in features:
                missing_any = True
                continue
            value = features[feature]
            if feature in numeric:
                if isinstance(value, bool) or not isinstance(value, (int, float)):
                    wrong_type_any = True
                elif not math.isfinite(float(value)):
                    non_finite_any = True
            elif not isinstance(value, str):
                wrong_type_any = True
        n_missing += int(missing_any)
        n_non_finite += int(non_finite_any)
        n_wrong_type += int(wrong_type_any)
        n_violating += int(missing_any or non_finite_any or wrong_type_any)
    violation_fraction = (n_violating / n_records) if n_records else 0.0

    reasons: list[str] = []
    if n_records < min_sample:
        reasons.append(
            f"only {n_records} valid prediction(s) in the window "
            f"(< {min_sample} minimum); too thin to drive a retraining decision"
        )
    if invalid_fraction > max_invalid_fraction:
        reasons.append(
            f"{n_invalid_lines}/{total_lines} log lines unparseable "
            f"({invalid_fraction:.1%} > {max_invalid_fraction:.1%} max); fix the "
            "logging pipeline before its output can drive retraining"
        )
    if violation_fraction > max_violation_fraction:
        reasons.append(
            f"{n_violating}/{n_records} record(s) ({violation_fraction:.1%} > "
            f"{max_violation_fraction:.1%} max) carry feature violations — "
            f"missing field(s): {n_missing}, non-finite numeric(s): "
            f"{n_non_finite}, wrong-typed value(s) incl. null/bool: {n_wrong_type}"
        )
    passed = not reasons
    if passed:
        reasons.append(
            f"window OK: {n_records} valid record(s), {n_invalid_lines} invalid "
            f"line(s), feature violations within tolerance"
        )
    return DataQualityResult(
        passed=passed,
        n_records=n_records,
        n_invalid_lines=int(n_invalid_lines),
        invalid_fraction=invalid_fraction,
        min_sample=int(min_sample),
        n_missing_feature_records=n_missing,
        n_non_finite_records=n_non_finite,
        n_wrong_type_records=n_wrong_type,
        violation_fraction=violation_fraction,
        reasons=reasons,
    )


def check_cooldown(
    state_path: Path = RETRAIN_STATE_PATH,
    *,
    min_interval_seconds: float = DEFAULT_COOLDOWN_SECONDS,
    now: datetime | None = None,
) -> CooldownResult:
    """Enforce a minimum interval between retraining events.

    Reads ``state_path`` (``{"last_retrain_at": iso8601}`` written by
    :func:`record_retrain_event`). An absent file means no retraining was ever
    recorded and the gate passes. A corrupt, timezone-naive or future-dated
    state file FAILS CLOSED — a human must inspect it before any retraining.

    Args:
        state_path: Cooldown state file.
        min_interval_seconds: Minimum seconds since ``last_retrain_at``.
        now: Evaluation time (defaults to the current UTC time; injectable
            for tests).
    """
    state_path = Path(state_path)
    now = now or datetime.now(timezone.utc)
    display = _repo_relative(state_path)
    base: dict[str, Any] = {
        "state_path": display,
        "min_interval_seconds": float(min_interval_seconds),
    }
    if not state_path.exists():
        return CooldownResult(
            passed=True, last_retrain_at=None, elapsed_seconds=None,
            reasons=[f"no retraining event recorded ({display} absent); "
                     "cooldown not active"], **base,
        )
    try:
        payload = json.loads(state_path.read_text(encoding="utf-8"))
        raw = payload.get("last_retrain_at") if isinstance(payload, dict) else None
        if not isinstance(raw, str):
            raise ValueError("missing 'last_retrain_at' string")
        last = datetime.fromisoformat(raw)
        if last.tzinfo is None:
            raise ValueError("timestamp is timezone-naive")
    except (OSError, ValueError) as exc:
        return CooldownResult(
            passed=False, last_retrain_at=None, elapsed_seconds=None,
            reasons=[f"cooldown state {display} is unreadable/corrupt ({exc}); "
                     "failing closed — a human must inspect it before any "
                     "retraining"], **base,
        )
    elapsed = (now - last).total_seconds()
    if elapsed < 0:
        return CooldownResult(
            passed=False, last_retrain_at=raw, elapsed_seconds=elapsed,
            reasons=[f"cooldown state timestamp {raw} is in the future (clock "
                     "skew?); failing closed"], **base,
        )
    if elapsed < min_interval_seconds:
        remaining = min_interval_seconds - elapsed
        return CooldownResult(
            passed=False, last_retrain_at=raw, elapsed_seconds=elapsed,
            reasons=[f"last retraining was {elapsed:.0f}s ago "
                     f"(< {min_interval_seconds:.0f}s cooldown, "
                     f"{remaining:.0f}s remaining); too soon to retrain again"], **base,
        )
    return CooldownResult(
        passed=True, last_retrain_at=raw, elapsed_seconds=elapsed,
        reasons=[f"last retraining was {elapsed:.0f}s ago "
                 f"(>= {min_interval_seconds:.0f}s cooldown); cooldown clear"], **base,
    )


def record_retrain_event(
    state_path: Path = RETRAIN_STATE_PATH, *, when: datetime | None = None
) -> dict[str, Any]:
    """Stamp the cooldown state file after a human-driven retraining run.

    Writes only ``state_path`` (created if absent); no other artifact is
    touched. Returns the payload written.
    """
    when = when or datetime.now(timezone.utc)
    payload = {
        "last_retrain_at": when.isoformat(),
        "recorded_by": "ml.monitoring.retrain_guard",
    }
    write_json(Path(state_path), payload)
    return payload


def check_promotion(
    y_true_log: Iterable[float],
    pred_champion_log: Iterable[float],
    pred_challenger_log: Iterable[float],
    *,
    champion: str,
    challenger: str,
    split: str = "val",
    min_rmsle_margin: float = DEFAULT_MIN_RMSLE_MARGIN,
    n_resamples: int = BOOTSTRAP_RESAMPLES,
    seed: int = RANDOM_SEED,
) -> PromotionResult:
    """Gate a challenger against the champion on the SAME evaluation split.

    The three arrays must cover the same rows of the same split (the paired
    bootstrap resamples row indices jointly, so model correlation cancels).
    ``RMSLE(champion) - RMSLE(challenger)`` is computed in log1p space via
    :func:`ml.evaluation.select.paired_bootstrap_rmsle_diff`; a positive diff
    means the challenger is better. The challenger is RECOMMENDED only when
    the observed diff clears ``min_rmsle_margin`` AND the 95% CI's lower bound
    is above 0. This gate never promotes anything and never triggers
    retraining — it produces a recommendation for human review only
    (docs/DEPLOYMENT.md §7).

    Raises:
        ValueError: If the arrays are empty, non-numeric or unequal in length
            (the same-rows-of-the-same-split contract, checked before the
            paired bootstrap — numpy broadcasting would otherwise mask it).
    """
    y = np.asarray(list(y_true_log), dtype=float)
    champion_pred = np.asarray(list(pred_champion_log), dtype=float)
    challenger_pred = np.asarray(list(pred_challenger_log), dtype=float)
    if not (y.shape == champion_pred.shape == challenger_pred.shape) or y.size == 0:
        raise ValueError(
            "y_true_log, pred_champion_log and pred_challenger_log must be "
            "non-empty and equally shaped (same rows of the same split)"
        )
    result = paired_bootstrap_rmsle_diff(
        y,
        champion_pred,
        challenger_pred,
        champion,
        challenger,
        n_resamples=n_resamples,
        seed=seed,
    )
    margin_met = result.observed_diff >= min_rmsle_margin
    ci_excludes_zero = result.ci_low > 0.0
    recommended = margin_met and ci_excludes_zero
    reasons = [
        f"RMSLE({champion}) - RMSLE({challenger}) = {result.observed_diff:.6f} "
        f"on the {split} split (n={y.shape[0]}); "
        f"95% CI [{result.ci_low:.6f}, {result.ci_high:.6f}], "
        f"P(challenger better)={result.prob_runner_up_better:.3f} "
        f"({result.n_resamples} paired resamples, seed {result.seed})"
    ]
    if recommended:
        reasons.append(
            f"challenger {challenger!r} clears the promotion gate: improvement "
            f"{result.observed_diff:.6f} >= {min_rmsle_margin} minimum RMSLE "
            "margin AND the 95% CI excludes 0 — RECOMMEND human promotion "
            "review; never auto-promote (docs/DEPLOYMENT.md §7)"
        )
    elif not margin_met:
        reasons.append(
            f"improvement {result.observed_diff:.6f} below the "
            f"{min_rmsle_margin} minimum RMSLE margin; no promotion"
        )
    else:
        reasons.append(
            f"improvement {result.observed_diff:.6f} meets the "
            f"{min_rmsle_margin} margin but the 95% CI "
            f"[{result.ci_low:.6f}, {result.ci_high:.6f}] includes 0 — the gap "
            "is not statistically decisive; no promotion"
        )
    return PromotionResult(
        evaluated=True,
        promotion_recommended=recommended,
        champion=champion,
        challenger=challenger,
        split=str(split),
        n_rows=int(y.shape[0]),
        observed_rmsle_diff=result.observed_diff,
        ci_low=result.ci_low,
        ci_high=result.ci_high,
        prob_challenger_better=result.prob_runner_up_better,
        min_rmsle_margin=float(min_rmsle_margin),
        margin_met=margin_met,
        ci_excludes_zero=ci_excludes_zero,
        n_resamples=result.n_resamples,
        seed=result.seed,
        reasons=reasons,
    )


def decide(
    drift_report: dict[str, Any],
    data_quality: DataQualityResult,
    cooldown: CooldownResult,
    promotion: PromotionResult | None = None,
) -> dict[str, Any]:
    """Combine the gates into ONE retraining decision payload.

    ``retrain_recommended`` is True only when the drift report recommends
    retraining AND the data-quality and cooldown gates pass. The promotion
    gate is reported independently (``gates.promotion.promotion_recommended``)
    and never affects the retraining flag. This is a recommendation payload
    only — nothing is promoted or retrained here.
    """
    status = str(drift_report.get("status", "unknown"))
    drift_flag = bool(drift_report.get("retraining_recommended"))
    drift_recommends = status == "ok" and drift_flag
    retrain_recommended = drift_recommends and data_quality.passed and cooldown.passed

    reasons: list[str] = []
    if drift_recommends:
        drifted = [str(feature) for feature in drift_report.get("drifted_features") or []]
        reasons.append(
            "drift gate: latest report recommends retraining "
            f"(drifted features: {', '.join(drifted) or 'n/a'})"
        )
    else:
        reasons.append(
            "drift gate: latest report does not recommend retraining "
            f"(status={status!r}, retraining_recommended={drift_flag})"
        )
    reasons.extend(f"data-quality gate: {reason}" for reason in data_quality.reasons)
    reasons.extend(f"cooldown gate: {reason}" for reason in cooldown.reasons)
    if promotion is None:
        reasons.append("promotion gate: not evaluated (no challenger evidence supplied)")
    else:
        reasons.extend(f"promotion gate: {reason}" for reason in promotion.reasons)
    if retrain_recommended:
        reasons.append(
            "decision: retraining RECOMMENDED — flag only; a human reviews and "
            "triggers any run (never automatic, docs/DEPLOYMENT.md §7)"
        )
    else:
        reasons.append("decision: no retraining recommended")

    return {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "retrain_recommended": retrain_recommended,
        "gates": {
            "drift": {
                "status": status,
                "retraining_recommended": drift_flag,
                "drifted_features": drift_report.get("drifted_features", []),
                "n_predictions": drift_report.get("n_predictions"),
                "max_psi": drift_report.get("max_psi"),
            },
            "data_quality": asdict(data_quality),
            "cooldown": asdict(cooldown),
            "promotion": (
                asdict(promotion)
                if promotion is not None
                else {"evaluated": False, "promotion_recommended": False}
            ),
        },
        "reasons": reasons,
    }


def _load_drift_report(path: Path) -> dict[str, Any]:
    """Read the latest drift report; missing/corrupt reports fail closed.

    A guardrail run must never crash on an absent report — it simply cannot
    recommend retraining without one.
    """
    path = Path(path)
    if not path.exists():
        logger.warning("drift report not found: %s — run `python -m ml.monitoring.drift_check` first", path)
        return {"status": "missing", "retraining_recommended": False}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        logger.warning("unreadable drift report %s: %s", path, exc)
        return {"status": "unreadable", "retraining_recommended": False}
    if not isinstance(payload, dict):
        return {"status": "unreadable", "retraining_recommended": False}
    return payload


def _current_champion_name(champion_path: Path = CHAMPION_PATH) -> str:
    """Regression champion name from ``models/champion.json`` (read-only)."""
    try:
        payload = json.loads(Path(champion_path).read_text(encoding="utf-8"))
        name = payload.get("regression", {}).get("name")
        if isinstance(name, str) and name:
            return name
    except (OSError, ValueError):
        pass
    return "champion"


def _load_challenger_evidence(path: Path) -> dict[str, Any]:
    """Load and validate a challenger evidence file (see module docstring)."""
    path = Path(path)
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("challenger evidence is not a JSON object")
    name = payload.get("name")
    if not isinstance(name, str) or not name:
        raise ValueError("challenger evidence needs a non-empty 'name' string")
    arrays: dict[str, list] = {}
    for key in ("y_true_log", "pred_champion_log", "pred_challenger_log"):
        values = payload.get(key)
        if not isinstance(values, list) or not values:
            raise ValueError(f"challenger evidence needs a non-empty list {key!r}")
        arrays[key] = values
    lengths = {len(values) for values in arrays.values()}
    if len(lengths) != 1:
        raise ValueError(
            "challenger evidence arrays must cover the SAME rows (equal length), "
            f"got lengths {sorted(lengths)}"
        )
    return payload


def main(argv: list[str] | None = None) -> int:
    """CLI entry point. Exits 0 for every decision; 2 on artifact errors."""
    parser = argparse.ArgumentParser(
        description="Retraining guardrail decision over the drift loop "
        "(recommendation only — never retrains or promotes)."
    )
    parser.add_argument("--log", type=Path, default=DEFAULT_LOG_PATH,
                        help=f"JSONL prediction log (default {DEFAULT_LOG_PATH})")
    parser.add_argument("--window", type=int, default=DEFAULT_WINDOW,
                        help=f"number of most-recent log lines to analyze (default {DEFAULT_WINDOW})")
    parser.add_argument("--drift-report", type=Path, default=DRIFT_REPORT_PATH,
                        help=f"latest drift report (default {DRIFT_REPORT_PATH})")
    parser.add_argument("--feature-list", type=Path, default=FEATURE_LIST_PATH,
                        help=f"models/feature_list.json (default {FEATURE_LIST_PATH})")
    parser.add_argument("--reference", type=Path, default=REFERENCE_STATS_PATH,
                        help=f"drift reference for the numeric feature schema (default {REFERENCE_STATS_PATH})")
    parser.add_argument("--state", type=Path, default=RETRAIN_STATE_PATH,
                        help=f"cooldown state file (default {RETRAIN_STATE_PATH})")
    parser.add_argument("--cooldown-seconds", type=float, default=DEFAULT_COOLDOWN_SECONDS,
                        help=f"minimum interval between retraining events (default {DEFAULT_COOLDOWN_SECONDS:.0f}s)")
    parser.add_argument("--min-sample", type=int, default=MIN_SAMPLE_FOR_RETRAINING,
                        help=f"minimum valid predictions in the window (default {MIN_SAMPLE_FOR_RETRAINING})")
    parser.add_argument("--max-invalid-fraction", type=float, default=DEFAULT_MAX_INVALID_FRACTION,
                        help=f"tolerated unparseable-line fraction (default {DEFAULT_MAX_INVALID_FRACTION})")
    parser.add_argument("--max-violation-fraction", type=float, default=DEFAULT_MAX_VIOLATION_FRACTION,
                        help=f"tolerated feature-violation fraction (default {DEFAULT_MAX_VIOLATION_FRACTION})")
    parser.add_argument("--challenger", type=Path, default=None,
                        help="optional challenger evidence JSON (evaluates the promotion gate)")
    parser.add_argument("--min-margin", type=float, default=DEFAULT_MIN_RMSLE_MARGIN,
                        help=f"minimum challenger RMSLE improvement (default {DEFAULT_MIN_RMSLE_MARGIN})")
    parser.add_argument("--bootstrap-resamples", type=int, default=BOOTSTRAP_RESAMPLES,
                        help=f"paired-bootstrap resamples for the promotion gate (default {BOOTSTRAP_RESAMPLES})")
    parser.add_argument("--seed", type=int, default=RANDOM_SEED,
                        help=f"paired-bootstrap seed (default {RANDOM_SEED})")
    parser.add_argument("--record-retrain", action="store_true",
                        help="stamp the cooldown state file with a retraining event NOW "
                        "(use after a human-driven retraining run), then print the decision")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")

    if args.record_retrain:
        payload = record_retrain_event(args.state)
        logger.info("recorded retraining event at %s -> %s", payload["last_retrain_at"], args.state)

    try:
        model_features = load_model_features(args.feature_list)
        reference = load_reference_stats(args.reference)
    except (FileNotFoundError, ValueError) as exc:
        logger.error("%s", exc)
        return 2
    numeric_features = sorted(reference.get("numeric", {}))

    drift_report = _load_drift_report(args.drift_report)
    if args.log.exists():
        records, n_invalid = read_prediction_window(args.log, args.window)
    else:
        logger.warning("prediction log not found: %s", args.log)
        records, n_invalid = [], 0
    data_quality = check_data_quality(
        records,
        n_invalid,
        model_features=model_features,
        numeric_features=numeric_features,
        min_sample=args.min_sample,
        max_invalid_fraction=args.max_invalid_fraction,
        max_violation_fraction=args.max_violation_fraction,
    )
    cooldown = check_cooldown(args.state, min_interval_seconds=args.cooldown_seconds)

    promotion = None
    if args.challenger is not None:
        try:
            evidence = _load_challenger_evidence(args.challenger)
            promotion = check_promotion(
                evidence["y_true_log"],
                evidence["pred_champion_log"],
                evidence["pred_challenger_log"],
                champion=str(evidence.get("champion") or _current_champion_name()),
                challenger=str(evidence["name"]),
                split=str(evidence.get("split", "val")),
                min_rmsle_margin=args.min_margin,
                n_resamples=args.bootstrap_resamples,
                seed=args.seed,
            )
        except (OSError, ValueError) as exc:
            logger.error("invalid challenger evidence %s: %s", args.challenger, exc)
            return 2

    decision = decide(drift_report, data_quality, cooldown, promotion)
    print(json.dumps(decision, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
