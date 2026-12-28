"""Watch Codex rollouts and import recent history once per enable cycle."""
from __future__ import annotations

import asyncio
import io
import json
import logging
import os
import re
import sqlite3
import stat
import threading
import time
from contextlib import ExitStack, aclosing
from dataclasses import dataclass, field
from pathlib import Path

import watchfiles
import zstandard

from gateway.stats.codex import CodexParser
from gateway.stats.db import StatsDb

logger = logging.getLogger("llm-gateway.codex")
# Reverting a thread can add a second (rollout) UUID to the filename.
_UUID = r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"
_NAME = re.compile(rf"(rollout-.+?-({_UUID})(?:_{_UUID})?)\.jsonl(?:\.zst)?")
_RECHECK = 600
_POLL_PLAIN = 5


@dataclass(frozen=True)
class Stamp:
    inode: tuple[int, int]
    size: int
    mtime: int


@dataclass
class Cursor:
    parser: CodexParser
    offset: int = 0
    # File identity and size alone cannot distinguish a truncate-and-rewrite
    # from an append. Keep only offsets and process-local fingerprints.
    checks: dict[str, tuple[int, int, int]] = field(default_factory=dict)

    def remember(self, event: object, line: bytes) -> None:
        kind = event.get("type") if isinstance(event, dict) else None
        if kind == "event_msg":
            data = event.get("payload")
            if isinstance(data, dict) and data.get("type") == "token_count" and data.get("rate_limits"):
                kind = "plan"
            elif isinstance(data, dict) and data.get("type") == "task_started":
                kind = "task_started"
        if kind in ("session_meta", "task_started", "turn_context", "plan", "token_usage_record"):
            self.checks[kind] = (self.offset - len(line), len(line), hash(line))
        tail = line[-1024:]
        self.checks["tail"] = (self.offset - len(tail), len(tail), hash(tail))

    def resume(self, source) -> bool:
        for offset, size, fingerprint in self.checks.values():
            source.seek(offset)
            if hash(source.read(size)) != fingerprint:
                return False
        source.seek(self.offset)
        return True


class RolloutReader:
    """Single consumer. No open file handles between batches."""

    def __init__(self, db: StatsDb, home: Path, since: float,
                 stop: threading.Event | None = None):
        self.db = db
        self.roots = (home / "sessions", home / "archived_sessions")
        self.since = since
        self.stop = stop or threading.Event()
        self.known: dict[Path, Stamp] = {}
        self.plain_files: set[Path] = set()
        self.cursors: dict[Path, Cursor] = {}
        self.failed: set[Path] = set()
        self.scan_failed = False
        self.history: set[str] | None = None

    def directories(self) -> tuple[Path, ...]:
        return tuple(p for p in self.roots if not p.is_symlink() and p.is_dir())

    def _stamp(self, path: Path) -> Stamp | None:
        if not _NAME.fullmatch(path.name):
            return None
        for parent in path.parents:
            if parent.is_symlink():
                return None
            if parent in self.roots:
                break
        else:
            return None
        info = path.lstat()
        if stat.S_ISREG(info.st_mode):
            return Stamp((info.st_dev, info.st_ino), info.st_size, info.st_mtime_ns)
        return None

    def reconcile(self) -> None:
        paths = set(self.known) | self.failed
        self.scan_failed = False

        def onerror(error: OSError) -> None:
            if not isinstance(error, FileNotFoundError):
                self.scan_failed = True

        for root in self.directories():
            for directory, _, files in os.walk(root, onerror=onerror):
                if self.stop.is_set():
                    return
                paths.update(Path(directory) / name for name in files if _NAME.fullmatch(name))
        self.changed(paths)

    def changed(self, paths: set[Path]) -> None:
        stamps = {}
        for path in paths:
            try:
                stamp = self._stamp(path)
            except FileNotFoundError:
                stamp = None
            except OSError:
                self.failed.add(path)
                continue
            if stamp is None:
                self.known.pop(path, None)
                self.cursors.pop(path, None)
                self.plain_files.discard(path)
                self.failed.discard(path)
            elif stamp != self.known.get(path) or path in self.failed:
                stamps[path] = stamp
                if path.suffix == ".jsonl":
                    self.plain_files.add(path)

        if self.history is None:
            # Freeze this set even if the first import fails. Later moves and
            # resumption of an older thread must not expand the backfill.
            self.history = set()
            threads = set()
            for path in sorted(stamps, key=lambda p: (-stamps[p].mtime, p.suffix == ".zst", p)):
                name, thread = _NAME.fullmatch(path.name).groups()
                if thread not in threads and len(threads) < 10:
                    self.history.add(name)
                    threads.add(thread)
                elif stamps[path].mtime / 1e9 < self.since:
                    self.known[path] = stamps[path]

        for path, stamp in stamps.items():
            if self.stop.is_set():
                return
            if self.known.get(path) == stamp and path not in self.failed:
                continue
            try:
                self._read(path, stamp)
            except (OSError, sqlite3.Error, zstandard.ZstdError, UnicodeError, OverflowError) as exc:
                # Replay from a clean parser on retry. Earlier committed batches
                # are covered by the unique index, including late plan signals.
                self.cursors.pop(path, None)
                if path not in self.failed:
                    logger.warning("Codex import deferred (%s)", type(exc).__name__)
                self.failed.add(path)
            else:
                self.known[path] = stamp
                self.failed.discard(path)

    def _read(self, path: Path, stamp: Stamp) -> None:
        name, thread = _NAME.fullmatch(path.name).groups()
        previous = self.known.get(path)
        cursor = self.cursors.pop(path, None)
        compressed = path.suffix == ".zst"
        with ExitStack() as stack:
            source = stack.enter_context(open(
                path, "rb", opener=lambda p, flags: os.open(p, flags | getattr(os, "O_NOFOLLOW", 0))))
            if compressed:
                source = stack.enter_context(zstandard.ZstdDecompressor().stream_reader(source))
                # Zstd readers implement readinto but not line iteration.
                source = stack.enter_context(io.BufferedReader(source))
            if not (cursor and previous and stamp.inode == previous.inode
                    and stamp.size > previous.size and cursor.resume(source)):
                if not compressed:
                    source.seek(0)
                cursor = Cursor(CodexParser(thread, 0 if name in self.history else self.since))

            rows = []
            timings = cursor.parser.timings

            def flush() -> None:
                if rows:
                    self.db.insert_codex(rows)
                    rows.clear()
                if timings:
                    self.db.update_codex_timings(timings)
                    timings.clear()

            before = cursor.parser.skipped.copy()
            for line in source:
                if self.stop.is_set():
                    return
                if not line.endswith(b"\n"):
                    break  # retry the partial line at the next append
                cursor.offset += len(line)
                try:
                    event = json.loads(line)
                except (ValueError, UnicodeError, RecursionError):
                    cursor.parser.skipped["bad_json"] += 1
                    continue
                cursor.remember(event, line)
                rows.extend(cursor.parser.feed(event))
                if len(rows) >= 100 or len(timings) >= 100:
                    flush()
            if not self.stop.is_set():
                flush()
            skipped = cursor.parser.skipped - before
            if skipped:
                logger.info("Codex skipped records %s", dict(skipped))
            if not compressed:
                self.cursors[path] = cursor


