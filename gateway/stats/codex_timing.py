"""Infer individual Codex request boundaries from an ordered rollout."""
from __future__ import annotations

from datetime import datetime
from statistics import median


def timestamp_ms(value: object) -> int | None:
    if not isinstance(value, str):
        return None
    try:
        dt = datetime.fromisoformat(value)
        if dt.tzinfo is not None:
            return round(dt.timestamp() * 1000)
    except (ValueError, OSError, OverflowError):
        pass
    return None


class TurnTimeline:
    """Keep only timing markers and IDs for the current thread turn."""

    def __init__(self) -> None:
        self.boundary: int | None = None
        self.first: int | None = None
        self.calls: set[str] = set()
        self.previous_calls: set[str] = set()
        self.returns: list[int] = []
        self.samples: dict[str, tuple[int | None, int | None]] = {}
        self.missing: dict[str, int] = {}

    def tool(self, payload: dict, timestamp: object) -> None:
        kind = payload.get("type")
        ident = payload.get("call_id")
        if not isinstance(ident, str) or not ident:
            return
        if kind in ("function_call", "custom_tool_call"):
            self.calls.add(ident)
        elif kind in ("function_call_output", "custom_tool_call_output"):
            if ident in self.previous_calls:
                self.previous_calls.remove(ident)
                when = timestamp_ms(timestamp)
                if when is not None:
                    self.returns.append(when)
            else:
                # A tool can finish before its own usage record is flushed.
                self.calls.discard(ident)

    def item(self, payload: dict) -> None:
        item = payload.get("item")
        if not isinstance(item, dict) or item.get("type") not in ("Reasoning", "AgentMessage"):
            return
        when = payload.get("started_at_ms")
        if type(when) is int and self.boundary is not None and when > self.boundary:
            if self.first is None or when < self.first:
                self.first = when

    def response(self, ident: str, end: int) -> None:
        if ident in self.samples:
            return
        duration = ttft = None
        if self.boundary is not None and self.boundary < end:
            # Results after generation started are background work. Never
            # subtract command runtimes, which can overlap with generation.
            first = self.first if self.first is not None and self.first < end else None
            start = self.boundary
            for when in self.returns:
                if start < when <= (first or end):
                    start = when
            if start < end:
                duration = end - start
                if first is not None and first > start:
                    ttft = first - start
        self.samples[ident] = (duration, ttft)
        self.boundary = end
        self.first = None
        self.previous_calls, self.calls = self.calls, set()
        self.returns.clear()

    def publish(self, ident: str) -> tuple[int | None, int | None]:
        duration, ttft = self.samples[ident]
        if duration is not None and ttft is None:
            self.missing[ident] = duration
            # Use the available observations now, refine at turn completion.
            ttft = self._inferred_ttft(None)
        return duration, ttft

    def _inferred_ttft(self, turn_ttft: object) -> int | None:
        # Negative milliseconds persist the fallback flag without a schema change.
        observed = [ttft for _, ttft in self.samples.values() if ttft is not None]
        if observed:
            return -int(median(observed) + 0.5)
        if type(turn_ttft) is int and 0 < turn_ttft < 2**63:
            return -turn_ttft
        return None

    def fallback(self, turn_ttft: object) -> dict[str, tuple[int, int]]:
        if not self.missing:
            return {}
        estimate = self._inferred_ttft(turn_ttft)
        if estimate is None:
            return {}
        return {ident: (duration, estimate) for ident, duration in self.missing.items()}
