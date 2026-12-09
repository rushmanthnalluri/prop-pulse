# PropPulse — Backend Docker image slimming report

**Date:** 2026-09-14 · **Agent:** docker-slim · **Host:** Windows + Git Bash,
Docker Client 29.4.0 / **Server: unavailable** (Docker Desktop daemon down),
Compose **v5.1.1**.

Slice: FINAL-RELEASE.md future item "Backend image is 1.77 GB (xgboost/numba
deps) — slimming is a documented future item." Owned files:
`docker/backend.Dockerfile`, `docker/frontend.Dockerfile`, `docker/nginx.conf`,
`.dockerignore`, `docker-compose.yml`, `docker-compose.alt-ports.yml`, and this
report. The installed package set (`backend/requirements.txt`) was contractually
frozen — install layers could be restructured, packages could not change.

---

## 1. Daemon status — build not executed (daemon unavailable)

```
$ docker info
Server:
failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine;
check if the path is correct and if the daemon is running: open
//./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.
```

Per the assignment, this wave is therefore **static validation only**: no
`docker build`, no before/after image sizes, no in-compose smoke. The registry
was reachable, so base-image digests WERE resolvable (§4) and
`docker compose config` ran without the daemon (§5). CI's `docker-build` job
(`.github/workflows/ci.yml`) builds both images and smoke-tests backend
`/health` on every push — it is the executable verification path for this
change until a local daemon is available (checklist in §8).

## 2. What changed

| File | Change |
|---|---|
| `docker/backend.Dockerfile` | Single-stage → **two-stage** (builder installs the pinned serving subset into `/opt/venv`; runtime copies only the venv + app + artifacts). Base pinned by digest (both stages, same digest). `pip install` gained `--no-compile`. Header comments updated (stale "builds verified" note replaced). |
| `docker/frontend.Dockerfile` | Both base images (`node:24-alpine`, `nginx:alpine`) pinned by digest. No structural change. |
| `reports/DOCKER_SLIM.md` | This report (new). |
| `.dockerignore`, `docker-compose.yml`, `docker-compose.alt-ports.yml`, `docker/nginx.conf` | **Unchanged** — verified fit, no edits needed (§5, §6). |

## 3. Backend multi-stage restructure

### 3.1 Design

- **Stage 1 (`builder`)** — same pinned `python:3.12-slim` base;
  `python -m venv /opt/venv`; `pip install --no-cache-dir --no-compile -r
  backend/requirements.txt`. The requirements-copy-then-install ordering is
  preserved, so the dependency layer still caches unless the pins change.
- **Stage 2 (runtime)** — same pinned base; `COPY --from=builder /opt/venv
  /opt/venv` is the **only** artifact taken from the builder; `PATH` prepends
  `/opt/venv/bin` so `python` (CMD, compose healthcheck, `docker compose exec
  ... drift_check`) resolves into the venv. No pip layer metadata beyond the
  venv, no build toolchain, no `.pyc` files in the final image.
- Both stages pin the **same digest**: a venv's `bin/python` is a symlink into
  `/usr/local/bin/python3.12`, which must be byte-identical across stages;
  pinning also stops the floating tag from drifting between builder and
  runtime pulls (§4).

### 3.2 Runtime contract — preserved element by element

| Required element | Status in the new file |
|---|---|
| Non-root `appuser` | Unchanged: `groupadd --system app && useradd --system --gid app --no-create-home appuser`, `USER appuser` before CMD. `/opt/venv` stays root-owned (read/execute for appuser — stricter than before, never write). |
| Healthcheck | Lives in `docker-compose.yml` (unchanged): `python -c "urllib.request.urlopen('http://localhost:8000/health', ...)"`. Works under the venv interpreter (stdlib `urllib`). |
| Env handling | Runtime stage carries the same four hygiene vars (`PYTHONUNBUFFERED`, `PYTHONDONTWRITEBYTECODE`, `PIP_NO_CACHE_DIR`, `PIP_DISABLE_PIP_VERSION_CHECK`) plus the unchanged app block (`MODEL_DIR`, `DATA_DIR`, `MLFLOW_TRACKING_URI`, `LOG_LEVEL`, `PREDICTION_LOG_PATH`, `DRIFT_PSI_THRESHOLD`). Only addition: `PATH`. |
| Runtime-writable dirs | `mkdir -p /app/logs /app/reports/drift && chown -R appuser:app /app` — verbatim. |
| Exposed port | `EXPOSE 8000` — verbatim. |
| CMD | The `sh -c "exec python -m uvicorn ..."` line — byte-identical, including `--log-level`/`tr` handling and `--timeout-graceful-shutdown 10`. |
| Copied content set | `ml/`, `backend/`, `models/`, `data/external/neighborhood_geo.csv`, `data/processed/train.csv` — identical to the single-stage file. |
| Package set | Identical: same `backend/requirements.txt`, same pip resolver; `--no-compile` skips bytecode files only, not packages. |