class CodexSync:
    """One event loop task owns one reader. Shutdown joins any in-flight DB write."""

    def __init__(self, db: StatsDb, home: Path | None = None):
        self.db = db
        self.home = (home or Path(os.environ.get("CODEX_HOME") or "~/.codex")).expanduser().resolve()
        self.state = "off"
        self._stop = threading.Event()
        self._task: asyncio.Task | None = None

    def start(self) -> None:
        if self._task is None:
            self._stop.clear()
            self.state = "syncing"
            self._task = asyncio.create_task(self._run(), name="codex-subscription")

    async def stop(self) -> None:
        self._stop.set()
        task = self._task
        if task is None:
            return
        try:
            # Cancelling an HTTP request must not detach a running to_thread
            # call from the lifecycle that owns its SQLite connection.
            await asyncio.shield(task)
        except asyncio.CancelledError:
            await asyncio.shield(task)
            raise
        finally:
            if task.done() and task is self._task:
                self._task = None
                self.state = "off"

    async def _run(self) -> None:
        reader = RolloutReader(self.db, self.home, time.time(), self._stop)
        while not self._stop.is_set():
            try:
                roots = await asyncio.to_thread(reader.directories)
                if roots:
                    await self._listen(reader, roots)
                    continue
                self.state = "waiting"
            except Exception as exc:
                self.state = "error"
                logger.warning("Retrying Codex subscription sync (%s)", type(exc).__name__)
            await asyncio.to_thread(self._stop.wait, 2)

    async def _listen(self, reader: RolloutReader, roots: tuple[Path, ...]) -> None:
        # First yield (including an idle timeout) means watches are installed.
        # The native watcher keeps collecting changes during the initial scan.
        events = watchfiles.awatch(*roots, recursive=True, stop_event=self._stop,
                                    debounce=500, step=100, rust_timeout=500,
                                    yield_on_timeout=True, watch_filter=None, ignore_permission_denied=True)
        check_at = poll_at = retry_at = roots_at = 0.0
        delay = 2
        self.state = "syncing"
        async with aclosing(events):
            async for changes in events:
                if self._stop.is_set():
                    return
                now = time.monotonic()
                if now >= roots_at:
                    if await asyncio.to_thread(reader.directories) != roots:
                        return
                    roots_at = now + 2
                paths = {Path(p) for _, p in changes}
                if now >= check_at or any(not _NAME.fullmatch(p.name) for p in paths):
                    await asyncio.to_thread(reader.reconcile)
                    check_at = now + _RECHECK
                    poll_at = now + _POLL_PLAIN
                else:
                    # FSEvents can delay append notifications until the writer closes.
                    # Check known paths only, including older threads resumed in place.
                    if now >= poll_at:
                        paths.update(reader.plain_files - reader.failed)
                        poll_at = now + _POLL_PLAIN
                    if paths:
                        await asyncio.to_thread(reader.changed, paths)
                if (reader.scan_failed or reader.failed) and now >= retry_at:
                    if reader.scan_failed:
                        await asyncio.to_thread(reader.reconcile)
                    else:
                        await asyncio.to_thread(reader.changed, reader.failed.copy())
                    retry_at = now + delay
                    delay = min(delay * 2, 60)
                if not reader.failed and not reader.scan_failed:
                    delay = 2
                self.state = "error" if reader.failed or reader.scan_failed else "watching"
