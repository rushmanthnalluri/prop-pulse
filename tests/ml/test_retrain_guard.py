"""Unit tests for the retraining guardrails (``ml.monitoring.retrain_guard``).

Every gate is exercised on synthetic fixtures in tmp_path — a three-feature
schema (two numeric, one categorical), seconds-scale cooldowns, and paired
log-space prediction arrays. No real model training and no repo artifacts are
touched; the one subprocess smoke test runs the CLI against absent inputs.
"""
from __future__ import annotations

import json
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pytest

from ml.monitoring.retrain_guard import (
    DEFAULT_MIN_RMSLE_MARGIN,
    check_cooldown,
    check_data_quality,
    check_promotion,
    decide,
    main,
    record_retrain_event,
)
from ml.paths import REPO_ROOT

MODEL_FEATURES = ["GrLivArea", "OverallQual", "Neighborhood"]
NUMERIC_FEATURES = {"GrLivArea", "OverallQual"}

NOW = datetime(2026, 8, 18, 12, 0, 0, tzinfo=timezone.utc)


def _record(gr_liv_area=1500.0, overall_qual=7, neighborhood="NridgHt") -> dict:
    """One valid log record under the synthetic three-feature schema."""
    return {
        "timestamp": NOW.isoformat(),
        "payload": {},
        "features": {
            "GrLivArea": gr_liv_area,
            "OverallQual": overall_qual,
            "Neighborhood": neighborhood,
        },
        "prediction": {"estimated_price": 200000.0, "probability": 0.25, "cluster_id": 1},
        "model_version": "test_v1",
    }


def _records(n: int) -> list[dict]:
    return [_record(gr_liv_area=1500.0 + i) for i in range(n)]


# ---------------------------------------------------------------------------
# Data-quality gate
# ---------------------------------------------------------------------------


def test_data_quality_passes_clean_window_at_min_sample() -> None:
    """Exactly min_sample valid records with a conforming schema passes."""
    result = check_data_quality(
        _records(5),
        0,
        model_features=MODEL_FEATURES,
        numeric_features=NUMERIC_FEATURES,
        min_sample=5,
    )
    assert result.passed is True
    assert result.n_records == 5
    assert result.invalid_fraction == 0.0
    assert result.violation_fraction == 0.0
    assert (result.n_missing_feature_records, result.n_non_finite_records,
            result.n_wrong_type_records) == (0, 0, 0)
    assert len(result.reasons) == 1


def test_data_quality_fails_below_min_sample() -> None:
    """One record short of the minimum blocks the gate."""
    result = check_data_quality(
        _records(4),
        0,
        model_features=MODEL_FEATURES,
        numeric_features=NUMERIC_FEATURES,
        min_sample=5,
    )
    assert result.passed is False
    assert "minimum" in result.reasons[0]


def test_data_quality_invalid_line_fraction_boundary() -> None:
    """Unparseable lines fail only ABOVE the tolerated fraction."""
    passing = check_data_quality(
        _records(4), 1,  # 1/5 = 0.2, tolerated at exactly the max
        model_features=MODEL_FEATURES,
        numeric_features=NUMERIC_FEATURES,
        min_sample=1,
        max_invalid_fraction=0.2,
    )
    assert passing.invalid_fraction == pytest.approx(0.2)
    assert passing.passed is True

    failing = check_data_quality(
        _records(4), 2,  # 2/6 = 0.33 > 0.2
        model_features=MODEL_FEATURES,
        numeric_features=NUMERIC_FEATURES,
        min_sample=1,
        max_invalid_fraction=0.2,
    )
    assert failing.passed is False
    assert "unparseable" in failing.reasons[0]


def test_data_quality_missing_feature_field_fails() -> None:
    """A record missing an expected feature counts as a violation."""
    records = _records(4)
    del records[2]["features"]["Neighborhood"]
    result = check_data_quality(
        records,
        0,
        model_features=MODEL_FEATURES,
        numeric_features=NUMERIC_FEATURES,
        min_sample=1,
        max_violation_fraction=0.0,
    )
    assert result.passed is False
    assert result.n_missing_feature_records == 1
    assert result.violation_fraction == pytest.approx(0.25)
    assert "missing" in result.reasons[0]


