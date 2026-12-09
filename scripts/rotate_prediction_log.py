"""Rotate ``logs/predictions.jsonl`` once it grows past a size budget.

The backend appends one JSON line per served prediction (SPEC §10), so the
active log grows unboundedly. This script renames the active log to
``predictions.<UTC-timestamp>.jsonl`` in the same directory, starts a fresh
empty active file, and prunes archives down to the newest ``--keep`` ones
(DEPLOYMENT.md §7 hardening item "Log management").

Race safety — why a plain atomic rename is enough (analysis of the only
reader, ``ml.monitoring.drift_check.read_prediction_window``):

* The drift check opens the log read-only and streams it line by line in a
  single sequential pass; it never seeks or re-reads. ``os.replace`` within
  one filesystem is an atomic rename, so a drift run either opens the log
  before the rename — its descriptor keeps pointing at the renamed inode and
  it reads the complete, uncorrupted pre-rotation content (POSIX) — or after
  it, seeing the fresh empty log and reporting ``no_data``. No torn bytes
  are possible either way, so copy-then-truncate is *not* needed; it would
  in fact be worse, since truncating a file a reader has open can cut the
  line that reader is mid-way through.
* On Windows, MSVCRT ``open()`` does not request ``FILE_SHARE_DELETE``, so
  renaming the log while the drift check or the backend holds it open fails
  with ``PermissionError`` instead of corrupting anything. This script then
  exits 2 without having rotated; it is safe to re-run on the next tick.
* The backend writer (``backend.app.monitoring.prediction_log``) opens and
  closes the file per appended line, so a write racing the rename lands
  complete in either the archive or the fresh log — never half in each.

Guards against operator races:

* Archive names carry a UTC timestamp at second precision; if two rotations
  land in the same second, the later one gets a ``-2``/``-3``/... suffix so
  a double run can never clobber an archive.
* Pruning never deletes the active file, files this script did not create
  (name does not match the archive pattern), or non-empty archives younger
  than :data:`MIN_ARCHIVE_AGE_SECONDS` (double-run guard).

Usage (from repo root; safe as a scheduled task)::

    .venv/Scripts/python.exe scripts/rotate_prediction_log.py [--log PATH]
        [--max-bytes BYTES] [--keep N] [--force]

Exit codes: 0 = rotated or nothing to do (missing/under-budget log);
2 = rotation failed (e.g. Windows file-in-use) or invalid arguments.
"""
from __future__ import annotations

import argparse
import logging
import os
import re
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:  # the script lives in scripts/, not the repo root
    sys.path.insert(0, str(REPO_ROOT))

from ml.paths import LOGS_DIR  # noqa: E402

logger = logging.getLogger(__name__)

#: Active log rotated by default (SPEC §10 binding path).
DEFAULT_LOG_PATH = LOGS_DIR / "predictions.jsonl"
#: Rotate once the active log exceeds this many bytes (50 MiB).
DEFAULT_MAX_BYTES: int = 50 * 1024 * 1024
#: Number of newest archives kept by pruning.
DEFAULT_KEEP: int = 5
#: Non-empty archives younger than this many seconds are never pruned, so a
#: second rotation started right after this one cannot delete an archive
#: another rotator has just created.
MIN_ARCHIVE_AGE_SECONDS: float = 60.0
#: strptime/strftime format of the UTC stamp embedded in archive names.
ARCHIVE_TIME_FORMAT = "%Y%m%dT%H%M%SZ"

__all__ = [
    "DEFAULT_LOG_PATH",
    "DEFAULT_MAX_BYTES",
    "DEFAULT_KEEP",
    "MIN_ARCHIVE_AGE_SECONDS",
    "ARCHIVE_TIME_FORMAT",
    "archive_timestamp",
    "list_archives",
    "prune_archives",
    "rotate_log",
    "main",
]

_STAMP_RE = re.compile(r"\.(\d{8}T\d{6}Z)(?:-\d+)?\.jsonl$")


def _archive_re(stem: str) -> re.Pattern[str]:
    """Full-name matcher for archives of the active log named ``<stem>.jsonl``."""
    return re.compile(rf"^{re.escape(stem)}\.(\d{{8}}T\d{{6}}Z)(?:-(\d+))?\.jsonl$")


def archive_timestamp(name: str) -> datetime | None:
    """Parse the UTC stamp from an archive name; ``None`` if it is not one.

    Round-trips with the names this script produces: both the plain
    ``predictions.<stamp>.jsonl`` and the collision-suffixed
    ``predictions.<stamp>-<n>.jsonl`` forms parse to the same instant.
    Names with an invalid date (not produced by this script) return ``None``.
    """
    match = _STAMP_RE.search(Path(name).name)
    if match is None:
        return None
    try:
        stamp = datetime.strptime(match.group(1), ARCHIVE_TIME_FORMAT)
    except ValueError:
        return None
    return stamp.replace(tzinfo=timezone.utc)


@dataclass(frozen=True)
class Archive:
    """One rotated log file, ordered newest-first by (timestamp, suffix)."""

    path: Path
    timestamp: datetime
    suffix: int  # 1 = the unsuffixed name for that second


