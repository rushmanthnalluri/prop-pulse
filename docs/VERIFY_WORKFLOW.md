# Checking a training run

```mermaid
flowchart TD
  A[Validated sales] --> B[Split by year]
  B --> C[Fit cleaner on training years]
  C --> D[Apply to each partition]
  D --> E[Sale speed provider]
  E --> F[Simulated by default]
  E --> G[Observed CSV when configured]
```

Follow [run_pipeline](../ml/data/pipeline.py) and [time_split](../ml/data/split.py). Training ends in 2008, validation uses 2009 and the test set uses 2010. The [simulator](../ml/data/sale_speed.py) learns its parameters from the training partition. Its labels describe the simulation. They cannot establish how quickly a real listing will sell.

## Reproduce the regression checks

Use the repository requirements and scikit-learn 1.9.0 to match the serialized estimators. Install dependencies in the active interpreter so a training subprocess can import filelock even when its module search path changes.

```sh
python -m pytest -q tests/ml/workflow/test_train.py tests/ml/workflow/test_predict.py
python -m pytest -q backend/tests/test_api.py backend/tests/test_audit_fixes.py
```

The [training child](../ml/workflow/train_job.py) must acquire the admission lock before fitting. A failure before that point can leave even a prediction fixture without a model. The [API factory](../backend/app/main.py) wraps requests in CORS, security headers, a body size check and metrics before the authentication and rate limit layers. An oversized request should receive HTTP 413 even without a declared content length.

The full Python run on Linux with Python 3.12 passed 540 tests with three warnings after these repairs. This run did not exercise the browser, Docker or a hosted deployment.
