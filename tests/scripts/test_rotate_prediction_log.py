"""Unit tests for ``scripts/rotate_prediction_log.py``.

Covers the DEPLOYMENT.md §7 log-rotation hardening item: threshold and
``--force`` rotation, archive pruning (newest N, young-archive guard),
archive-name round-trips, and the missing-log no-op — all against tmp_path
at seconds scale (no sleeping; archive ages come from the UTC stamps
embedded in the archive names).
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

from scripts.rotate_prediction_log import (
    ARCHIVE_TIME_FORMAT,
    DEFAULT_KEEP,
    MIN_ARCHIVE_AGE_SECONDS,
    archive_timestamp,
    list_archives,
    main,
    prune_archives,
    rotate_log,
)


def _write_log(path: Path, n_lines: int = 3) -> bytes:
    """Write ``n_lines`` SPEC §10-shaped records; return the exact bytes."""
    lines = [
        json.dumps(
            {
                "timestamp": "2026-08-08T00:00:00+00:00",
                "payload": {"Id": i},
                "features": {"GrLivArea": 1500 + i},
                "prediction": {"estimated_price": 200000.0 + i},
                "model_version": "test",
            }
        )
        for i in range(n_lines)
    ]
    data = ("\n".join(lines) + "\n").encode("utf-8")
    path.write_bytes(data)
    return data


def _make_archive(
    log_path: Path, stamp: datetime, body: bytes = b"{}\n", suffix: int | None = None
) -> Path:
    """Create an archive file next to ``log_path`` with a stamped name."""
    name = f"{log_path.stem}.{stamp.strftime(ARCHIVE_TIME_FORMAT)}"
    if suffix is not None:
        name += f"-{suffix}"
    archive = log_path.with_name(f"{name}.jsonl")
    archive.write_bytes(body)
    return archive


# ---------------------------------------------------------------------------
# rotation triggers
# ---------------------------------------------------------------------------


def test_rotates_when_log_exceeds_max_bytes(tmp_path: Path) -> None:
    """Log larger than --max-bytes is archived; a fresh empty active appears."""
    log = tmp_path / "predictions.jsonl"
    data = _write_log(log, n_lines=5)
    archive = rotate_log(log, max_bytes=len(data) - 1, keep=DEFAULT_KEEP)
    assert archive is not None
    assert archive.exists() and archive.read_bytes() == data
    assert log.exists() and log.read_bytes() == b""


def test_log_within_budget_is_not_rotated(tmp_path: Path) -> None:
    """Size equal to --max-bytes does not "exceed" it: no rotation, no archive."""
    log = tmp_path / "predictions.jsonl"
    data = _write_log(log, n_lines=2)
    assert rotate_log(log, max_bytes=len(data), keep=DEFAULT_KEEP) is None
    assert log.read_bytes() == data
    assert list_archives(log) == []


def test_force_rotates_log_within_budget(tmp_path: Path) -> None:
    """--force rotates even a small log."""
    log = tmp_path / "predictions.jsonl"
    data = _write_log(log, n_lines=1)
    archive = rotate_log(log, max_bytes=10**9, keep=DEFAULT_KEEP, force=True)
    assert archive is not None and archive.read_bytes() == data
    assert log.read_bytes() == b""


def test_missing_log_is_a_noop(tmp_path: Path) -> None:
    """Missing active log: exit 0, nothing created (not even an empty file)."""
    log = tmp_path / "predictions.jsonl"
    assert rotate_log(log, max_bytes=0, keep=DEFAULT_KEEP, force=True) is None
    assert not log.exists()
    assert main(["--log", str(log), "--force"]) == 0
    assert not log.exists()


# ---------------------------------------------------------------------------
# archive naming
# ---------------------------------------------------------------------------


def test_archive_name_round_trip(tmp_path: Path) -> None:
    """The produced archive name parses back to the rotation instant (UTC)."""
    log = tmp_path / "predictions.jsonl"
    _write_log(log)
    before = datetime.now(timezone.utc).replace(microsecond=0)
    archive = rotate_log(log, max_bytes=0, keep=DEFAULT_KEEP)
    after = datetime.now(timezone.utc)
    assert archive is not None
    parsed = archive_timestamp(archive.name)
    assert parsed is not None
    assert before <= parsed <= after
    assert archive.name == f"{log.stem}.{parsed.strftime(ARCHIVE_TIME_FORMAT)}.jsonl"


def test_archive_timestamp_parsing() -> None:
    """Plain and suffixed names parse; foreign names and bad dates do not."""
    stamp = datetime(2026, 8, 8, 15, 30, 0, tzinfo=timezone.utc)
    assert archive_timestamp("predictions.20260808T153000Z.jsonl") == stamp
    assert archive_timestamp("predictions.20260808T153000Z-3.jsonl") == stamp
    assert archive_timestamp("predictions.jsonl") is None
    assert archive_timestamp("predictions.backup.jsonl") is None
    assert archive_timestamp("predictions.20261340T999999Z.jsonl") is None


def test_same_second_rotations_get_unique_archive_names(tmp_path: Path) -> None:
    """Two rotations in the same second never clobber each other's archive."""
    log = tmp_path / "predictions.jsonl"
    moment = datetime(2026, 8, 8, 12, 0, 0, tzinfo=timezone.utc)
    first_data = _write_log(log, n_lines=1)
    first = rotate_log(log, max_bytes=0, keep=DEFAULT_KEEP, force=True, now=moment)
    second_data = _write_log(log, n_lines=2)
    second = rotate_log(log, max_bytes=0, keep=DEFAULT_KEEP, force=True, now=moment)
    assert first is not None and second is not None and first != second
    assert first.name == f"{log.stem}.{moment.strftime(ARCHIVE_TIME_FORMAT)}.jsonl"
    assert second.name == f"{log.stem}.{moment.strftime(ARCHIVE_TIME_FORMAT)}-2.jsonl"
    assert first.read_bytes() == first_data
    assert second.read_bytes() == second_data