### 3.3 Why no larger cut was possible inside this scope

Static measurement (host `.venv`, Python 3.14/Windows — a proxy; Linux wheels
differ) of the serving-subset packages:

```
llvmlite 122 MB · scipy 115 · pandas 67 · xgboost 59 · sklearn 43 ·
numpy 32 · numba 28 · (rest ~16) — subset ≈ 483 MB; .pyc share ≈ 109 MB
```

The Linux image (1.92 GB at the 2026-08-24 smoke) is heavier than this proxy
mainly because of a **Linux-only transitive GPU dependency**, confirmed from
the installed package metadata:

```
$ grep "^Requires-Dist" .venv/Lib/site-packages/xgboost-3.4.0.dist-info/METADATA
Requires-Dist: nvidia-nccl-cu13; platform_system == "Linux"

$ grep "^Requires-Dist" .venv/Lib/site-packages/shap-0.52.0.dist-info/METADATA
Requires-Dist: numba; sys_platform != "darwin" or platform_machine != "x86_64"
Requires-Dist: llvmlite; sys_platform != "darwin" or platform_machine != "x86_64"
```

`xgboost` drags `nvidia-nccl-cu13` into the Linux image although serving is
CPU-only; `shap` unconditionally drags `numba` + `llvmlite`. Removing either
means editing `backend/requirements.txt` (or adding constraints) — **outside
this slice**. Also deliberately NOT done: stripping `*/tests` subpackages from
site-packages (changes the installed file set, unverifiable without a daemon)
and switching to Alpine (no xgboost musllinux wheel → source build; musl wheel
coverage for numba/llvmlite unverified — regression risk without a daemon).

### 3.4 Expected size delta (estimate — no build executed)

- `--no-compile`: removes precompiled bytecode only. Host proxy: `.pyc` ≈ 22%
  of the pure-Python package bulk. The Linux-only GPU/`.so` bulk
  (nvidia-nccl, libxgboost, llvmlite) contains no `.pyc`, so the saving
  applies to roughly the Python half of site-packages → **≈ 100–150 MB**.
- Multi-stage/venv: structural parity on `python:3.12-slim` (the old file had
  no toolchain and already used `--no-cache-dir`), so ≈ 0 from the stage split
  itself; its value is the guarantee that nothing builder-side can leak into
  the runtime image going forward.
- **Expected: ~1.92 GB → ~1.75–1.8 GB (−5–8%).** The step-change slimming
  (dropping `nvidia-nccl-cu13`, the numba/llvmlite chain, or CPU-only xgboost)
  remains a requirements-file task — see §9 follow-ups.

## 4. Base-image digest pinning (item 2 — resolvable, applied)

`docker buildx imagetools inspect` needs only registry access (no daemon).
All three base images resolved 2026-09-14; the index digests below are exactly
what the tags pointed to at pin time, so the pins change nothing about today's
build content — they freeze it:

```
$ docker buildx imagetools inspect python:3.12-slim
Name:      docker.io/library/python:3.12-slim
MediaType: application/vnd.oci.image.index.v1+json
Digest:    sha256:78387bc3881b8273120a12ebe6c1ab22b018ccc2c9adf565ae1ac9b536e184ea
           (linux/amd64 child: 3.12.14-slim-trixie, created 2026-09-01)

$ docker buildx imagetools inspect node:24-alpine
Digest:    sha256:50c8e8ca1d27439048670df5883f32d57cf81cff6233222c893fd0d9884cbd81

$ docker buildx imagetools inspect nginx:alpine
Digest:    sha256:72ba65eb42c10344912a84ff42408db7d34f2feb642204570ab8fc5ffd29f1d3
```

Index (manifest-list) digests were pinned, not per-platform children, so
multi-arch pulls keep working. Re-resolve with the same three commands when a
refresh is wanted (the commands are also recorded in both Dockerfile headers).

## 5. Compose & config validation (CLI usable without daemon)

```
$ docker compose config -q && echo BASE_CONFIG_OK
BASE_CONFIG_OK
$ docker compose -f docker-compose.yml -f docker-compose.alt-ports.yml config -q && echo MERGED_CONFIG_OK
MERGED_CONFIG_OK
$ docker compose config --services
backend
frontend
```

(mlflow is profile-gated, so it correctly does not appear without
`--profile mlflow`.) Both compose files are **unchanged** — the runtime
contract they encode (ports, healthchecks, `env_file`, bind mounts,
`stop_grace_period`, read-only frontend + tmpfs) is untouched by the image
restructure. CI runs the same two `config -q` gates plus real builds.

## 6. `.dockerignore` verification (item 3)

File unchanged; verified line-by-line against the wave-9 requirements:

| Must stay excluded | Pattern | Status |
|---|---|---|
| secrets / env files | `.env`, `**/.env` (lines 26–27) | ✓ |
| host venv | `.venv` (line 12) | ✓ |
| MLflow store | `mlruns` (line 38) | ✓ |
| Node | `node_modules`, `**/node_modules`, `frontend/dist` (19–21) | ✓ |
| tests | `tests`, `backend/tests` (44–45) | ✓ |
| e2e | `e2e` (46) | ✓ |
| bulk data | `data/raw`, `data/interim`, `data/processed` (30–32) | ✓ |
| **wave-9 defect: SHAP background** | `!data/processed/train.csv` (35) re-includes the one file inside excluded `data/processed` | ✓ present on disk (334,104 bytes); wave-9 smoke proved this pattern works — `/predict` returned 5 populated SHAP factors (reports/DOCKER_SMOKE.md §4.2) |

The multi-stage build needs nothing the file excludes: the builder stage copies
only `backend/requirements.txt`; runtime copies `ml/`, `backend/`, `models/`
and the two CSVs — all in-context. No regression, no edit required.

## 7. Static review notes

- Dockerfile syntax and instruction ordering reviewed manually (no hadolint on
  this machine). `# syntax=docker/dockerfile:1` retained; `AS builder` /
  `COPY --from=builder` are BuildKit-stable forms; CI builds with the same
  client major version.
- `--no-compile` is a long-standing pip install flag; combined with the
  already-set `PYTHONDONTWRITEBYTECODE=1` the runtime never misses the
  bytecode (imports compile in memory; nothing is written).
- Venv-copy pattern is the standard one: same base image in both stages keeps
  `/opt/venv/bin/python -> /usr/local/bin/python3.12` valid; `pyvenv.cfg`
  `home = /usr/local/bin` resolves in the runtime stage.
- The old header's "builds verified 2026-08-07" note was replaced — it no
  longer describes this file. docker/README.md still attributes verification
  to the 2026-08-07/24 smokes; that remains historically true for the
  pre-slim files (README is outside this slice; flagged in §9).

## 8. Validation checklist — run when a Docker daemon is available

```bash
# 1. Build (repo root)
docker build -f docker/backend.Dockerfile  -t proppulse-backend:slim-check  .
docker build -f docker/frontend.Dockerfile -t proppulse-frontend:slim-check .

# 2. Record before/after sizes (before: 1.92 GB per reports/DOCKER_SMOKE.md §3)
docker images | grep -E "proppulse-(backend|frontend)"

# 3. Package-set identity (must equal backend/requirements.txt closure)
docker run --rm proppulse-backend:slim-check pip list --format=freeze
# diff against the same command on the previous image; expect identical

# 4. No bytecode / no toolchain in the final image
docker run --rm proppulse-backend:slim-check \
  sh -c 'find /opt/venv -name "*.pyc" | wc -l; which gcc cc make || true'
# expect 0 .pyc and no compiler

# 5. Full stack smoke (alt ports if 8000/8080 are occupied)
docker tag proppulse-backend:slim-check  proppulse-backend:latest
docker tag proppulse-frontend:slim-check proppulse-frontend:latest
docker compose -f docker-compose.yml -f docker-compose.alt-ports.yml up -d
docker compose -f docker-compose.yml -f docker-compose.alt-ports.yml ps   # both (healthy)
curl -s http://localhost:18000/health
curl -s -X POST http://localhost:18000/predict \
  -H 'Content-Type: application/json' \
  --data-binary @artifacts/api-contract/payload_valid.json
# expect 200, estimated_price + 5 non-empty top_price_factors (wave-9 regression gate)
docker compose -f docker-compose.yml -f docker-compose.alt-ports.yml exec -T backend id
# expect uid=999(appuser)
docker compose -f docker-compose.yml -f docker-compose.alt-ports.yml down
```

## 9. Follow-ups (outside this slice)

- **requirements-side slimming (the real win):** exclude/pin out
  `nvidia-nccl-cu13` (CPU-only serving) and reconsider the `numba`/`llvmlite`
  chain pulled by `shap` — requires `backend/requirements.txt` changes and a
  serving smoke to prove SHAP/xgboost paths unaffected.
- `docker/README.md` still describes the pre-slim single-stage verification;
  update after the §8 checklist has run green on a real daemon.
- After a verified build, update the 1.77/1.92 GB figures in
  FINAL-RELEASE.md / reports/DOCKER_SMOKE.md with the measured post-slim size.

## Deviations

- **Build not executed (daemon unavailable)** — item 4 reduced to static diff
  review, grounded size-delta estimate (§3.4), and the §8 checklist, per the
  assignment's fallback. `docker compose config` (base + merged) DID validate
  with exit 0; CI `docker-build` remains the executable gate.
- Frontend base images were also digest-pinned: item 2 said "pin base images
  by digest if resolvable" without a backend-only qualifier, all three digests
  resolved, and `docker/frontend.Dockerfile` is inside the assigned scope. No
  other frontend change was made.
- No size measurement could be recorded (no daemon); the 1.92 GB "before"
  figure is quoted from reports/DOCKER_SMOKE.md §3 (2026-08-24).
