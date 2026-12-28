import asyncio
import json
import os
import sqlite3
import time
from datetime import datetime, timezone
from uuid import UUID

from gateway.stats.db import StatsDb
from gateway.stats.codex_sync import CodexSync, RolloutReader


def path_for(root, n):
    folder = root / "sessions" / "2026" / "12" / "28"
    folder.mkdir(exist_ok=True, parents=True)
    return folder / f"rollout-2026-12-28T00-00-00-{UUID(int=n)}.jsonl"


def line(kind, timestamp=1000, **payload):
    iso = datetime.fromtimestamp(timestamp, timezone.utc).isoformat()
    return (json.dumps(dict(timestamp=iso, type=kind, payload=payload)) + "\n").encode()


def header(n):
    return (line("session_meta", id=str(UUID(int=n)), session_id=str(UUID(int=1)), model_provider="openai")
            + line("turn_context", turn_id="a", model="gpt-5.4", effort="high"))


def usage(n, name, ts=1000):
    return line("token_usage_record", ts, turn_id="a", thread_id=str(UUID(int=n)),
                response_id=name, usage=dict(input_tokens=50, cached_input_tokens=20,
                                             output_tokens=10, total_tokens=60))


PLAN = line("event_msg", type="token_count", rate_limits={"plan_type": "pro"})


def ids(db):
    return {r[0] for r in db._conn.execute("SELECT external_id FROM requests")}


def test_latest_ten(tmp_path):
    db = StatsDb(":memory:")
    for n in range(12):
        f = path_for(tmp_path, n)
        f.write_bytes(header(n) + usage(n, str(n)) + PLAN)
        os.utime(f, (1000+n, 1000+n))
    archive = tmp_path / "archived_sessions"
    archive.mkdir()
    f = path_for(tmp_path, 11)
    copy = archive / f.name
    copy.write_bytes(f.read_bytes())
    reader = RolloutReader(db, tmp_path, since=2000)
    reader.reconcile()
    expected = {str(n) for n in range(2,12)}
    assert ids(db) == expected
    old = path_for(tmp_path, 1)
    with old.open("ab") as out:
        out.write(usage(1, "new", 2000.001))
    reader.reconcile()
    assert ids(db) == expected | {"new"}
    old.rename(archive / old.name)
    reader.reconcile()
    assert ids(db) == expected | {"new"}


def test_live_append(tmp_path):
    db = StatsDb(":memory:")
    f = path_for(tmp_path, 3)
    f.write_bytes(header(3) + usage(3, "a"))
    reader = RolloutReader(db, tmp_path, since=2000)
    reader.reconcile()
    assert ids(db) == set()
    with f.open("ab") as out:
        out.write(PLAN + b'bad JSON\n' + usage(3, "b", 2001)[:-1])
    reader.changed({f})
    assert ids(db) == {"a"}
    with f.open("ab") as out:
        out.write(b'\n' + usage(3, "c", 2002))
    reader.changed({f})
    assert ids(db) == {"a","b","c"}
    f.write_bytes(header(3) + PLAN + usage(3, "d", 2003))
    reader.changed({f})
    assert ids(db) == {"a","b","c","d"}
    symlink = path_for(tmp_path, 4)
    target = tmp_path / "outside"
    target.write_bytes(header(4) + PLAN + usage(4, "e", 2005))
    symlink.symlink_to(target)
    reader.reconcile()
    assert "e" not in ids(db)


def test_retry(tmp_path, monkeypatch):
    db = StatsDb(":memory:")
    f = path_for(tmp_path, 3)
    f.write_bytes(header(3) + PLAN + usage(3, "a"))
    reader = RolloutReader(db, tmp_path, since=2000)
    def fail(rows):
        raise sqlite3.OperationalError("busy")
    with monkeypatch.context() as m:
        m.setattr(db, "insert_codex", fail)
        reader.reconcile()
        assert reader.failed and not ids(db)
    reader.reconcile()
    assert ids(db) == {"a"} and not reader.failed