def list_archives(log_path: Path) -> list[Archive]:
    """Archives of ``log_path`` in the same directory, newest first.

    Only files matching this script's archive-name pattern are returned, so
    pruning can never mistake a foreign file for an archive.
    """
    log_path = Path(log_path)
    if not log_path.parent.is_dir():
        return []
    pattern = _archive_re(log_path.stem)
    archives: list[Archive] = []
    for sibling in log_path.parent.iterdir():
        match = pattern.match(sibling.name)
        if match is None or not sibling.is_file():
            continue
        timestamp = archive_timestamp(sibling.name)
        if timestamp is None:  # pattern matched but the date is invalid
            continue
        suffix = int(match.group(2)) if match.group(2) else 1
        archives.append(Archive(sibling, timestamp, suffix))
    archives.sort(key=lambda archive: (archive.timestamp, archive.suffix), reverse=True)
    return archives


def _archive_path_for(log_path: Path, moment: datetime) -> Path:
    """Archive target for ``moment``; suffix ``-2``/``-3``/... on collision."""
    stamp = moment.strftime(ARCHIVE_TIME_FORMAT)
    candidate = log_path.with_name(f"{log_path.stem}.{stamp}.jsonl")
    suffix = 2
    while candidate.exists():
        candidate = log_path.with_name(f"{log_path.stem}.{stamp}-{suffix}.jsonl")
        suffix += 1
    return candidate


def prune_archives(
    log_path: Path,
    keep: int = DEFAULT_KEEP,
    now: datetime | None = None,
) -> list[Path]:
    """Delete archives older than the newest ``keep``; return deleted paths.

    Never touches the active log, non-archive files, or non-empty archives
    younger than :data:`MIN_ARCHIVE_AGE_SECONDS` (double-run guard). The age
    is read from the timestamp embedded in the archive name, not the file
    mtime, so copying an archive does not reset its protection clock.
    """
    now = now or datetime.now(timezone.utc)
    deleted: list[Path] = []
    for rank, archive in enumerate(list_archives(log_path)):
        if rank < keep:
            continue
        age_seconds = (now - archive.timestamp).total_seconds()
        try:
            non_empty = archive.path.stat().st_size > 0
        except OSError:  # vanished or unreadable between listing and stat
            continue
        if non_empty and age_seconds < MIN_ARCHIVE_AGE_SECONDS:
            continue
        try:
            archive.path.unlink()
        except OSError as exc:  # e.g. open elsewhere on Windows — keep it
            logger.warning("could not prune archive %s: %s", archive.path, exc)
            continue
        deleted.append(archive.path)
    return deleted


def rotate_log(
    log_path: Path,
    *,
    max_bytes: int = DEFAULT_MAX_BYTES,
    keep: int = DEFAULT_KEEP,
    force: bool = False,
    now: datetime | None = None,
) -> Path | None:
    """Rotate ``log_path`` if it exceeds ``max_bytes`` (or ``force``).

    Returns the archive path on rotation, ``None`` when there was nothing to
    do (missing log, or size within budget without ``--force``). Raises
    ``OSError`` (e.g. ``PermissionError`` on Windows while the log is open
    elsewhere) before anything was renamed — the caller may retry later.
    """
    log_path = Path(log_path)
    if not log_path.exists():
        logger.info("no prediction log at %s - nothing to rotate", log_path)
        return None
    size = log_path.stat().st_size
    if not force and size <= max_bytes:
        logger.info(
            "%s is %d bytes (<= %d) - no rotation needed", log_path, size, max_bytes
        )
        return None
    now = now or datetime.now(timezone.utc)
    archive_path = _archive_path_for(log_path, now)
    os.replace(log_path, archive_path)  # atomic within the same filesystem
    log_path.touch()  # fresh empty active file (no-op if a writer beat us to it)
    logger.info("rotated %s (%d bytes) -> %s", log_path, size, archive_path.name)
    for pruned in prune_archives(log_path, keep=keep, now=now):
        logger.info("pruned old archive %s", pruned.name)
    return archive_path


def main(argv: list[str] | None = None) -> int:
    """CLI entry point. Exit 0 on rotation or no-op, 2 on failure."""
    parser = argparse.ArgumentParser(
        description="Rotate logs/predictions.jsonl once it exceeds a size budget."
    )
    parser.add_argument(
        "--log",
        type=Path,
        default=DEFAULT_LOG_PATH,
        help=f"active prediction log to rotate (default {DEFAULT_LOG_PATH})",
    )
    parser.add_argument(
        "--max-bytes",
        type=int,
        default=DEFAULT_MAX_BYTES,
        help=f"rotate when the active log exceeds this size (default {DEFAULT_MAX_BYTES})",
    )
    parser.add_argument(
        "--keep",
        type=int,
        default=DEFAULT_KEEP,
        help=f"number of newest archives to keep when pruning (default {DEFAULT_KEEP})",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="rotate even when the active log is within the size budget",
    )
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    if args.max_bytes < 0 or args.keep < 0:
        parser.error("--max-bytes and --keep must be >= 0")
    try:
        rotate_log(args.log, max_bytes=args.max_bytes, keep=args.keep, force=args.force)
    except OSError as exc:
        # Rename refused (Windows file-in-use) or filesystem error — nothing
        # was rotated, so a later scheduled run can simply try again.
        logger.error("rotation failed: %s", exc)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
