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


def first_output(n, at, kind="Reasoning", turn="a"):
    return line("event_msg", at + .1, type="item_completed", thread_id=str(UUID(int=n)),
                turn_id=turn, item={"type": kind}, started_at_ms=round(at * 1000),
                completed_at_ms=round(at * 1000) + 100)


def started(n, ts=1000):
    return header(n) + line("event_msg", ts, type="task_started", turn_id="a")


def tool(kind, ident, ts):
    return line("response_item", ts, type=kind, call_id=ident)


def test_live_timing_uses_first_output_and_only_matching_tool_results(tmp_path):
    db = StatsDb(":memory:")
    log = path_for(tmp_path, 1)
    log.write_bytes(started(1) + first_output(1, 1000.5)
                    + first_output(1, 1001, "AgentMessage")
                    + tool("function_call", "tool1", 1001.9)
                    + tool("custom_tool_call", "tool2", 1001.95)
                    + usage(1, "a", 1002) + PLAN + usage(1, "a", 1002.5))
    reader = RolloutReader(db, tmp_path, since=2000)
    reader.reconcile()
    row, = db.list_requests(0, 3000, None, None, 20, 0)[0]
    assert (row["duration_ms"], row["ttft_ms"], row["tps"]) == (2000, 500, 6.7)
    with log.open("ab") as out:
        out.write(tool("custom_tool_call_output", "tool2", 1004)
                  + tool("function_call_output", "tool1", 1007)
                  + tool("custom_tool_call_output", "unrelated", 1008)
                  + first_output(1, 1008.5, "AgentMessage")
                  + first_output(1, 1007.2, "CommandExecution")
                  + usage(1, "b", 1011))
    reader.changed({log})
    items, count = db.list_requests(0, 3000, None, None, 20, 0)
    assert count == 2 and items[0]["status"] == 200
    assert (items[0]["duration_ms"], items[0]["ttft_ms"], items[0]["tps"]) == (4000, 1500, 4)
    totals = db.token_totals(0, 3000, None)
    with log.open("ab") as out:
        out.write(line("event_msg", type="task_complete", turn_id="a", duration_ms=11000,
                       time_to_first_token_ms=500))
    reader.changed({log})
    RolloutReader(db, tmp_path, since=2000).reconcile()
    assert db.list_requests(0, 3000, None, None, 20, 0)[0] == items
    assert db.token_totals(0, 3000, None) == totals
    sample, = db.model_tps(0, 3000, samples=2)
    assert sample["avg_ttft_ms"] == 1000 and sample["base_url"] == "subscription://codex"


def test_fallback_across_batches_excluded_after_restart(tmp_path):
    dbfile = tmp_path / "usage.db"
    db = StatsDb(dbfile)
    log = path_for(tmp_path, 1)
    log.write_bytes(started(1) + PLAN + first_output(1, 1001)
                    + b"".join(usage(1, str(i), 1004 + i*4) for i in range(101))
                    + first_output(1, 1406) + usage(1, "last", 1408)
                    + line("event_msg", type="turn_complete", turn_id="a", duration_ms=408000,
                           time_to_first_token_ms=6000)
                    + line("event_msg", 1410, type="task_started", turn_id="b")
                    + line("turn_context", turn_id="b", model="gpt-5.5") + PLAN
                    + usage(1, "next", 1415).replace(b'"turn_id": "a"', b'"turn_id": "b"')
                    + line("event_msg", type="turn_aborted", turn_id="b", duration_ms=5000))
    RolloutReader(db, tmp_path, since=2000).reconcile()
    db.close()
    db = StatsDb(dbfile)
    items, count = db.list_requests(0, 3000, None, None, 200, 0)
    assert count == 103
    aborted, last, *middle, first = items
    assert (aborted["duration_ms"], aborted["ttft_ms"], aborted["tps"]) == (5000, None, 2)
    assert (first["ttft_ms"], last["ttft_ms"]) == (1000, 2000)
    assert all(i["duration_ms"] == 4000 and i["ttft_ms"] == 1500 and i["tps"] == 4
               for i in middle)
    assert not db.model_tps(0, 3000, samples=3)
    sample, = db.model_tps(0, 3000, samples=2)
    assert sample["avg_ttft_ms"] == 1500
    db.close()


def test_missing_first_uses_turn_fallback_without_inventing_boundaries(tmp_path):
    db = StatsDb(":memory:")
    log = path_for(tmp_path, 1)
    log.write_bytes(header(1) + PLAN + usage(1, "a", 1001) + usage(1, "b", 1003)
                    + usage(1, "c", 1008)
                    + line("event_msg", type="task_complete", turn_id="a",
                           duration_ms=8000, time_to_first_token_ms=3000))
    RolloutReader(db, tmp_path, since=2000).reconcile()
    c, b, a = db.list_requests(0, 3000, None, None, 10, 0)[0]
    assert (a["duration_ms"], a["ttft_ms"], a["tps"]) == (None, None, None)
    assert (b["duration_ms"], b["ttft_ms"], b["tps"]) == (2000, 3000, 5)
    assert (c["duration_ms"], c["ttft_ms"], c["tps"]) == (5000, 3000, 5)
    assert db.model_tps(0, 3000, samples=1) == []


