# PropPulse — Richer Hyperparameter Search + Nested CV

Addresses the README "Planned improvements" item *"Richer hyperparameter search
(larger budgets, Bayesian HPO) and nested CV for unbiased model-comparison
estimates"*. Implemented in `ml/training/hpo.py`; nothing under `models/` was
modified and the shipped champions are untouched — this is an audit of whether
a bigger search budget would have changed the wave-3 champion decision, not a
retrain.

**Exact command run** (from repo root, ~13.5 min on this 12-core machine):

```
.venv/Scripts/python.exe -m ml.training.hpo --budget 26 --outer-folds 3
```

Results are logged to the dedicated MLflow experiment `hpo-nested-cv` (one run
per candidate, params + nested-CV metrics + a JSON artifact). The wave-3
`regression` experiment was not touched.

## 1. Protocol

- **Data**: train split only (945 rows × 94 features, YrSold ≤ 2008). The
  val/test rows were never loaded — nested CV gives the unbiased estimate, so
  the validation split stays pristine for the original selection record.
- **Budget**: 26 sampled configurations per candidate — 2× the largest wave-3
  budget (13-point ridge grid) and >3× the tree budget (`n_iter=8`). Inner CV
  is the same 5-fold `KFold(shuffle, seed=42)` wave 3 used, scoring =
  log-space RMSE (target is `log1p(SalePrice)`, ADR-10, so inner score ≡ RMSLE).
- **Nested CV**: outer `KFold(3, shuffle, seed=42)` on the train split; each
  outer fold re-runs the *complete* inner RandomizedSearchCV (26 iters × 5
  folds) on the outer-train partition and scores the refit best on the held-out
  outer partition. Mean ± sample std across outer folds is the unbiased RMSLE
  estimate of the full tuning procedure.
- **Champion baseline**: the shipped configuration (ridge, alpha=100, from
  `models/regression/metrics.json`) evaluated as a *fixed* config — no inner
  search — under the identical outer folds.
- **Seeds** = 42 everywhere (`RANDOM_SEED`); search-level `n_jobs=-1`,
  estimator `n_jobs=1` to avoid oversubscription.

## 2. Search spaces (all wider than wave 3)

| candidate | space |
|---|---|
| ridge | `alpha ~ loguniform(1e-2, 1e4)` (wave 3: 13-point grid on [1e-3, 1e3]) |
| xgboost | `n_estimators ~ randint(200, 801)`, `learning_rate ~ loguniform(0.01, 0.2)`, `max_depth ~ randint(2, 9)`, `min_child_weight ~ randint(1, 8)`, `subsample ~ U(0.5, 1)`, `colsample_bytree ~ U(0.5, 1)`, `reg_lambda ~ loguniform(0.1, 100)` (wave 3 fixed n_estimators=500, lr=0.05, subsample=colsample=0.8 and searched 3 values each of max_depth/min_child_weight/reg_lambda) |
| random_forest | `max_depth ∈ {None,10,20,30,40}`, `min_samples_leaf ∈ {1,2,4,8}`, `max_features ∈ {0.2,0.3,0.5,0.7,1.0}` (wave 3: 4/3/3-value subsets) |

Lasso is omitted (wave 3 showed it dominated by ridge; it adds nothing to the
champion question); LinearRegression has no hyperparameters.

## 3. Results

| candidate | nested-CV RMSLE (mean ± std) | outer folds | inner tuned CV (log RMSE) | tuned params |
|---|---|---|---|---|
| ridge (tuned) | **0.1110 ± 0.0066** | 0.1066 / 0.1186 / 0.1079 | 0.1095 | alpha=39.1 |
| xgboost (tuned) | 0.1204 ± 0.0074 | 0.1233 / 0.1260 / 0.1120 | 0.1148 | depth=3, lr=0.080, n=573, mcw=4, sub=0.78, col=0.74, λ=0.45 |
| random_forest (tuned) | 0.1304 ± 0.0055 | 0.1348 / 0.1323 / 0.1242 | 0.1291 | depth=20, min_leaf=1, max_feat=0.3 |
| **champion (ridge alpha=100, fixed)** | **0.1119 ± 0.0050** | 0.1093 / 0.1177 / 0.1088 | — | — |

Uncertainty note: with 3 outer folds the std is a 2-df sample estimate —
treat ±0.005–0.007 as the scale of the noise, not a tight CI.

## 4. Conclusion — would the champion decision have changed? No.

- **Ridge stays on top.** Every tuned candidate's nested-CV estimate is worse
  than or indistinguishable from the shipped ridge configuration. Tuned
  xgboost (0.1204) is ~1.3 std *above* tuned ridge (0.1110) in the pessimistic
  direction; random forest (0.1304) is clearly worse. Doubling the search
  budget does not promote any challenger — consistent with the wave-3 paired
  bootstrap, which already found the ridge/xgboost val gap statistically
  indecisive (`models/champion.json`).
- **The shipped alpha=100 was already near-optimal.** Retuning with a
  continuous space and 2× budget picked alpha≈39 on the full train split, but
  its nested estimate (0.1110 ± 0.0066) vs the fixed champion (0.1119 ± 0.0050)
  differs by 0.0009 — a fifth of one std. Under the wave-3 one-SE rule the
  stronger regularisation was the right call; there is no evidence to reopen it.
- **Honest caveat**: nested CV prices the *tuning procedure* on train-era
  (≤2008) resamples; the champion was selected on the 2009 val split (val
  RMSLE 0.1354). The two numbers answer different questions — this report
  answers "would a bigger search budget have picked a different model?" (no),
  not "is the deployed champion's error lower than reported?" (see
  `reports/MODEL_EVALUATION.md` for that).
- No retrain, no registry change: `models/champion.json` and
  `models/registry/` remain the source of truth.