def test_data_quality_violation_within_tolerance_still_passes() -> None:
    """One violating record out of five is tolerated at the 0.2 threshold."""
    records = _records(5)
    records[0]["features"]["GrLivArea"] = float("nan")
    result = check_data_quality(
        records,
        0,
        model_features=MODEL_FEATURES,
        numeric_features=NUMERIC_FEATURES,
        min_sample=1,
        max_violation_fraction=0.2,
    )
    assert result.violation_fraction == pytest.approx(0.2)
    assert result.passed is True


@pytest.mark.parametrize("bad_value", [float("nan"), float("inf"), float("-inf")])
def test_data_quality_non_finite_numeric_fails(bad_value: float) -> None:
    """NaN/±inf in a numeric feature is a non-finite violation."""
    records = _records(3)
    records[1]["features"]["OverallQual"] = bad_value
    result = check_data_quality(
        records,
        0,
        model_features=MODEL_FEATURES,
        numeric_features=NUMERIC_FEATURES,
        min_sample=1,
        max_violation_fraction=0.0,
    )
    assert result.passed is False
    assert result.n_non_finite_records == 1
    assert result.n_wrong_type_records == 0


@pytest.mark.parametrize(
    "feature,value",
    [
        ("GrLivArea", "big"),       # string in a numeric feature
        ("GrLivArea", None),        # null in a numeric feature
        ("GrLivArea", True),        # bool is not a valid JSON number here
        ("Neighborhood", 7),        # number in a categorical feature
        ("Neighborhood", None),     # null in a categorical feature
    ],
)
def test_data_quality_wrong_type_fails(feature: str, value: object) -> None:
    """Schema/type violations are counted per record and block the gate."""
    records = _records(3)
    records[1]["features"][feature] = value
    result = check_data_quality(
        records,
        0,
        model_features=MODEL_FEATURES,
        numeric_features=NUMERIC_FEATURES,
        min_sample=1,
        max_violation_fraction=0.0,
    )
    assert result.passed is False
    assert result.n_wrong_type_records == 1
    assert result.n_non_finite_records == 0


def test_data_quality_ignores_unknown_extra_features() -> None:
    """Forward-compatible: extra keys not in MODEL_FEATURES are not violations."""
    records = _records(3)
    for record in records:
        record["features"]["FutureFeature"] = 1.5
    result = check_data_quality(
        records,
        0,
        model_features=MODEL_FEATURES,
        numeric_features=NUMERIC_FEATURES,
        min_sample=1,
        max_violation_fraction=0.0,
    )
    assert result.passed is True


def test_data_quality_non_dict_features_counts_as_missing() -> None:
    """A record whose ``features`` is not a mapping violates defensively."""
    result = check_data_quality(
        [{"features": ["not", "a", "dict"]}],
        0,
        model_features=MODEL_FEATURES,
        numeric_features=NUMERIC_FEATURES,
        min_sample=1,
        max_violation_fraction=0.0,
    )
    assert result.passed is False
    assert result.n_missing_feature_records == 1


# ---------------------------------------------------------------------------
# Cooldown gate
# ---------------------------------------------------------------------------


def test_cooldown_passes_when_state_file_absent(tmp_path: Path) -> None:
    """No recorded retraining event → cooldown not active."""
    result = check_cooldown(tmp_path / "retrain_state.json", min_interval_seconds=60, now=NOW)
    assert result.passed is True
    assert result.last_retrain_at is None
    assert result.elapsed_seconds is None


def test_cooldown_blocks_within_interval(tmp_path: Path) -> None:
    """A retrain 30s ago fails a 60s cooldown and reports the remainder."""
    state = tmp_path / "retrain_state.json"
    record_retrain_event(state, when=NOW - timedelta(seconds=30))
    result = check_cooldown(state, min_interval_seconds=60, now=NOW)
    assert result.passed is False
    assert result.elapsed_seconds == pytest.approx(30.0)
    assert "remaining" in result.reasons[0]
    assert "60s cooldown" in result.reasons[0]