def test_pre_enable_response_provides_start_boundary_only(tmp_path):
    db = StatsDb(":memory:")
    reader = RolloutReader(db, tmp_path, since=2000)
    reader.reconcile()
    path_for(tmp_path, 1).write_bytes(started(1, 1997) + PLAN + usage(1, "old", 1999)
        + first_output(1, 2000.25) + usage(1, "new", 2001))
    reader.reconcile()
    assert ids(db) == {"new"}
    row, = db.list_requests(0, 3000, None, None, 10, 0)[0]
    assert (row["duration_ms"], row["ttft_ms"]) == (2000, 1250)


def test_poll_known_plain_files_with_writer_open_and_no_notifications(tmp_path, monkeypatch):
    """No file notifications after opening an old rollout, even at turn end."""
    import zstandard
    from gateway.stats import codex_sync

    old = path_for(tmp_path, 1)
    old.write_bytes(header(1) + PLAN + usage(1, "outside-window", 1997))
    os.utime(old, (1000, 1000))
    for n in range(2, 12):
        path_for(tmp_path, n).write_bytes(header(n))
    archive = path_for(tmp_path, 12).with_suffix(".jsonl.zst")
    archive.write_bytes(zstandard.ZstdCompressor().compress(header(12)))
    db = StatsDb(":memory:")
    reader = RolloutReader(db, tmp_path, since=2000)
    sync = CodexSync(db, tmp_path)
    now = 10.0

    async def idle_events(*roots, **kw):
        nonlocal now
        yield set()  # install watches and establish the ten-thread baseline
        assert not ids(db)
        def no_scan(*args, **kwargs):
            raise AssertionError("a file poll must not walk the directories")
        monkeypatch.setattr(os, "walk", no_scan)
        stamp = reader._stamp
        def check(path):
            assert path != archive
            return stamp(path)
        monkeypatch.setattr(reader, "_stamp", check)
        with old.open("ab") as writer:
            writer.write(usage(1, "live", 2001))
            writer.flush()
            now = 14.9
            yield set()
            assert not ids(db)
            now = 15.0
            yield set()
            assert ids(db) == {"live"}
            writer.write(line("event_msg", type="task_complete", turn_id="a",
                              duration_ms=8000, time_to_first_token_ms=1000))
            writer.flush()
            now = 20.0
            yield set()
            row, = db.list_requests(0, 3000, None, None, 10, 0)[0]
            assert (row["duration_ms"], row["ttft_ms"]) == (4000, 1000)

    from types import SimpleNamespace
    monkeypatch.setattr(codex_sync, "time", SimpleNamespace(monotonic=lambda: now))
    monkeypatch.setattr(codex_sync.watchfiles, "awatch", idle_events)
    asyncio.run(sync._listen(reader, reader.directories()))
    db.close()


def test_background_return_does_not_shorten_decode_and_fallback_is_refined(tmp_path):
    db = StatsDb(":memory:")
    f = path_for(tmp_path, 1)
    f.write_bytes(started(1) + PLAN + first_output(1, 1001)
                  + tool("function_call", "running", 1002)
                  + usage(1, "first", 1003)
                  + tool("function_call_output", "running", 1006)
                  + first_output(1, 1005, "AgentMessage")
                  + usage(1, "second", 1007)
                  + usage(1, "missing", 1010))
    reader = RolloutReader(db, tmp_path, since=2000)
    reader.reconcile()
    missing, second, _ = db.list_requests(0, 3000, None, None, 10, 0)[0]
    assert (second["duration_ms"], second["ttft_ms"]) == (4000, 2000)
    assert (missing["duration_ms"], missing["ttft_ms"]) == (3000, 1500)
    assert db._conn.execute("SELECT ttft_ms FROM requests WHERE external_id='missing'").fetchone() == (-1500,)
    with f.open("ab") as out:
        out.write(first_output(1, 1012.5) + usage(1, "fourth", 1015)
                  + line("event_msg", type="task_complete", turn_id="a", time_to_first_token_ms=1000))
    reader.changed({f})
    assert db._conn.execute("SELECT ttft_ms FROM requests WHERE external_id='missing'").fetchone() == (-2000,)
    assert db.list_requests(0, 3000, None, None, 10, 0)[0][1]["ttft_ms"] == 2000
    db.close()
