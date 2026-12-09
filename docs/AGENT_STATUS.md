# PropPulse — Agent Status

> **Archive note:** This file records the 2026-08 implementation chronology and
> earlier verification snapshots. It is not current release status. Use the
> root [`RELEASE_STATUS.md`](../RELEASE_STATUS.md) and the latest CI verification
> artifact for the exact commit being evaluated.

---
Lead/Orchestrator: Kimi (this session). Owns spec, architecture, integration, final QA sign-off.

| Wave | Agent | Scope | Status |
|---|---|---|---|
| 1 | scaffold | dirs, venv, requirements, pytest.ini, .env.example, .gitignore | done |
| 1 | data-engineering | extract dataset, ml/data/*, processed splits, geo lookup, DOM sim, data tests | done |
| 2 | eda | EDA analysis, figures/, reports/EDA_REPORT.md, executed notebook | done |
| 2 | features | ml/features/*, stats/defaults artifacts, feature tests | done |
| 3 | regression | ml/training/train_regression.py, 5 models, metrics, MLflow | done |
| 3 | classification | ml/training/train_classification.py, 4 models + calibration, metrics | done |
| 3 | clustering | ml/clustering/*, DBSCAN, cluster stats + figures | done |
| 4 | evaluation | ml/evaluation/*, champion.json, registry, MODEL_EVALUATION.md | done |
| 4 | monitoring | ml/monitoring/*, PSI, reference stats, drift CLI | done |
| 5 | explainability | ml/explainability/*, SHAP artifacts + service | done |
| 5 | backend | backend/* full FastAPI service + API tests | done |
| 6 | frontend | frontend/* Vite+React dashboard | done |
| 6 | devops | docker/*, docker-compose.yml, CI workflow | done |
| 7 | integration-tests | tests/integration/*, run full suite, fix failures | done |
| 7 | documentation | README.md, docs/API.md, docs/METHODOLOGY.md, docs updates | done |
| 8 | final-qa | end-to-end smoke test, fixes, status update | done |

**FINAL VERDICT (waves 1–8): PASS** — 114 tests green; live API smoke on all 8 endpoints; frontend build+preview green;
docker compose config valid; hygiene scan clean. Evidence: `docs/agent-log/final-qa.md`.
Known limitations are documented in `README.md` (Limitations) and the final-qa log.

## Wave 9 — production hardening (2026-08-07)

| Wave | Agent | Scope | Status |
|---|---|---|---|
| 9a | dom-adapter | real-data DOM provider (DOM_PROVIDER=csv), validation, byte-identical default | done |
| 9a | geography | property_geo.csv override, docs/GEOGRAPHY.md, external data provenance | done |
| 9a | docker-build | real compose build + in-container smoke (reports/DOCKER_SMOKE.md) | done |
| 9a | playwright-e2e | e2e/ Playwright suite 5/5, docs/screenshots/ | done |
| 9a | security-audit | headers/body-limit middleware, leak fix, audits (reports/SECURITY.md) | done |
| 9a | performance | load test + bottleneck analysis (reports/PERFORMANCE.md) | done |
| 9b | reproducibility-audit | full audit PASS (reports/REPRODUCIBILITY.md) | done |
| 9b | latency-fix | /predict p50 ~800→197 ms, byte-identical predictions | done |
| 9c | polish | README verification table + showcase, DEMO.md, doc fixes | done |

**RELEASE: v1.0.0 — see `FINAL-RELEASE.md`.** Lead final run: 162 tests passed; live `/predict` smoke PASS.

## Forensic audit (2026-08-07) — see `docs/audit/FINAL_AUDIT.md`

23 audit agents (waves A/B) + 7 fix agents (wave C) + orchestrator consistency pass.
0 P0 / 0 P1 / 15 P2 / ~30 P3 — all P2 and material P3 fixed with regression tests.
Post-audit: **210 pytest passed**, **24/24 Playwright**, live smoke byte-identical predictions.
Every document reconciled to verified reality (48 doc edits).

## Wave 10 — product hardening + release v1.1.0 (2026-08-08)

Decision log: `docs/agent-log/wave-10-orchestrator.md`; final report: `docs/agent-log/final-release.md`.

| Wave | Agent | Scope | Status |
|---|---|---|---|
| 10 | recon-1 | PlacementPredict reverse-engineering (read-only): reference map, 11 adoption candidates | done |
| 10 | recon-2 | v1.0.0 independent re-verification: claims real (210/210 tests, 8/8 endpoints live, no canned responses); 1 flaky latency test found | done |
| 10 | recon-3 | red-team ML integrity: 3 objections (UI velocity caveat, sale_date extrapolation, ADR-3 formula) | done |
| 10 | recon-4 | innovation/product review: 6 ranked features + cut list | done |
| 10 | impl-1 | backend: /market/comps, /market/trends, market_position, confidence flags, serving calendar clamp | done |
| 10 | impl-2 | frontend valuation page: comps panel, market-position strip, scenario explorer, confidence, prefill, declutter | done |
| 10 | impl-3 | frontend map/insights/client: velocity caveats everywhere, gauge badge wording, trends chart, declutter | done |
| 10 | impl-4 | docs: ADR-3 fix, METHODOLOGY disclosures, MODEL_CARD.md, API.md | done |
| 10 | impl-5 | tests/CI: flaky-test fix, clamp tests, pip-audit --strict + npm audit --audit-level=high gates | done |
| 10 | integ-1 | cross-agent seam reconciliation + full re-verification (227/227 green at the time; all 10 endpoints live-verified) | done |
| 10 | e2e-1 | Playwright reconciliation + wave-10 coverage: 27/27 (3 spec files), 5 refreshed screenshots | done |
| 10 | redteam-2 | objection-resolution verification + new-feature attack: OBJ-1/2/3 RESOLVED, 1 blocker + 2 should-fixes filed | done |
| 10 | fix-1 | remediation: remodel-year clamp, scenario slider bounds, disclosure parity; 232/232 green, live smoke verified | done |

**FINAL VERDICT: PASS** — **232 pytest passed** (0 xfail/xpass, ~51 s); **27/27 Playwright** (3 spec files,
Chromium headless); **10 endpoints** live-verified; frontend build zero-warning, lint clean; red-team
objections + blocker resolved. **RELEASE: v1.1.0 — see `FINAL-RELEASE.md`.**

---

## Waves 11–12 (2026-08-08 → 09): frontend rebuild + guided ML workbench

| Wave | Agent | Scope | Status |
|---|---|---|---|
| 11 | recon ×4 | PlacementPredict UI inventory + design system; PropPulse API contract (live-captured); frontend audit | done |
| 11 | ux-architect | `docs/frontend/proppulse-ux-architecture.md` — tokens, IA, page specs, states | done |
| 11 | foundation ×2 | token layer + Layout/StateView/ErrorBoundary + Toast/BusyButton/sortable primitives; hardened api client + hooks | done |
| 11 | pages ×5 | Overview / Valuation / Market / Model Insights / Health rebuilt to spec | done |
| 11 | integration + audits | cachedGet signal fix; bundle 745→368 kB entry; e2e rewrite; browser-QA + red-team + pixel audits → 3 P0/6 P1/3 P2 all fixed | done |
| 12 | workflow-recon ×2 | `workflow-mechanics.md` (reference) + `ml-capability-inventory.md` | done |
| 12 | workflow-architect | `workflow-architecture.md` — dataset model, subprocess job protocol, sandbox isolation | done |
| 12 | WF-B1–B4 | `ml/workflow/*` (datasets/split/prepare/profile/train/evaluate/predict/job) + `/workflow/*` HTTP layer + integration tests incl. champion-isolation proofs | done |
| 12 | WF-F1–F5 | workbench shell (12-stage stepper, server-truth gating) + all 12 stages + e2e journey | done |
| 12 | redteam + qa + fix | workflow red team (8/10, 9/10 SOUND) + exploratory QA → F1/M1/m2–m5/p1–p3 all fixed | done |

**VERDICT (2026-08-09): PASS** — **454 pytest passed** (292 root + 162 backend, 0 failures); **45/45 Playwright**
(4 spec files, Chromium headless) incl. the 12-test guided-workflow journey; champion artifacts/mlruns/prediction-log
isolation proven by test; frontend build clean (entry ~373 kB gzip ~117 kB), lint 0 errors. Workbench trains sandboxed
user models under `models/workflow/` only — champions and the five product pages untouched.

---

## Wave 13 (2026-09-14): API hardening, MLOps tooling, image slimming, valuation print/share

| Wave | Agent | Scope | Status |
|---|---|---|---|
| 13 | api-security | opt-in `ApiKeyAuthMiddleware` (`API_KEY` → `X-API-Key` header, 401, `GET /health` exempt) + `RateLimitMiddleware` (`RATE_LIMIT_RPM`, per-IP sliding 60 s window on POSTs, 429 + `Retry-After`) in `backend/app/security.py`, wired before `CORSMiddleware`; tests in `backend/tests/test_security.py` | done |
| 13 | retrain-guardrails | `ml/monitoring/retrain_guard.py` + CLI — data-quality, cooldown, and champion/challenger promotion gates over the drift loop (recommendation only); `reports/RETRAIN_GUARDRAILS.md` | done |
| 13 | hpo-nested-cv | `ml/training/hpo.py` + CLI — 2×-budget `RandomizedSearchCV` + train-only nested CV; champions untouched; `reports/HPO_NESTED_CV.md` | done |
| 13 | log-rotation | `scripts/rotate_prediction_log.py` — atomic size-budget rotation + archive pruning of `logs/predictions.jsonl`; `tests/scripts/test_rotate_prediction_log.py` | done |
| 13 | docker-slim | two-stage digest-pinned `docker/backend.Dockerfile` + digest-pinned frontend base images; static validation only (no Docker daemon) — `reports/DOCKER_SLIM.md` | done (real build pending a daemon) |
| 13 | valuation-print-share | print/PDF export (`PrintReport.jsx`, `styles/print.css`) + full-state "copy share link" (`shareLink.js`, legacy `?neighborhood=` prefill preserved) on the Valuation page | done |
| 13 | e2e finish (parallel) | new `share-print.spec.js`, `hardening-a11y.spec.js`, `hardening-responsive.spec.js`; multi-browser Playwright projects (chromium gate + firefox/webkit); refreshed screenshots | done (Playwright run not re-verified by QA lead) |
| 13 | api-docs-client finish (parallel) | `docs/API.md` "Authentication and rate limiting" section; frontend `VITE_API_KEY` support (`X-API-Key` header + plain-language 401 in `frontend/src/api/client.js`) | done (browser behavior not re-verified by QA lead) |
| 13 | integration-qa-docs (lead) | full pytest verification, live smoke (default + auth/rate-limit), reconciliation of README / `docs/DEPLOYMENT.md` / `docs/AGENT_STATUS.md` / `docker/README.md` | done — this entry |

**Verified by the QA lead (2026-09-14, this machine):**

- `pytest tests backend/tests -q`: **518 passed, 0 failed** (348 root + 170 backend; 144.20 s) on a quiet machine.
  A first attempt run concurrently with the smoke-test server returned 508 passed + 10 errors, all in
  `backend/tests/test_workflow_journey_upload.py` — a load-sensitive Windows file-lock race in the pre-existing
  `ml/workflow/train_job.py` atomic `status.json` rewrite (`os.replace` → WinError 5 when a concurrent reader
  holds the file). Reproduced only under concurrent load; the single test passes alone (17.6 s) and the quiet
  full re-run is all green. Not a wave-13 seam — none of the failing files were touched by wave 13.
- Live smoke (uvicorn :8123, default env): `POST /predict` 200 (full bundle — estimated_price 158073.93,
  price_range, sale_probability 0.1771, micro_market, 5 SHAP top_price_factors, market_position, confidence),
  `POST /market/comps` 200 (5 comps, percentile 75.5), `GET /health` 200, `GET /metrics` 200.
- Live smoke (`API_KEY=smoke-secret RATE_LIMIT_RPM=5`): `/predict` without header → 401
  `{"detail":"Missing or invalid API key"}`; with `X-API-Key: smoke-secret` → 200; `/health` → 200 without key;
  7 rapid keyed POSTs → 4× 200 then 3× 429 with `Retry-After: 36/35/35` (the budget of 5 included the earlier
  keyed check).
