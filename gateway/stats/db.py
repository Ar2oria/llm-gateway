"""SQLite storage for usage records. The requests table doubles as the
cost-computation queue: rows are inserted with cost_usd NULL and the worker
fills the price later (see worker.py)."""

from __future__ import annotations

import sqlite3
import threading
from pathlib import Path
from statistics import median

from gateway.config import CODEX_SUBSCRIPTION

_SCHEMA = """
CREATE TABLE IF NOT EXISTS requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    base_url TEXT NOT NULL,
    model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    status INTEGER NOT NULL,
    cost_usd REAL,
    client_protocol TEXT,
    upstream_protocol TEXT,
    reasoning_effort TEXT
);
CREATE INDEX IF NOT EXISTS idx_requests_ts ON requests(ts);
CREATE INDEX IF NOT EXISTS idx_requests_base_model ON requests(base_url, model);
CREATE INDEX IF NOT EXISTS idx_requests_cost_null ON requests(cost_usd) WHERE cost_usd IS NULL;
"""

# Rows without ttft (non-streaming responses — TTFT is unobservable there,
# the upstream generates everything before sending the body) subtract this
# assumed observed TTFT from the duration when computing TPS; it collapses
# to 0 when the duration doesn't exceed it (division-by-zero guard).
_ASSUMED_TTFT_MS = 3_000
_TPS_SAMPLE_SQL = (
    "status = 200 AND output_tokens > 0"
    " AND duration_ms IS NOT NULL AND duration_ms > 0"
    " AND (duration_ms >= output_tokens OR base_url = ?)"
)


def _decode_tps(output_tokens: int, duration_ms: int, ttft_ms: int | None,
                *, subscription: bool = False) -> tuple[float, bool]:
    """Return unrounded tokens/s and whether the decode time was estimated."""
    if subscription:
        # A fallback TTFT may be longer than this particular response.
        decode_ms = duration_ms - ttft_ms if ttft_ms and 0 < ttft_ms < duration_ms else duration_ms
        return output_tokens * 1000 / decode_ms, True
    if ttft_ms is not None and 0 < ttft_ms < duration_ms:
        offset = ttft_ms
        estimated = False
    else:
        offset = _ASSUMED_TTFT_MS if duration_ms > _ASSUMED_TTFT_MS else 0
        estimated = True
    decode_s = (duration_ms - offset) / 1000.0
    return output_tokens / decode_s, estimated