def test_cooldown_passes_after_interval(tmp_path: Path) -> None:
    """A retrain older than the interval clears the gate."""
    state = tmp_path / "retrain_state.json"
    record_retrain_event(state, when=NOW - timedelta(seconds=3600))
    result = check_cooldown(state, min_interval_seconds=60, now=NOW)
    assert result.passed is True
    assert result.elapsed_seconds == pytest.approx(3600.0)
    assert result.last_retrain_at == (NOW - timedelta(seconds=3600)).isoformat()


def test_record_retrain_event_round_trip(tmp_path: Path) -> None:
    """The stamped state file parses and drives the gate at both sides."""
    state = tmp_path / "nested" / "retrain_state.json"
    payload = record_retrain_event(state, when=NOW)
    assert json.loads(state.read_text())["last_retrain_at"] == NOW.isoformat()
    assert payload["recorded_by"] == "ml.monitoring.retrain_guard"
    assert check_cooldown(
        state, min_interval_seconds=60, now=NOW + timedelta(seconds=59)
    ).passed is False
    assert check_cooldown(
        state, min_interval_seconds=60, now=NOW + timedelta(seconds=60)
    ).passed is True


def test_cooldown_corrupt_state_fails_closed(tmp_path: Path) -> None:
    """Unparseable JSON, missing key and naive timestamp all fail closed."""
    corrupt = tmp_path / "corrupt.json"
    corrupt.write_text("not json {")
    assert check_cooldown(corrupt, min_interval_seconds=60, now=NOW).passed is False

    missing_key = tmp_path / "missing_key.json"
    missing_key.write_text(json.dumps({"other": 1}))
    result = check_cooldown(missing_key, min_interval_seconds=60, now=NOW)
    assert result.passed is False
    assert "failing closed" in result.reasons[0]

    naive = tmp_path / "naive.json"
    naive.write_text(json.dumps({"last_retrain_at": "2026-08-18T11:59:00"}))
    assert check_cooldown(naive, min_interval_seconds=60, now=NOW).passed is False


def test_cooldown_future_timestamp_fails_closed(tmp_path: Path) -> None:
    """A future-dated event (clock skew) blocks rather than passes."""
    state = tmp_path / "retrain_state.json"
    record_retrain_event(state, when=NOW + timedelta(seconds=3600))
    result = check_cooldown(state, min_interval_seconds=60, now=NOW)
    assert result.passed is False
    assert result.elapsed_seconds is not None and result.elapsed_seconds < 0
    assert "future" in result.reasons[0]


# ---------------------------------------------------------------------------
# Promotion gate
# ---------------------------------------------------------------------------


def _zeros(n: int) -> np.ndarray:
    return np.zeros(n, dtype=float)


def test_promotion_clear_challenger_win_is_recommended() -> None:
    """A large, consistent improvement clears margin and CI → recommended."""
    n = 200
    champion_err = np.where(np.arange(n) % 2 == 0, 0.3, 0.1)  # RMSLE ≈ 0.2236
    challenger_pred = np.full(n, 0.05)                        # RMSLE = 0.05
    result = check_promotion(
        _zeros(n), champion_err, challenger_pred,
        champion="ridge", challenger="xgboost_v2", split="val",
        n_resamples=500, seed=42,
    )
    assert result.observed_rmsle_diff > DEFAULT_MIN_RMSLE_MARGIN
    assert result.margin_met is True
    assert result.ci_excludes_zero is True
    assert result.ci_low > 0.0
    assert result.promotion_recommended is True
    assert result.n_rows == n
    assert result.split == "val"
    assert result.champion == "ridge"
    assert result.challenger == "xgboost_v2"
    assert "human promotion review" in result.reasons[-1]


