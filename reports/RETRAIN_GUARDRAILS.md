# PropPulse — Retraining Guardrails around the Drift Loop

**Date:** 2026-09-14 · **Scope:** README "Planned improvements" → *Retraining
guardrails around the drift loop (cooldowns, champion/challenger promotion
gates, data-quality checks before retraining)* · **Status:** implemented +
tested (38 new tests green; full suite green)

The PSI drift check (`ml/monitoring/drift_check.py`) raises a
`retraining_recommended` flag in `reports/drift/latest.json`. This slice adds
the guardrail layer between that flag and any human action, as a new module
`ml/monitoring/retrain_guard.py` with three independently testable gates and
one decision CLI:

```
logs/predictions.jsonl ─┐
reports/drift/latest.json ├─> python -m ml.monitoring.retrain_guard
models/feature_list.json  │         │  prints ONE JSON decision on stdout
models/monitoring/reference_stats.json ┘  ▼
            {retrain_recommended, gates: {...}, reasons: [...]}  →  ALERT
```

**Nothing here ever retrains or promotes automatically** (docs/DEPLOYMENT.md
§7: wire the decision to an alert, not a retraining job). The CLI is
read-only by default and exits 0 for every decision — including missing
logs/reports, which fail closed (no recommendation) instead of crashing, so it
is safe to run on a schedule before first traffic. Exit code 2 is reserved
for missing/corrupt required artifacts (feature list, drift reference,
challenger evidence), matching the drift_check CLI contract.

## Gate semantics

| Gate | Function | Passes when | Fails when (effect) |
|------|----------|-------------|---------------------|
| Data-quality | `check_data_quality` | ≥ `min_sample` valid records (default 200, same as the drift minimum), unparseable lines ≤ 5% of the window, records with feature violations ≤ 5% | Thin window, log corruption, or schema breakage **blocks retraining** — retraining on a broken window would bake the logging bug into the next model |
| Cooldown | `check_cooldown` | No recorded retrain event, or ≥ `min_interval_seconds` since `last_retrain_at` (default 24 h) | Too-soon retrain blocked; **corrupt, timezone-naive or future-dated state fails closed** |
| Promotion | `check_promotion` | — (recommends only) | Challenger is *recommended* only if it beats the champion on the SAME split by ≥ `min_rmsle_margin` RMSLE (default 0.005) **and** the paired-bootstrap 95% CI of `RMSLE(champion) − RMSLE(challenger)` excludes 0 |

### 1. Data-quality gate

Validates the recent prediction-log window against the full `MODEL_FEATURES`
schema (94 features from `models/feature_list.json`; the numeric subset comes
from the drift reference, `models/monitoring/reference_stats.json`). Per
record it counts:

- **missing feature fields** — any expected feature absent from `features`;
- **non-finite numerics** — NaN/±inf in a numeric feature (JSON `NaN` parses
  to a float, so it is caught here, not by the JSON parser);
- **schema/type violations** — strings, nulls or bools in numeric features;
  non-strings in categorical features.

Unknown *extra* keys are ignored so the log schema can evolve ahead of the
checker. All three violation kinds share one tolerance
(`--max-violation-fraction`, default 0.05) with per-kind counts in the
decision payload; unparseable log lines have their own tolerance
(`--max-invalid-fraction`, default 0.05, counted by the drift check's
`read_prediction_window`, which is reused verbatim).

### 2. Cooldown gate

State file: `models/monitoring/retrain_state.json` (a new artifact — nothing
existing is overwritten), written only by `record_retrain_event(...)` or the
CLI's explicit `--record-retrain` flag after a human-driven retraining run:

```json
{"last_retrain_at": "2026-09-14T10:00:00+00:00",
 "recorded_by": "ml.monitoring.retrain_guard"}
```

An absent file means "never retrained" and passes. Anything unreadable
(corrupt JSON, missing key, timezone-naive or future-dated timestamp) fails
closed with a reason naming the problem — a guardrail must not silently lose
the cooldown.

### 3. Promotion gate

Reuses `ml.evaluation.select.paired_bootstrap_rmsle_diff` (seed 42, 2000
resamples by default) on log1p-space predictions from the SAME evaluation
split — the three arrays must be equal-length paired rows (enforced before
the bootstrap, since numpy broadcasting would mask a length mismatch), and
the split label is carried into the decision for auditability. A positive
diff `RMSLE(champion) − RMSLE(challenger)` means the challenger is better.
Both conditions are required:

1. `observed_diff >= min_rmsle_margin` (practical-significance bar), and
2. `ci_low > 0` (the 95% CI of the diff excludes 0 — statistical decisiveness).

A decisive-but-tiny win fails (1); a large-but-noisy win fails (2). The gate
only RECOMMENDS a human promotion review — there is no write path to
`models/champion.json` or `models/registry/`, and promotion continues to go
through `ml.evaluation.evaluate` + human review.

### Decision combination (`decide`)

`retrain_recommended` = drift report recommends (status `ok` + flag) **AND**
data-quality passes **AND** cooldown passes. The promotion gate is reported
independently under `gates.promotion.promotion_recommended` and never flips
the retraining flag (promotion swaps in an already-trained challenger;
retraining fits on new data — different actions, different alerts).

## CLI

```bash
.venv/Scripts/python.exe -m ml.monitoring.retrain_guard \
    [--window 500] [--log logs/predictions.jsonl] \
    [--drift-report reports/drift/latest.json] \
    [--state models/monitoring/retrain_state.json] \
    [--cooldown-seconds 86400] [--min-sample 200] \
    [--challenger challenger.json] [--min-margin 0.005] \
    [--record-retrain]
```

Challenger evidence file (produced by a human evaluation run):

```json
{"name": "xgboost_v2", "split": "val",
 "y_true_log": [...], "pred_champion_log": [...], "pred_challenger_log": [...]}
```

The champion name is resolved from `models/champion.json` (read-only) unless
the evidence file carries its own `"champion"` key.

### Example 1 — real run against the repo's current state (2026-09-14)

The committed drift report is `no_data` (log was empty when it last ran), so
the decision is negative even though the data-quality gate validates 500 real
logged predictions against the real 94-feature schema cleanly:

```
$ .venv/Scripts/python.exe -m ml.monitoring.retrain_guard ; echo exit=$?
{
  "timestamp": "2026-09-14T10:19:17.577297+00:00",
  "retrain_recommended": false,
  "gates": {
    "drift": {
      "status": "no_data",
      "retraining_recommended": false,
      "drifted_features": [],
      "n_predictions": 0,
      "max_psi": null
    },
    "data_quality": {
      "passed": true,
      "n_records": 500,
      "n_invalid_lines": 0,
      "invalid_fraction": 0.0,
      "min_sample": 200,
      "n_missing_feature_records": 0,
      "n_non_finite_records": 0,
      "n_wrong_type_records": 0,
      "violation_fraction": 0.0,
      "reasons": [
        "window OK: 500 valid record(s), 0 invalid line(s), feature violations within tolerance"
      ]
    },
    "cooldown": {
      "passed": true,
      "state_path": "models/monitoring/retrain_state.json",
      "last_retrain_at": null,
      "elapsed_seconds": null,
      "min_interval_seconds": 86400.0,
      "reasons": [
        "no retraining event recorded (models/monitoring/retrain_state.json absent); cooldown not active"
      ]
    },
    "promotion": {
      "evaluated": false,
      "promotion_recommended": false
    }
  },
  "reasons": [
    "drift gate: latest report does not recommend retraining (status='no_data', retraining_recommended=False)",
    "data-quality gate: window OK: 500 valid record(s), 0 invalid line(s), feature violations within tolerance",
    "cooldown gate: no retraining event recorded (models/monitoring/retrain_state.json absent); cooldown not active",
    "promotion gate: not evaluated (no challenger evidence supplied)",
    "decision: no retraining recommended"
  ]
}
exit=0
```

### Example 2 — positive decision (synthetic drift-positive report + challenger)

Same CLI pointed at a synthetic 250-line log, a drift report recommending
retraining, and clear-win challenger evidence (temp paths elided to `<tmp>`):