class StatsDb:
    def __init__(self, path: str | Path) -> None:
        self._lock = threading.Lock()
        # check_same_thread=False: the cost worker uses this connection from its
        # own thread; all access is serialized by self._lock instead.
        self._conn = sqlite3.connect(str(path), check_same_thread=False)
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("PRAGMA synchronous=NORMAL")
        self._conn.executescript(_SCHEMA)
        self._migrate()
        self._conn.commit()

    def _migrate(self) -> None:
        with self._lock:
            cols = {r[1] for r in self._conn.execute("PRAGMA table_info(requests)")}
            if "duration_ms" not in cols:
                self._conn.execute(
                    "ALTER TABLE requests ADD COLUMN duration_ms INTEGER")
            if "ttft_ms" not in cols:
                self._conn.execute(
                    "ALTER TABLE requests ADD COLUMN ttft_ms INTEGER")
            if "client_protocol" not in cols:
                self._conn.execute(
                    "ALTER TABLE requests ADD COLUMN client_protocol TEXT")
            if "upstream_protocol" not in cols:
                self._conn.execute(
                    "ALTER TABLE requests ADD COLUMN upstream_protocol TEXT")
            if "reasoning_effort" not in cols:
                self._conn.execute(
                    "ALTER TABLE requests ADD COLUMN reasoning_effort TEXT")
            if "external_id" not in cols:
                self._conn.execute("ALTER TABLE requests ADD COLUMN external_id TEXT")
            self._conn.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_requests_external_id "
                "ON requests(base_url, external_id) WHERE external_id IS NOT NULL")
            self._conn.execute(
                "UPDATE requests SET status = 200 WHERE base_url = ? AND status <> 200",
                (CODEX_SUBSCRIPTION,))

    def insert_codex(self, rows: list[dict]) -> None:
        """Freeze API equivalents here so the proxy pricing worker never sees them."""
        with self._lock, self._conn:
            self._conn.executemany(
                """INSERT INTO requests (
                    base_url, ts, model, external_id, input_tokens, cache_read_tokens,
                    cache_write_tokens, output_tokens, reasoning_effort, cost_usd, status, client_protocol
                ) VALUES (
                    :base_url, :ts, :model, :external_id, :input_tokens, :cache_read_tokens,
                    :cache_write_tokens, :output_tokens, :reasoning_effort, :cost_usd, 200, 'openai_responses'
                ) ON CONFLICT(base_url, external_id) WHERE external_id IS NOT NULL DO NOTHING""",
                (dict(r, base_url=CODEX_SUBSCRIPTION) for r in rows),
            )

    def update_codex_timings(self, timings: dict[str, tuple[int | None, int | None]]) -> None:
        """Only amend existing responses. Replaying a turn must never reprice it."""
        with self._lock, self._conn:
            self._conn.executemany(
                """UPDATE requests SET duration_ms = COALESCE(?, duration_ms),
                          ttft_ms = COALESCE(?, ttft_ms)
                   WHERE base_url = ? AND external_id = ?""",
                ((duration, ttft, CODEX_SUBSCRIPTION, ident)
                 for ident, (duration, ttft) in timings.items()),
            )

    def codex_models(self) -> list[str]:
        with self._lock:
            return [row[0] for row in self._conn.execute(
                "SELECT DISTINCT model FROM requests WHERE base_url = ? ORDER BY model",
                (CODEX_SUBSCRIPTION,))]

    def request_snapshot(self) -> int:
        with self._lock:
            return self._conn.execute("SELECT COALESCE(MAX(id), 0) FROM requests").fetchone()[0]

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def insert(self, *, ts: int, base_url: str, model: str, input_tokens: int,
               cache_read_tokens: int, cache_write_tokens: int,
               output_tokens: int, status: int,
               duration_ms: int | None = None,
               ttft_ms: int | None = None,
               client_protocol: str | None = None,
               upstream_protocol: str | None = None,
               reasoning_effort: str | None = None) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO requests (ts, base_url, model, input_tokens, cache_read_tokens,"
                " cache_write_tokens, output_tokens, status, cost_usd, duration_ms, ttft_ms,"
                " client_protocol, upstream_protocol, reasoning_effort)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)",
                (ts, base_url, model, input_tokens, cache_read_tokens,
                 cache_write_tokens, output_tokens, status, duration_ms, ttft_ms,
                 client_protocol, upstream_protocol, reasoning_effort),
            )
            self._conn.commit()

    def pending(self, limit: int = 50) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, model, input_tokens, cache_read_tokens, cache_write_tokens,"
                " output_tokens FROM requests WHERE cost_usd IS NULL ORDER BY id LIMIT ?",
                (limit,),
            ).fetchall()
        return [
            {"id": r[0], "model": r[1], "input_tokens": r[2],
             "cache_read_tokens": r[3], "cache_write_tokens": r[4], "output_tokens": r[5]}
            for r in rows
        ]

    def set_cost(self, request_id: int, cost: float) -> None:
        with self._lock:
            self._conn.execute("UPDATE requests SET cost_usd = ? WHERE id = ?",
                               (cost, request_id))
            self._conn.commit()

    def overview(self, start_ts: int, end_ts: int, granularity: str,
                 previous_start: int, previous_end: int) -> dict:
        """Group recorded usage, including models no longer present in config."""
        fmt = {"minute": "%Y-%m-%dT%H:%M", "hour": "%Y-%m-%dT%H:00",
               "day": "%Y-%m-%d"}[granularity]
        with self._lock:
            rows = self._conn.execute(
                "SELECT strftime(?, ts, 'unixepoch', 'localtime') AS bucket,"
                " base_url, model, COUNT(*), SUM(input_tokens), SUM(cache_read_tokens),"
                " SUM(cache_write_tokens), SUM(output_tokens), COALESCE(SUM(cost_usd), 0),"
                " COUNT(*) - COUNT(cost_usd) FROM requests WHERE ts >= ? AND ts < ?"
                " GROUP BY bucket, base_url, model ORDER BY bucket, base_url, model",
                (fmt, start_ts, end_ts),
            ).fetchall()
            previous = self._conn.execute(
                "SELECT COUNT(*) FROM requests WHERE ts >= ? AND ts < ?",
                (previous_start, previous_end),
            ).fetchone()[0]
        keys = ("bucket", "base_url", "model", "calls", "input", "cache_read",
                "cache_write", "output", "cost", "pending")
        return {"granularity": granularity, "previous_calls": previous,
                "rows": [dict(zip(keys, row, strict=True)) for row in rows]}

    def day_minutes(self, start_ts: int, end_ts: int) -> list[dict]:
        """Per-minute buckets in [start_ts, end_ts): [{ts, model, input,
        cache_read, cache_write, output, cost}]."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT (ts / 60) * 60 AS bucket, model,"
                " SUM(input_tokens), SUM(cache_read_tokens), SUM(cache_write_tokens),"
                " SUM(output_tokens), SUM(cost_usd)"
                " FROM requests WHERE ts >= ? AND ts < ?"
                " GROUP BY bucket, model ORDER BY bucket",
                (start_ts, end_ts),
            ).fetchall()
        return [
            {"ts": r[0], "model": r[1], "input": r[2], "cache_read": r[3],
             "cache_write": r[4], "output": r[5], "cost": r[6] or 0.0}
            for r in rows
        ]

    def model_totals(self, start_ts: int, end_ts: int) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT model, SUM(input_tokens + cache_read_tokens + cache_write_tokens"
                " + output_tokens) AS tokens, SUM(cost_usd), COUNT(*), MAX(base_url = ?)"
                " FROM requests WHERE ts >= ? AND ts < ? GROUP BY model"
                " ORDER BY tokens DESC",
                (CODEX_SUBSCRIPTION, start_ts, end_ts),
            ).fetchall()
        return [{"model": r[0], "tokens": r[1], "cost": r[2] or 0.0, "calls": r[3],
                 "has_subscription": bool(r[4])}
                for r in rows]

    def token_totals(self, start_ts: int, end_ts: int, base_url: str | None,
                     models: list[str] | None = None,
                     model: str | None = None, snapshot: int | None = None) -> dict:
        """Aggregate token sums by kind (optional endpoint / model filters),
        plus the overall cache hit rate over the prompt side."""
        clause = ""
        args: list = [CODEX_SUBSCRIPTION, start_ts, end_ts]
        if snapshot is not None:
            clause += " AND id <= ?"
            args.append(snapshot)
        if base_url:
            clause += " AND base_url = ?"
            args.append(base_url)
        if models:
            clause += f" AND model IN ({','.join('?' * len(models))})"
            args.extend(models)
        if model:
            clause += " AND model = ?"
            args.append(model)
        with self._lock:
            r = self._conn.execute(
                "SELECT SUM(input_tokens), SUM(cache_read_tokens),"
                " SUM(cache_write_tokens), SUM(output_tokens),"
                " COALESCE(SUM(cost_usd), 0), COUNT(*) - COUNT(cost_usd), MAX(base_url = ?)"
                f" FROM requests WHERE ts >= ? AND ts < ?{clause}",
                args,
            ).fetchone()
        total_input = r[0] or 0
        cache_read = r[1] or 0
        cache_write = r[2] or 0
        output = r[3] or 0
        prompt_side = total_input + cache_read + cache_write
        return {
            "input": total_input,
            "cache_read": cache_read,
            "cache_write": cache_write,
            "output": output,
            "cost": round(r[4], 6),
            "pending": r[5],
            "has_subscription": bool(r[6]),
            "cache_hit_rate": round(cache_read / prompt_side, 4) if prompt_side else 0.0,
        }

    def endpoint_models(self, start_ts: int, end_ts: int, base_url: str,
                        models: list[str] | None = None) -> list[dict]:
        clause = " AND base_url = ?"
        args: list = [start_ts, end_ts, base_url]
        if models:
            clause += f" AND model IN ({','.join('?' * len(models))})"
            args.extend(models)
        with self._lock:
            rows = self._conn.execute(
                "SELECT model,"
                " SUM(input_tokens + cache_read_tokens + cache_write_tokens + output_tokens) AS tokens,"
                " SUM(cost_usd), COUNT(*),"
                " SUM(cache_read_tokens) AS cr,"
                " SUM(input_tokens + cache_read_tokens + cache_write_tokens) AS prompt_side"
                f" FROM requests WHERE ts >= ? AND ts < ?{clause}"
                " GROUP BY model ORDER BY tokens DESC",
                args,
            ).fetchall()
        result = []
        for r in rows:
            prompt_side = r[5] or 0
            result.append({
                "model": r[0], "tokens": r[1], "cost": r[2] or 0.0, "calls": r[3],
                "cache_hit_rate": round(r[4] / prompt_side, 4) if prompt_side else 0.0,
            })
        return result

    def timeseries(self, start_ts: int, end_ts: int, base_url: str | None = None,
                   models: list[str] | None = None,
                   granularity: str = "minute") -> list[dict]:
        """Per-bucket per-model time series, optionally filtered by base_url
        and model names.  Granularity: minute (60s), hour (3600s), day (86400s)."""
        bucket_seconds = {"minute": 60, "hour": 3600, "day": 86400}[granularity]
        where = "ts >= ? AND ts < ?"
        args: list = [start_ts, end_ts]
        if base_url:
            where += " AND base_url = ?"
            args.append(base_url)
        if models:
            where += f" AND model IN ({','.join('?' * len(models))})"
            args.extend(models)
        with self._lock:
            rows = self._conn.execute(
                f"SELECT (ts / {bucket_seconds}) * {bucket_seconds} AS bucket, model,"
                f" SUM(input_tokens) AS input,"
                f" SUM(cache_read_tokens) AS cache_read,"
                f" SUM(cache_write_tokens) AS cache_write,"
                f" SUM(output_tokens) AS output,"
                f" SUM(cost_usd) AS cost"
                f" FROM requests WHERE {where}"
                f" GROUP BY bucket, model ORDER BY bucket, model",
                args,
            ).fetchall()
        return [
            {"ts": r[0], "model": r[1], "input": r[2], "cache_read": r[3],
             "cache_write": r[4], "output": r[5], "cost": r[6] or 0.0}
            for r in rows
        ]

    def list_requests(self, start_ts: int, end_ts: int, base_url: str | None,
                      model: str | None, limit: int, offset: int,
                      models: list[str] | None = None, snapshot: int | None = None) -> tuple[list[dict], int]:
        where = "ts >= ? AND ts < ?"
        args: list = [start_ts, end_ts]
        if snapshot is not None:
            where += " AND id <= ?"
            args.append(snapshot)
        if base_url:
            where += " AND base_url = ?"
            args.append(base_url)
        if model:
            where += " AND model = ?"
            args.append(model)
        if models:
            where += f" AND model IN ({','.join('?' * len(models))})"
            args.extend(models)
        with self._lock:
            total = self._conn.execute(
                f"SELECT COUNT(*) FROM requests WHERE {where}", args
            ).fetchone()[0]
            cursor = self._conn.cursor()
            cursor.row_factory = sqlite3.Row
            rows = cursor.execute(
                "SELECT ts, base_url, model, input_tokens, cache_read_tokens,"
                " cache_write_tokens, output_tokens, status, cost_usd,"
                " client_protocol, upstream_protocol, reasoning_effort, duration_ms, ttft_ms,"
                f" ({_TPS_SAMPLE_SQL}) AS tps_eligible"
                f" FROM requests WHERE {where} ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?",
                [CODEX_SUBSCRIPTION, *args, limit, offset],
            ).fetchall()
        items = []
        for row in rows:
            item = dict(row)
            subscription = item["base_url"] == CODEX_SUBSCRIPTION
            if subscription and item["ttft_ms"] is not None:
                # Only SQLite sees the negative marker for an imputed TTFT.
                item["ttft_ms"] = abs(item["ttft_ms"])
            if item.pop("tps_eligible"):
                tps, estimated = _decode_tps(
                    item["output_tokens"], item["duration_ms"], item["ttft_ms"],
                    subscription=subscription)
                item["tps"] = round(tps, 1)
                item["tps_estimated"] = estimated
            else:
                item["tps"] = None
                item["tps_estimated"] = False
            items.append(item)
        return items, total

    def model_tps(self, start_ts: int, end_ts: int, samples: int = 5,
                  base_url: str | None = None) -> list[dict]:
        """Take the latest eligible responses by event time, even after a backfill.

        Group ordinary endpoints by model as before. Codex estimates always
        have their own sample pool, including when a proxy uses the same name.
        Filter missing, inferred and invalid TTFTs before taking the latest N.
        """
        with self._lock:
            rows = self._conn.execute(
                "SELECT model, base_url, output_tokens, duration_ms, ttft_ms FROM ("
                "  SELECT model, base_url, output_tokens, duration_ms, ttft_ms,"
                "         ROW_NUMBER() OVER (PARTITION BY model, base_url = ?"
                "                            ORDER BY ts DESC, id DESC) AS rn"
                "  FROM requests"
                "  WHERE ts >= ? AND ts < ? AND (? IS NULL OR base_url = ?)"
                f"    AND {_TPS_SAMPLE_SQL}"
                "    AND (base_url <> ? OR (ttft_ms > 0 AND ttft_ms < duration_ms))"
                ") WHERE rn <= ?",
                (CODEX_SUBSCRIPTION, start_ts, end_ts, base_url, base_url,
                 CODEX_SUBSCRIPTION, CODEX_SUBSCRIPTION, samples),
            ).fetchall()
        by_model: dict[tuple[str, bool], list[tuple[float, int | None]]] = {}
        for model, url, out_tokens, duration_ms, ttft_ms in rows:
            subscription = url == CODEX_SUBSCRIPTION
            tps, _ = _decode_tps(out_tokens, duration_ms, ttft_ms, subscription=subscription)
            by_model.setdefault((model, subscription), []).append((tps, ttft_ms))
        result = []
        for (model, subscription), entries in by_model.items():
            if len(entries) < samples:
                continue
            recent = entries[:samples]
            ttfts = [t for _, t in recent if t is not None]
            result.append({
                "model": model,
                **({"base_url": CODEX_SUBSCRIPTION, "tps_estimated": True} if subscription else {}),
                "tps": round(median(tps for tps, _ in recent), 1),
                "samples": len(recent),
                "avg_ttft_ms": float(median(ttfts)) if ttfts else None,
            })
        result.sort(key=lambda r: r["tps"], reverse=True)
        return result
