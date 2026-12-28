"""Extract per-response subscription usage without retaining conversation data."""
from __future__ import annotations

from collections import Counter

from gateway.stats.codex_timing import TurnTimeline, timestamp_ms
from gateway.stats.pricing import Pricing

_PLANS = {
    "go", "plus", "pro", "prolite", "promax", "team", "business",
    "self_serve_business_prolite", "enterprise", "edu", "edu_plus", "edu_pro",
}

# Standard API equivalents, USD / million, effective for imports from 2026-12-28.
# https://developers.openai.com/api/docs/pricing and /api/docs/models/<model>
# Pricing(input, cached input, 30m write, output). Rollouts don't specify TTL.
_LONG_CONTEXT = {
    "gpt-6.3-astra": Pricing(8, .40, 10, 40),
    "gpt-6.2-astra": Pricing(8, .40, 10, 40),
    "gpt-6.2-sol": Pricing(2, .10, 2.50, 10),
    "gpt-6.1-terra": Pricing(1, .05, 1.25, 5),
    "gpt-6-luna": Pricing(.10, .01, .125, .50),
    "gpt-6-astra": Pricing(10, 1, 12.50, 50),
    "gpt-5.5": Pricing(5, .50, 0, 30),
    "gpt-5.4": Pricing(2.50, .25, 0, 15),
}
_RATES = {
    **_LONG_CONTEXT,
    "gpt-5.4-mini": Pricing(.75, .075, 0, 4.50),
    "gpt-5.3-codex": Pricing(1.75, .175, 0, 14),
    "gpt-5.2-codex": Pricing(1.75, .175, 0, 14),
    "gpt-5.2": Pricing(1.75, .175, 0, 14),
    "gpt-5.1-codex": Pricing(1.25, .125, 0, 10),
}


def _estimate(model: str, net: int, read: int, write: int, output: int) -> float:
    rates = _RATES.get(model)
    if rates is None or (write and not rates.cache_write):
        return 0.0
    if model in _LONG_CONTEXT and net + read + write > 272_000:
        rates = Pricing(rates.input * 2, rates.cache_read * 2, rates.cache_write * 2,
                        rates.output * 1.5)
    return rates.cost_usd(net, read, write, output)


def _text(value: object) -> str:
    if not isinstance(value, str):
        return ""
    try:
        value.encode("utf-8")  # JSON accepts unpaired escapes that SQLite cannot bind.
    except UnicodeEncodeError:
        return ""
    return value.strip()


def _other_source(payload: dict) -> bool:
    return (any(payload.get(key) not in (None, "openai")
                for key in ("model_provider", "model_provider_id"))
            or payload.get("auth_mode") not in (None, "chatgpt", "swic"))


class CodexParser:
    """One ordered rollout. A plan often arrives *after* the first response."""

    def __init__(self, thread_id: str, since: float = 0):
        self.thread_id = thread_id
        self.since = since
        self.official = False
        self.skipped = Counter()
        self.pending: list[dict] = []
        self.timings: dict[str, tuple[int | None, int | None]] = {}
        self._reset("")

    def _reset(self, turn: str) -> None:
        self.skipped["unconfirmed"] += len(self.pending)
        self.pending.clear()
        self.timeline = TurnTimeline()
        self.turn = turn
        self.model = ""
        self.effort = ""
        self.confirmed = False
        self.blocked = False

    def _publish(self, rows: list[dict]) -> list[dict]:
        # Only confirmed, in-scope usage can update existing SQLite rows.
        for row in rows:
            ident = row["external_id"]
            self.timings[ident] = self.timeline.publish(ident)
        return rows

    def feed(self, record: dict) -> list[dict]:
        if not isinstance(record, dict) or not isinstance(record.get("payload"), dict):
            self.skipped["bad_record"] += 1
            return []
        kind, data = record.get("type"), record["payload"]
        if kind == "session_meta":
            self._reset("")
            self.official = (data.get("id") == self.thread_id
                             and data.get("model_provider") == "openai" and not _other_source(data))
            return []
        if not self.official:
            if kind == "token_usage_record":
                self.skipped["provider"] += 1
            return []
        event = data.get("type") if kind == "event_msg" else None
        turn = _text(data.get("turn_id"))
        if event == "task_started" or kind == "turn_context":
            if turn != self.turn:
                self._reset(turn)
            if event == "task_started" and not self.timeline.samples:
                self.timeline.boundary = timestamp_ms(record.get("timestamp"))
            if kind == "turn_context":
                self.model = _text(data.get("model"))
                self.effort = _text(data.get("effort"))
        elif event in ("task_complete", "turn_aborted", "turn_complete"):
            if not turn or turn == self.turn:
                self.timings.update(self.timeline.fallback(data.get("time_to_first_token_ms")))
                self._reset("")
            return []
        elif event == "item_completed" or kind == "response_item":
            if (self.turn and not self.blocked and (not turn or turn == self.turn)
                    and data.get("thread_id", self.thread_id) == self.thread_id):
                if kind == "response_item":
                    self.timeline.tool(data, record.get("timestamp"))
                else:
                    self.timeline.item(data)
            return []
        elif event != "token_count" and kind != "token_usage_record":
            return []
        if not self.turn or (turn and turn != self.turn):
            self.skipped["wrong_turn"] += 1
            return []
        if kind == "token_usage_record" and (not turn or data.get("thread_id") != self.thread_id):
            self.skipped["foreign_response"] += 1
            return []

        limits = data.get("rate_limits") if event == "token_count" else None
        plan = limits.get("plan_type") if isinstance(limits, dict) else None
        if _other_source(data) or (plan is not None and _text(plan) not in _PLANS):
            self.blocked = True
            self.skipped["source"] += len(self.pending)
            self.pending.clear()
        if self.blocked:
            self.skipped["source"] += int(kind == "token_usage_record")
            return []
        if plan is not None:
            self.confirmed = True
            rows, self.pending = self.pending, []
            return self._publish(rows)
        if kind == "token_usage_record":
            row = self._response(record.get("timestamp"), data)
            if row is None:
                self.skipped["invalid_or_old"] += 1
            elif self.confirmed:
                return self._publish([row])
            else:
                self.pending.append(row)
        return []

    def _response(self, timestamp: object, data: dict) -> dict | None:
        end = timestamp_ms(timestamp)
        if end is None:
            return None
        model = _text(data.get("model")) or self.model
        response_id = _text(data.get("response_id"))
        usage = data.get("usage")
        if not model or not response_id or not isinstance(usage, dict):
            return None
        prompt = usage.get("input_tokens")
        read = usage.get("cached_input_tokens", 0)
        write = usage.get("cache_write_input_tokens", 0)
        output = usage.get("output_tokens")
        total = usage.get("total_tokens")
        if any(type(n) is not int or not 0 <= n < 2**63 for n in (prompt, read, write, output, total)):
            return None
        # Older records may account for writes outside the reported prompt.
        net = total - output - read - write
        if net < 0 or total not in (prompt + output, prompt + write + output):
            return None
        # A pre-enable response can anchor the first newly imported request.
        self.timeline.response(response_id, end)
        if end < self.since * 1000:
            return None
        return dict(ts=end // 1000, model=model, external_id=response_id,
                    input_tokens=net, cache_read_tokens=read, cache_write_tokens=write,
                    output_tokens=output, reasoning_effort=self.effort or None,
                    cost_usd=_estimate(model, net, read, write, output))
