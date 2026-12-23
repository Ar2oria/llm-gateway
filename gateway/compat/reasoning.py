"""Opt-in Responses passthrough adapter for providers returning reasoning_text.

Mirror only text already present on the wire. No decoding of encrypted_content.
Each response owns its item state; the first summary source wins per item.
"""
from __future__ import annotations

import json
import re
from collections.abc import AsyncIterable, AsyncIterator, Iterator
from dataclasses import dataclass, field


def _part(text: str) -> dict:
    return {"type": "summary_text", "text": text}


def _text_parts(item: dict) -> Iterator[tuple[int, str]]:
    for index, part in enumerate(item.get("content") or []):
        if isinstance(part, dict) and part.get("type") == "reasoning_text":
            text = part.get("text")
            if isinstance(text, str) and text:
                yield index, text


def add_summaries(response: dict) -> None:
    for item in response.get("output") or []:
        if item.get("type") == "reasoning" and not item.get("summary"):
            parts = [_part(text) for _, text in _text_parts(item)]
            if parts:
                item["summary"] = parts


@dataclass
class _Item:
    native: bool = False
    chunks: dict[int, list[str]] = field(default_factory=dict)
    closed: set[int] = field(default_factory=set)
    positions: dict[int, int] = field(default_factory=dict)

    def write(self, index: int, text: str, *, final: bool = False) -> Iterator[dict]:
        if self.native or index in self.closed:
            return
        if index not in self.chunks:
            if not text:
                return
            self.positions[index] = len(self.chunks)
            self.chunks[index] = []
            yield {"type": "response.reasoning_summary_part.added",
                   "summary_index": len(self.chunks) - 1, "part": _part("")}
        chunks = self.chunks[index]
        position = self.positions[index]
        # A done event usually repeats the accumulated deltas.
        if final:
            prefix = "".join(chunks)
            text = text[len(prefix):] if text.startswith(prefix) else ""
        if text:
            chunks.append(text)
            yield {"type": "response.reasoning_summary_text.delta",
                   "summary_index": position, "delta": text}
        if final:
            self.closed.add(index)
            full = "".join(chunks)
            yield {"type": "response.reasoning_summary_text.done",
                   "summary_index": position, "text": full}
            yield {"type": "response.reasoning_summary_part.done",
                   "summary_index": position, "part": _part(full)}

    def finish(self, item: dict) -> Iterator[dict]:
        if not self.chunks and item.get("summary"):
            self.native = True
        if self.native:
            return
        for index, text in _text_parts(item):
            yield from self.write(index, text, final=True)
        for index in self.chunks:
            if index not in self.closed:
                yield from self.write(index, "", final=True)
        if self.chunks:
            item["summary"] = [_part("".join(chunk)) for chunk in self.chunks.values()]


class ReasoningSummary:
    def __init__(self):
        self.items: dict[str | int, _Item] = {}
        self.ids: dict[int, str] = {}
        self.last_sequence = -1

    def _transform(self, event: dict) -> Iterator[dict]:
        kind = event.get("type", "")
        if kind in ("response.completed", "response.incomplete", "response.failed"):
            for pos, item in enumerate(event.get("response", {}).get("output") or []):
                if item.get("type") == "reasoning":
                    key = item.get("id") or self.ids.get(pos) or pos
                    state = self.items.setdefault(key, _Item())
                    for extra in state.finish(item):
                        if isinstance(key, str):
                            yield {**extra, "item_id": key, "output_index": pos}
            yield event
            return

        item = event.get("item") or {}
        pos = event.get("output_index", 0)
        ident = event.get("item_id") or item.get("id") or self.ids.get(pos)
        if ident and item.get("type") == "reasoning":
            self.ids[pos] = ident
            if pos in self.items and ident not in self.items:
                self.items[ident] = self.items.pop(pos)
        key = ident or pos
        if kind.startswith(("response.reasoning_summary_text.", "response.reasoning_summary_part.")):
            state = self.items.setdefault(key, _Item())
            if state.chunks:
                return  # Already streaming a mirror for this item.
            state.native = True
        elif kind in ("response.output_item.added", "response.output_item.done") and item.get("type") == "reasoning":
            state = self.items.setdefault(key, _Item())
            if kind.endswith(".done"):
                for extra in state.finish(item):
                    if ident:
                        yield {**extra, "item_id": ident, "output_index": pos}
            elif item.get("summary"):
                state.native = True
        yield event

        if not ident:
            return
        if kind in ("response.reasoning_text.delta", "response.reasoning_text.done"):
            text = event.get("delta" if kind.endswith(".delta") else "text")
        elif kind == "response.content_part.done" and (event.get("part") or {}).get("type") == "reasoning_text":
            text = event["part"].get("text")
        else:
            return
        state = self.items.setdefault(key, _Item())
        for extra in state.write(event.get("content_index", 0), text if isinstance(text, str) else "",
                                 final=kind.endswith(".done")):
            yield {**extra, "item_id": ident, "output_index": pos}

    def frame(self, raw: bytes) -> Iterator[bytes]:
        lines = raw.splitlines()
        data = b"\n".join(line[5:].lstrip(b" ") for line in lines if line.startswith(b"data:"))
        if not data or data.strip() == b"[DONE]":
            yield raw
            return
        try:
            event = json.loads(data)
        except (ValueError, UnicodeDecodeError):
            yield raw
            return
        if not isinstance(event, dict) or not isinstance(event.get("type"), str):
            yield raw
            return
        meta = [line for line in lines if line and not line.startswith((b"event:", b"data:"))]
        for part in self._transform(event):
            seq = part.get("sequence_number")
            self.last_sequence = max(self.last_sequence + 1, seq if isinstance(seq, int) else 0)
            part["sequence_number"] = self.last_sequence
            if part is event:
                prefix = meta
                header = [line for line in lines if line.startswith(b"event:")]
            else:
                prefix = []
                header = [b"event: " + part["type"].encode()]
            body = json.dumps(part, ensure_ascii=False, separators=(",", ":")).encode()
            yield b"\n".join([*prefix, *header, b"data: " + body]) + b"\n\n"

    async def stream(self, chunks: AsyncIterable[bytes]) -> AsyncIterator[bytes]:
        # Read whole SSE frames (not whole responses). Preserve comments, IDs and [DONE].
        boundary = re.compile(br"\r?\n\r?\n")
        pending = bytearray()
        async for chunk in chunks:
            start = max(0, len(pending) - 3)
            pending.extend(chunk)
            offset = 0
            for end in boundary.finditer(pending, start):
                for frame in self.frame(bytes(pending[offset:end.end()])):
                    yield frame
                offset = end.end()
            if offset:
                del pending[:offset]
        if pending:
            for frame in self.frame(bytes(pending)):
                yield frame