def test_move_and_compress(tmp_path):
    import zstandard
    db = StatsDb(":memory:")
    archived = tmp_path / "archived_sessions"
    archived.mkdir()
    f = path_for(tmp_path, 9)
    z = archived / (f.name + ".zst")
    data = header(9) + usage(9, "a") + PLAN
    z.write_bytes(zstandard.ZstdCompressor().compress(data))
    broken = path_for(tmp_path, 10).with_suffix(".jsonl.zst")
    broken.write_bytes(b"invalid")
    reader = RolloutReader(db, tmp_path, since=2000)
    reader.reconcile()
    assert ids(db) == {"a"} and reader.failed
    z.unlink()
    broken.unlink()
    f.write_bytes(data + usage(9, "b", 2001))
    reader.reconcile()
    assert ids(db) == {"a","b"} and not reader.failed
    assert db.list_requests(0, 3000, None, None, 10, 0)[1] == 2


async def wait_for(condition):
    async with asyncio.timeout(6):
        while not condition():
            await asyncio.sleep(.03)


def test_missing_directory(tmp_path):
    async def run():
        db = StatsDb(":memory:")
        sync = CodexSync(db, tmp_path)
        sync.start()
        try:
            await wait_for(lambda: sync.state == "waiting")
            f = path_for(tmp_path, 5)
            f.write_bytes(header(5) + usage(5, "past") + PLAN)
            await wait_for(lambda: sync.state == "watching" and db.codex_models())
            with f.open("ab") as out:
                out.write(usage(5, "live", time.time()))
            await wait_for(lambda: db.list_requests(0, 2**32, None, None, 10, 0)[1] == 2)
        finally:
            await sync.stop()
        assert sync.state == "off" and ids(db) == {"past","live"}
        db.close()
    asyncio.run(run())


def test_unreadable_subdirectory_does_not_block_others(tmp_path, monkeypatch):
    db = StatsDb(":memory:")
    f = path_for(tmp_path, 1)
    f.write_bytes(header(1) + PLAN + usage(1, "a"))
    hidden = tmp_path / "sessions" / "hidden"
    hidden.mkdir()
    scan = os.scandir
    def partial(path):
        if path == str(hidden):
            raise PermissionError("denied")
        return scan(path)
    reader = RolloutReader(db, tmp_path, since=2000)
    with monkeypatch.context() as patch:
        patch.setattr(os, "scandir", partial)
        reader.reconcile()
        assert ids(db) == {"a"}
        assert reader.scan_failed
    reader.reconcile()
    assert not reader.scan_failed


def test_rewrite_with_same_tail_rechecks_subscription(tmp_path):
    db = StatsDb(":memory:")
    f = path_for(tmp_path, 1)
    padding = line("response_item", content="x" * 20000)
    initial = header(1) + PLAN + usage(1, "a") + padding
    f.write_bytes(initial)
    reader = RolloutReader(db, tmp_path, since=2000)
    reader.reconcile()
    f.write_bytes(initial.replace(b'"a", "usage"', b'"b", "usage"') + usage(1, "c"))
    reader.changed({f})
    assert ids(db) == {"a", "b", "c"}
    f.write_bytes(f.read_bytes().replace(b'"pro"', b'"foo"') + usage(1, "d"))
    reader.changed({f})
    assert ids(db) == {"a", "b", "c"}


def test_cancelled_stop_joins_database_thread(tmp_path, monkeypatch):
    import threading
    import pytest

    async def run():
        db = StatsDb(":memory:")
        f = path_for(tmp_path, 1)
        f.write_bytes(header(1) + PLAN + usage(1, "a"))
        writing, release = threading.Event(), threading.Event()
        insert = db.insert_codex
        def slow(rows):
            writing.set()
            if release.wait(4):
                insert(rows)
        monkeypatch.setattr(db, "insert_codex", slow)
        sync = CodexSync(db, tmp_path)
        sync.start()
        await wait_for(writing.is_set)
        stop = asyncio.create_task(sync.stop())
        await asyncio.sleep(0)
        stop.cancel()
        await asyncio.sleep(.05)
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await stop
        assert sync.state == "off" and ids(db) == {"a"}
        sync.start()
        await wait_for(lambda: sync.state == "watching")
        await sync.stop()
        db.close()
    asyncio.run(run())


def test_invalid_utf8_escape_does_not_poison_batch(tmp_path):
    db = StatsDb(":memory:")
    f = path_for(tmp_path, 1)
    f.write_bytes(header(1) + PLAN + usage(1, "a") + usage(1, "\ud800") + usage(1, "b"))
    reader = RolloutReader(db, tmp_path, since=2000)
    reader.reconcile()
    assert ids(db) == {"a", "b"} and not reader.failed
