"""Job status-writer Windows file-lock retry tests (wave-13 regression).

``train_job._write_status`` rewrites ``status.json`` via tmp sibling +
``os.replace``; on Windows a concurrent reader (the API's
``GET /workflow/jobs/{id}`` polling, antivirus, indexer) holding the
destination open fails the rename with WinError 5 (``PermissionError``) —
the flake that errored ``backend/tests/test_workflow_journey_upload.py``
under load. ``datasets.replace_with_retry`` must absorb the transient lock
with bounded backoff and still land intact JSON, and must re-raise the last
``PermissionError`` once the backoff schedule is exhausted.

Self-contained (no conftest in this directory — ownership boundary). The
lock is simulated by monkeypatching ``os.replace``; no real job runs.
"""
from __future__ import annotations

import errno
import json
import os
import time
from pathlib import Path
from typing import Any

import pytest

from ml.workflow import datasets
from ml.workflow.datasets import replace_with_retry
from ml.workflow.train_job import _write_status

_PAYLOAD: dict[str, Any] = {
    "job_id": "job_00000001",
    "dataset_id": "ames",
    "objective": "regression",
    "status": "running",
    "progress": {"done": 1, "total": 2, "current": "ridge", "elapsed_s": 3.5},
    "results": {"linear": {"status": "done"}, "ridge": {"status": "running"}},
    "error": None,
}


def _lock_error(dst: Path) -> PermissionError:
    """The WinError 5 ``os.replace`` raises while the destination is held open."""
    return PermissionError(
        errno.EACCES, "Access is denied (simulated destination lock)", os.fspath(dst)
    )


def test_write_status_survives_transient_destination_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A destination locked for two rename attempts still lands intact JSON."""
    real_replace = os.replace
    attempts = 0

    def _flaky_replace(src: Path, dst: Path) -> None:
        nonlocal attempts
        attempts += 1
        if attempts <= 2:
            raise _lock_error(Path(dst))
        real_replace(src, dst)

    monkeypatch.setattr(os, "replace", _flaky_replace)

    job_dir = tmp_path / "jobs" / "job_00000001"
    _write_status(job_dir, _PAYLOAD)

    assert attempts == 3
    written = json.loads((job_dir / "status.json").read_text(encoding="utf-8"))
    assert written == _PAYLOAD
    assert not (job_dir / "status.json.tmp").exists()


def test_write_status_gives_up_after_bounded_retries(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A persistently locked destination re-raises PermissionError after the schedule."""
    attempts = 0

    def _locked_replace(src: Path, dst: Path) -> None:
        nonlocal attempts
        attempts += 1
        raise _lock_error(Path(dst))

    sleeps: list[float] = []
    monkeypatch.setattr(os, "replace", _locked_replace)
    monkeypatch.setattr(time, "sleep", sleeps.append)

    job_dir = tmp_path / "jobs" / "job_00000001"
    with pytest.raises(PermissionError):
        _write_status(job_dir, _PAYLOAD)

    assert attempts == len(datasets._REPLACE_BACKOFF_S) + 1
    assert sleeps == list(datasets._REPLACE_BACKOFF_S)
    assert not (job_dir / "status.json").exists()


def test_replace_with_retry_unlocked_is_single_attempt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The happy path keeps zero retry overhead: one replace call, no sleeping."""
    sleeps: list[float] = []
    monkeypatch.setattr(time, "sleep", sleeps.append)

    src = tmp_path / "status.json.tmp"
    dst = tmp_path / "status.json"
    src.write_text("{}\n", encoding="utf-8")
    replace_with_retry(src, dst)

    assert json.loads(dst.read_text(encoding="utf-8")) == {}
    assert not src.exists()
    assert sleeps == []


def test_importing_queued_job_defers_trainers():
    """An idle worker must be able to start before it loads the model stack."""
    import subprocess
    import sys

    subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys; import ml.workflow.train_job; "
            "assert 'ml.workflow.train' not in sys.modules",
        ],
        check=True,
        timeout=30,
    )