```
$ .venv/Scripts/python.exe -m ml.monitoring.retrain_guard \
    --log <tmp>/predictions.jsonl --drift-report <tmp>/latest.json \
    --feature-list <tmp>/feature_list.json --reference <tmp>/reference_stats.json \
    --state <tmp>/retrain_state.json --challenger <tmp>/challenger.json
{
  "timestamp": "2026-09-14T10:20:30.786222+00:00",
  "retrain_recommended": true,
  "gates": {
    "drift": {
      "status": "ok", "retraining_recommended": true,
      "drifted_features": ["GrLivArea"], "n_predictions": 250, "max_psi": 0.87
    },
    "data_quality": { "passed": true, "n_records": 250, "...": "..." },
    "cooldown": { "passed": true, "last_retrain_at": null, "...": "..." },
    "promotion": {
      "evaluated": true,
      "promotion_recommended": true,
      "champion": "ridge",
      "challenger": "xgboost_v2",
      "split": "val",
      "n_rows": 200,
      "observed_rmsle_diff": 0.17360679774997895,
      "ci_low": 0.16166010488516724,
      "ci_high": 0.1857965224510319,
      "prob_challenger_better": 1.0,
      "min_rmsle_margin": 0.005,
      "margin_met": true,
      "ci_excludes_zero": true,
      "n_resamples": 2000,
      "seed": 42
    }
  },
  "reasons": [
    "drift gate: latest report recommends retraining (drifted features: GrLivArea)",
    "data-quality gate: window OK: 250 valid record(s), 0 invalid line(s), feature violations within tolerance",
    "cooldown gate: no retraining event recorded (<tmp>/retrain_state.json absent); cooldown not active",
    "promotion gate: RMSLE(ridge) - RMSLE(xgboost_v2) = 0.173607 on the val split (n=200); 95% CI [0.161660, 0.185797], P(challenger better)=1.000 (2000 paired resamples, seed 42)",
    "promotion gate: challenger 'xgboost_v2' clears the promotion gate: improvement 0.173607 >= 0.005 minimum RMSLE margin AND the 95% CI excludes 0 — RECOMMEND human promotion review; never auto-promote (docs/DEPLOYMENT.md §7)",
    "decision: retraining RECOMMENDED — flag only; a human reviews and triggers any run (never automatic, docs/DEPLOYMENT.md §7)"
  ]
}
```

## Wiring the alert (docs/DEPLOYMENT.md §7)

The decision JSON is designed to be consumed by an alerting rule, **never by
a retraining job**:

```bash
# Cron / Task Scheduler, right after the existing drift check:
.venv/Scripts/python.exe -m ml.monitoring.drift_check --window 500
.venv/Scripts/python.exe -m ml.monitoring.retrain_guard > logs/retrain_decision.json
```

- Alert (human review ticket / Slack page) when
  `retrain_recommended == true` — the drift loop plus all guardrails agree a
  retraining run is worth a human's time.
- Alert separately (model-governance review) when
  `gates.promotion.promotion_recommended == true` — a challenger has cleared
  both the margin and the bootstrap-CI bar against the serving champion.
- After a human actually runs the retraining pipeline, stamp the cooldown:
  `.venv/Scripts/python.exe -m ml.monitoring.retrain_guard --record-retrain > /dev/null`
  (or call `record_retrain_event()` from the runbook script). The next 24 h of
  drift noise will not re-trigger the alert.

## Tests

`tests/ml/test_retrain_guard.py` — 38 tests, all synthetic (tmp_path,
seconds-scale cooldowns, constructed log-space prediction arrays; no real
model training):

- **data-quality**: pass at exactly min sample; below-min failure; invalid-
  line fraction boundary; missing fields; NaN/±inf; wrong types (string/null/
  bool in numerics, non-string categoricals); violation tolerance boundary;
  unknown extra keys ignored; non-dict `features`.
- **cooldown**: absent state passes; within-interval blocks with remaining
  time; past-interval passes; `record_retrain_event` round-trip; corrupt /
  missing-key / naive / future-dated state all fail closed.
- **promotion**: clear win recommended; decisive-but-below-margin blocked;
  high-variance win whose CI spans 0 blocked; worse challenger blocked;
  mismatched/empty arrays raise.
- **decide**: all-pass recommends; each gate independently blocks; promotion
  surfaced without affecting the retraining flag; payload JSON-serializable.
- **CLI**: end-to-end positive run, missing drift report exits 0 with a
  negative decision, `--record-retrain` stamps and blocks, challenger
  evidence evaluates (champion name resolved from the real
  `models/champion.json`), invalid evidence / missing feature list exit 2,
  and a subprocess smoke run (`python -m ml.monitoring.retrain_guard`) with
  no runpy warning and exit 0.

## Files

| File | Change |
|------|--------|
| `ml/monitoring/retrain_guard.py` | **new** — three gates, `decide`, CLI |
| `tests/ml/test_retrain_guard.py` | **new** — 38 tests |
| `reports/RETRAIN_GUARDRAILS.md` | **new** — this report |
| `models/monitoring/retrain_state.json` | created only at runtime, by `--record-retrain` / `record_retrain_event` — never committed, never overwrites an existing artifact |

No existing file was modified; no new dependencies.