# ---------------------------------------------------------------------------
# pruning
# ---------------------------------------------------------------------------


def test_prune_keeps_newest_n_archives(tmp_path: Path) -> None:
    """Rotation prunes down to the newest --keep archives (oldest deleted)."""
    log = tmp_path / "predictions.jsonl"
    _write_log(log)
    base = datetime(2026, 1, 1, tzinfo=timezone.utc)
    old = [_make_archive(log, base + timedelta(hours=i)) for i in range(6)]
    fresh = rotate_log(log, max_bytes=0, keep=2)
    assert fresh is not None
    remaining = {archive.path.name for archive in list_archives(log)}
    assert remaining == {fresh.name, old[-1].name}
    assert all(not path.exists() for path in old[:-1])


def test_prune_never_deletes_young_non_empty_archives(tmp_path: Path) -> None:
    """Double-run guard: fresh non-empty archives survive even past keep."""
    log = tmp_path / "predictions.jsonl"
    _write_log(log)
    now = datetime.now(timezone.utc)
    young_full = _make_archive(log, now, body=b'{"x": 1}\n')
    young_empty = _make_archive(log, now, body=b"", suffix=2)
    old = _make_archive(
        log, now - timedelta(seconds=MIN_ARCHIVE_AGE_SECONDS + 5), suffix=3
    )
    deleted = prune_archives(log, keep=0)
    assert young_full.exists() and young_full not in deleted
    assert young_empty in deleted and not young_empty.exists()
    assert old in deleted and not old.exists()


def test_active_file_is_never_pruned(tmp_path: Path) -> None:
    """The active log is never deleted, even with keep=0 and old archives."""
    log = tmp_path / "predictions.jsonl"
    data = _write_log(log)
    base = datetime(2025, 1, 1, tzinfo=timezone.utc)
    for i in range(4):
        _make_archive(log, base + timedelta(hours=i))
    prune_archives(log, keep=0)
    assert log.exists() and log.read_bytes() == data
    assert list_archives(log) == []
    # Rotation at keep=0 leaves a fresh active file; the just-created archive
    # is young and non-empty, so the double-run guard keeps it too.
    archive = rotate_log(log, max_bytes=0, keep=0)
    assert archive is not None and archive.exists()
    assert log.exists() and log.read_bytes() == b""
    assert [entry.path for entry in list_archives(log)] == [archive]


def test_main_rotates_via_cli_args(tmp_path: Path) -> None:
    """CLI happy path: exit 0, content archived byte-identically."""
    log = tmp_path / "predictions.jsonl"
    data = _write_log(log, n_lines=4)
    assert main(["--log", str(log), "--max-bytes", "1", "--keep", "5"]) == 0
    archives = list_archives(log)
    assert len(archives) == 1
    assert archives[0].path.read_bytes() == data
    assert log.read_bytes() == b""