def test_promotion_below_margin_not_recommended() -> None:
    """A statistically decisive but tiny improvement fails the margin check."""
    n = 100
    result = check_promotion(
        _zeros(n),
        np.full(n, 0.100),   # champion RMSLE 0.100
        np.full(n, 0.099),   # challenger RMSLE 0.099 → diff 0.001
        champion="ridge",
        challenger="xgboost_v2",
        min_rmsle_margin=0.005,
        n_resamples=200,
        seed=42,
    )
    assert result.observed_rmsle_diff == pytest.approx(0.001, abs=1e-9)
    assert result.ci_excludes_zero is True  # constant diff → degenerate CI
    assert result.margin_met is False
    assert result.promotion_recommended is False
    assert "minimum RMSLE margin" in result.reasons[-1]


def test_promotion_ci_spanning_zero_not_recommended() -> None:
    """A high-variance improvement whose CI includes 0 is not decisive."""
    n = 100
    # Half the rows: champion err 1.0, challenger 0.0; other half: 0.0 vs 0.9.
    # Observed diff ≈ 0.0707 (clears the margin) but resample diffs swing
    # negative ~14% of the time → the 95% CI includes 0.
    champion_err = np.where(np.arange(n) < n // 2, 1.0, 0.0)
    challenger_err = np.where(np.arange(n) < n // 2, 0.0, 0.9)
    result = check_promotion(
        _zeros(n), champion_err, challenger_err,
        champion="ridge", challenger="xgboost_v2",
        n_resamples=2000, seed=42,
    )
    assert result.margin_met is True
    assert result.ci_low < 0.0 < result.ci_high
    assert result.ci_excludes_zero is False
    assert result.promotion_recommended is False
    assert "not statistically decisive" in result.reasons[-1]


def test_promotion_worse_challenger_not_recommended() -> None:
    """A challenger with higher RMSLE fails on both conditions."""
    n = 100
    result = check_promotion(
        _zeros(n), np.full(n, 0.05), np.full(n, 0.2),
        champion="ridge", challenger="bad_model",
        n_resamples=200, seed=42,
    )
    assert result.observed_rmsle_diff < 0.0
    assert result.margin_met is False
    assert result.ci_excludes_zero is False
    assert result.promotion_recommended is False
    assert result.prob_challenger_better == pytest.approx(0.0)


def test_promotion_rejects_mismatched_or_empty_arrays() -> None:
    """Unequal-length or empty inputs surface the paired-bootstrap ValueError."""
    with pytest.raises(ValueError):
        check_promotion(
            [0.0, 0.0], [0.1, 0.1], [0.1],
            champion="a", challenger="b", n_resamples=10,
        )
    with pytest.raises(ValueError):
        check_promotion([], [], [], champion="a", challenger="b", n_resamples=10)


# ---------------------------------------------------------------------------
# decide() — gate combination
# ---------------------------------------------------------------------------


def _dq(passed: bool) -> object:
    return check_data_quality(
        _records(5 if passed else 0),
        0,
        model_features=MODEL_FEATURES,
        numeric_features=NUMERIC_FEATURES,
        min_sample=5,
    )


def _cd(tmp_path: Path, passed: bool) -> object:
    state = tmp_path / ("state_ok.json" if passed else "state_recent.json")
    if not passed:
        record_retrain_event(state, when=NOW - timedelta(seconds=30))
    return check_cooldown(state, min_interval_seconds=60, now=NOW)


def _drift_report(recommends: bool) -> dict:
    return {
        "status": "ok",
        "retraining_recommended": recommends,
        "drifted_features": ["GrLivArea"] if recommends else [],
        "n_predictions": 5,
        "max_psi": 1.23 if recommends else 0.01,
    }


def test_decide_recommends_only_when_all_gates_pass(tmp_path: Path) -> None:
    """Drift flag + data-quality pass + cooldown pass → retrain recommended."""
    decision = decide(_drift_report(True), _dq(True), _cd(tmp_path, True))
    assert decision["retrain_recommended"] is True
    assert set(decision["gates"]) == {"drift", "data_quality", "cooldown", "promotion"}
    assert decision["gates"]["promotion"] == {
        "evaluated": False,
        "promotion_recommended": False,
    }
    assert decision["gates"]["drift"]["drifted_features"] == ["GrLivArea"]
    assert any("RECOMMENDED" in reason for reason in decision["reasons"])
    # The payload is JSON-serializable as printed by the CLI.
    assert json.loads(json.dumps(decision))["retrain_recommended"] is True


def test_decide_blocks_when_drift_report_does_not_recommend(tmp_path: Path) -> None:
    decision = decide(_drift_report(False), _dq(True), _cd(tmp_path, True))
    assert decision["retrain_recommended"] is False
    assert "does not recommend" in decision["reasons"][0]


def test_decide_blocks_on_data_quality_failure(tmp_path: Path) -> None:
    decision = decide(_drift_report(True), _dq(False), _cd(tmp_path, True))
    assert decision["retrain_recommended"] is False
    assert decision["gates"]["data_quality"]["passed"] is False
    assert any("data-quality gate" in reason for reason in decision["reasons"])


def test_decide_blocks_on_active_cooldown(tmp_path: Path) -> None:
    decision = decide(_drift_report(True), _dq(True), _cd(tmp_path, False))
    assert decision["retrain_recommended"] is False
    assert decision["gates"]["cooldown"]["passed"] is False
    assert any("cooldown gate" in reason for reason in decision["reasons"])


def test_decide_surfaces_promotion_independently(tmp_path: Path) -> None:
    """A promotion recommendation never flips the retraining flag."""
    n = 200
    promotion = check_promotion(
        _zeros(n),
        np.where(np.arange(n) % 2 == 0, 0.3, 0.1),
        np.full(n, 0.05),
        champion="ridge",
        challenger="xgboost_v2",
        n_resamples=500,
        seed=42,
    )
    decision = decide(_drift_report(False), _dq(True), _cd(tmp_path, True), promotion)
    assert decision["retrain_recommended"] is False
    assert decision["gates"]["promotion"]["promotion_recommended"] is True
    assert any("promotion gate" in reason for reason in decision["reasons"])


# ---------------------------------------------------------------------------
# CLI — in-process main() with synthetic artifacts in tmp_path
# ---------------------------------------------------------------------------


@pytest.fixture()
def cli_artifacts(tmp_path: Path) -> dict[str, Path]:
    """Synthetic feature list, drift reference, log and drift report."""
    feature_list = tmp_path / "feature_list.json"
    feature_list.write_text(json.dumps({"features": MODEL_FEATURES}))
    reference = tmp_path / "reference_stats.json"
    reference.write_text(json.dumps({
        "numeric": {
            "GrLivArea": {"bin_edges": [0.0, 2000.0, 5000.0],
                          "expected_proportions": [0.6, 0.4]},
            "OverallQual": {"bin_edges": [0.0, 5.0, 10.0],
                            "expected_proportions": [0.5, 0.5]},
        }
    }))
    log = tmp_path / "predictions.jsonl"
    log.write_text("".join(json.dumps(record) + "\n" for record in _records(5)))
    report = tmp_path / "latest.json"
    report.write_text(json.dumps(_drift_report(True)))
    return {
        "feature_list": feature_list,
        "reference": reference,
        "log": log,
        "report": report,
        "state": tmp_path / "retrain_state.json",
    }


def _cli_args(artifacts: dict[str, Path], *extra: str) -> list[str]:
    return [
        "--log", str(artifacts["log"]),
        "--drift-report", str(artifacts["report"]),
        "--feature-list", str(artifacts["feature_list"]),
        "--reference", str(artifacts["reference"]),
        "--state", str(artifacts["state"]),
        "--min-sample", "5",
        "--cooldown-seconds", "60",
        *extra,
    ]


def test_cli_recommends_retrain_when_all_gates_pass(
    cli_artifacts: dict[str, Path], capsys: pytest.CaptureFixture
) -> None:
    assert main(_cli_args(cli_artifacts)) == 0
    decision = json.loads(capsys.readouterr().out)
    assert decision["retrain_recommended"] is True
    assert decision["gates"]["data_quality"]["passed"] is True
    assert decision["gates"]["cooldown"]["passed"] is True
    assert decision["gates"]["promotion"]["evaluated"] is False


def test_cli_missing_drift_report_exits_zero_without_recommendation(
    cli_artifacts: dict[str, Path], capsys: pytest.CaptureFixture
) -> None:
    cli_artifacts["report"].unlink()
    assert main(_cli_args(cli_artifacts)) == 0
    decision = json.loads(capsys.readouterr().out)
    assert decision["retrain_recommended"] is False
    assert decision["gates"]["drift"]["status"] == "missing"


def test_cli_record_retrain_stamps_state_and_blocks(
    cli_artifacts: dict[str, Path], capsys: pytest.CaptureFixture
) -> None:
    """--record-retrain writes the state file; the same run then blocks."""
    assert main(_cli_args(cli_artifacts, "--record-retrain")) == 0
    decision = json.loads(capsys.readouterr().out)
    state = json.loads(cli_artifacts["state"].read_text())
    assert datetime.fromisoformat(state["last_retrain_at"]).tzinfo is not None
    assert decision["retrain_recommended"] is False
    assert decision["gates"]["cooldown"]["passed"] is False
    # A later run (no new event) stays blocked for the cooldown window.
    assert main(_cli_args(cli_artifacts)) == 0
    decision = json.loads(capsys.readouterr().out)
    assert decision["retrain_recommended"] is False
    assert decision["gates"]["cooldown"]["passed"] is False


def test_cli_challenger_evidence_evaluates_promotion_gate(
    tmp_path: Path, cli_artifacts: dict[str, Path], capsys: pytest.CaptureFixture
) -> None:
    n = 200
    evidence = tmp_path / "challenger.json"
    evidence.write_text(json.dumps({
        "name": "xgboost_v2",
        "split": "val",
        "y_true_log": [0.0] * n,
        "pred_champion_log": [0.3 if i % 2 == 0 else 0.1 for i in range(n)],
        "pred_challenger_log": [0.05] * n,
    }))
    assert main(_cli_args(cli_artifacts, "--challenger", str(evidence))) == 0
    decision = json.loads(capsys.readouterr().out)
    promotion = decision["gates"]["promotion"]
    assert promotion["evaluated"] is True
    assert promotion["promotion_recommended"] is True
    assert promotion["champion"] == "ridge"  # resolved from models/champion.json
    assert promotion["challenger"] == "xgboost_v2"
    assert decision["retrain_recommended"] is True


def test_cli_invalid_challenger_evidence_exits_2(
    tmp_path: Path, cli_artifacts: dict[str, Path], capsys: pytest.CaptureFixture
) -> None:
    bad = tmp_path / "bad_challenger.json"
    bad.write_text(json.dumps({"name": "x", "y_true_log": [0.0],
                               "pred_champion_log": [0.1, 0.1],
                               "pred_challenger_log": [0.1]}))
    assert main(_cli_args(cli_artifacts, "--challenger", str(bad))) == 2
    capsys.readouterr()


def test_cli_missing_feature_list_exits_2(
    cli_artifacts: dict[str, Path], capsys: pytest.CaptureFixture
) -> None:
    cli_artifacts["feature_list"].unlink()
    assert main(_cli_args(cli_artifacts)) == 2
    capsys.readouterr()


def test_cli_module_run_no_data_exit_zero_no_runpy_warning(tmp_path: Path) -> None:
    """``python -m ml.monitoring.retrain_guard`` on absent inputs: exit 0."""
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "ml.monitoring.retrain_guard",
            "--log", str(tmp_path / "absent.jsonl"),
            "--drift-report", str(tmp_path / "absent.json"),
            "--state", str(tmp_path / "absent_state.json"),
        ],
        capture_output=True,
        text=True,
        cwd=REPO_ROOT,
        timeout=120,
    )
    assert result.returncode == 0
    assert "RuntimeWarning" not in result.stderr
    decision = json.loads(result.stdout)
    assert decision["retrain_recommended"] is False
    assert decision["gates"]["drift"]["status"] == "missing"
    assert decision["gates"]["cooldown"]["passed"] is True
