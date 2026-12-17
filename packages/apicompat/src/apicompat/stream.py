"""Stateful SSE stream conversion.

The converter works on complete JSON events; real streams arrive as arbitrary
byte chunks that split events mid-line. :class:`StreamCodec` bridges the two:
feed it chunks, get back converted bytes ready to write to the client.

Three public entry points build on it:

* :func:`convert_stream` — synchronous, accepts any ``Iterable[bytes]``.
* :func:`astream` — asynchronous, accepts an ``AsyncIterable[bytes]``.
* :func:`convert_event` — one already-complete SSE event (advanced users who
  need to drive the timing themselves).

All of them share :class:`StreamCodec`, so the semantics are identical.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Callable
from typing import AsyncIterable, AsyncIterator, Iterable, Iterator

from .capabilities import DEFAULT_CAPABILITIES, ModelCapabilities
from .converters import _DECODER_CLASSES, _ENCODER_CLASSES
from .exceptions import ConversionError
from .ir import IRStreamEvent, StreamEventType
from .protocol import Protocol

#: Converted events are re-emitted in small pieces so the client sees
#: streaming start immediately instead of waiting for a whole upstream chunk.
DEFAULT_CHUNK_SIZE = 64

EventHandler = Callable[[dict], None]

#: Keep events as dictionaries until the last step so callers can edit them.
ENCODE_OPTIONS = {
    "output_format": "dict",
    # Chat targets need the usage chunk for token accounting; the upstream
    # contract (sub2api's IncludeUsage) puts it on the final chunk.
    "include_usage": True,
}

logger = logging.getLogger(__name__)


def _as_protocol(value: Protocol | str) -> Protocol:
    if isinstance(value, Protocol):
        return value
    try:
        return Protocol(value)
    except ValueError as exc:
        valid = ", ".join(p.value for p in Protocol)
        raise ConversionError(f"unknown protocol {value!r} (expected one of {valid})") from exc


class StreamCodec:
    """Convert an SSE byte stream from one protocol to another.

    Usage::

        codec = StreamCodec("openai_responses", "anthropic_messages")
        for chunk in upstream_chunks:
            for out in codec.feed(chunk):
                write(out)
        for out in codec.finalize():
            write(out)

    ``source`` is the protocol the chunks currently speak (usually the
    upstream's), ``target`` is the protocol the caller wants.
    on_event can edit each target event in place before serialization.
    """

    def __init__(
        self,
        source: Protocol | str,
        target: Protocol | str,
        *,
        chunk_size: int = DEFAULT_CHUNK_SIZE,
        capabilities: ModelCapabilities = DEFAULT_CAPABILITIES,
        on_event: EventHandler | None = None,
    ) -> None:
        self.source = _as_protocol(source)
        self.target = _as_protocol(target)
        self.chunk_size = chunk_size
        self.on_event = on_event
        self._encode_options = {**ENCODE_OPTIONS, "capabilities": capabilities}

        # Fresh decoder/encoder per stream: both carry per-stream state
        # (block indices, sequence numbers, accumulated items).
        self._decoder = _DECODER_CLASSES[self.source]()
        self._encoder = _ENCODER_CLASSES[self.target]()

        self._buf = b""
        self._pending_event_lines: list[str] = []
        self._saw_termination = False
        self._finished = False

    # -- public API ----------------------------------------------------

    def feed(self, chunk: bytes | str) -> list[bytes]:
        """Consume one upstream chunk and return the bytes to forward.

        Chunks may split events at any byte offset; incomplete lines are held
        until the next call.
        """
        if self._finished:
            return []
        if isinstance(chunk, str):
            chunk = chunk.encode()
        self._buf += chunk
        out: list[bytes] = []
        while b"\n" in self._buf:
            line_bytes, self._buf = self._buf.split(b"\n", 1)
            self._consume_line(line_bytes.decode("utf-8", errors="replace"), out)
        return out

    def finalize(self) -> list[bytes]:
        """Flush the tail of the stream.

        Emits any trailing unterminated line and, when the upstream never sent
        a termination event, synthesizes the target protocol's closing
        sequence (close open blocks, final usage, ``message_stop`` /
        ``response.completed`` / ``[DONE]``). Idempotent.
        """
        if self._finished:
            return []
        self._finished = True
        out: list[bytes] = []

        # A stream may end without a trailing newline. Flush the residual
        # line first so its event is not dropped.
        if self._buf:
            line = self._buf.decode("utf-8", errors="replace")
            self._buf = b""
            self._consume_line(line, out)

        # Normally a data: line has already consumed its event: metadata.
        # This handles a stream that ended immediately after an event: line.
        if self._pending_event_lines:
            event_text = "\n".join(self._pending_event_lines)
            self._pending_event_lines = []
            if any(line.startswith("data:") for line in event_text.splitlines()):
                self._decode_and_emit(event_text, out)

        # Synthesize a clean termination when the upstream just stopped.
        if not self._saw_termination:
            finalize = getattr(self._decoder, "finalize", None)
            if finalize is not None:
                try:
                    self._emit_ir_events(finalize(), out)
                except Exception as exc:  # pragma: no cover - defensive
                    logger.warning(
                        "Failed to finalize SSE stream conversion (%s): %s",
                        type(exc).__name__, exc,
                    )
        return out

    def convert_event(self, event_text: str) -> list[bytes]:
        """Convert one complete SSE event (``event:``/``data:`` lines).

        Unlike :meth:`feed` this does not need a trailing newline.
        """
        out: list[bytes] = []
        for line in event_text.split("\n"):
            self._consume_line(line, out)
        return out

    # -- internals -----------------------------------------------------

    def _consume_line(self, line: str, out: list[bytes]) -> None:
        # SSE allows CRLF line endings; the trailing CR is part of the line
        # terminator, not the field value.
        if line.endswith("\r"):
            line = line[:-1]
        if not line.strip():
            return
        if line.startswith("event:"):
            # The decoders expect the conventional "event: value" form.  A
            # stream may legally omit the optional space after the colon.
            self._pending_event_lines.append("event: " + line[6:].lstrip())
            return
        if not line.startswith("data:"):
            return

        # SSE permits "data:value" as well as "data: value" (the space is
        # optional).  Normalize to the form the protocol decoders expect.
        data = line[5:]
        if data.startswith(" "):
            data = data[1:]
        if data.strip() == "[DONE]":
            data = "[DONE]"
            if self.target == Protocol.OPENAI_CHAT:
                self._saw_termination = True
                out.append(b"data: [DONE]\n\n")
                self._pending_event_lines = []
                return

        normalized_line = "data: " + data
        event_text = "\n".join(self._pending_event_lines + [normalized_line])
        self._pending_event_lines = []
        if data == "[DONE]":
            # Chat clients terminate with [DONE] themselves; every other
            # target needs the decoder to produce its terminal event.
            self._decode_and_emit("data: [DONE]", out)
        else:
            self._decode_and_emit(event_text, out)

    def _decode_and_emit(self, event_text: str, out: list[bytes]) -> None:
        try:
            ir_events = self._decoder.decode_stream_event(event_text)
        except Exception as exc:
            # A malformed event is skipped rather than aborting the stream,
            # but it must not disappear silently.
            logger.warning(
                "Failed to convert SSE event (%s): %s",
                type(exc).__name__, exc,
            )
            logger.debug("Failed SSE event payload: %r", event_text)
            return
        self._emit_ir_events(ir_events, out)

    def _emit_ir_events(self, ir_events: list[IRStreamEvent], out: list[bytes]) -> None:
        for ir_event in ir_events:
            if ir_event.type == StreamEventType.DONE:
                self._saw_termination = True
            events = self._encoder.encode_stream_event(ir_event, options=self._encode_options)
            for event in events:
                out.extend(_split(self._encode_sse(event), self.chunk_size))

    def _encode_sse(self, event: dict | str) -> str:
        if event == "[DONE]":
            return "data: [DONE]\n\n"
        if self.on_event:
            self.on_event(event)
        prefix = "" if self.target == Protocol.OPENAI_CHAT else f"event: {event['type']}\n"
        return f"{prefix}data: {json.dumps(event)}\n\n"


def _split(encoded: str, chunk_size: int) -> list[bytes]:
    data = encoded.encode()
    if chunk_size <= 0:
        return [data]
    return [data[i:i + chunk_size] for i in range(0, len(data), chunk_size)]


def convert_stream(
    source: Protocol | str,
    target: Protocol | str,
    chunks: Iterable[bytes],
    *,
    chunk_size: int = DEFAULT_CHUNK_SIZE,
    capabilities: ModelCapabilities = DEFAULT_CAPABILITIES,
    on_event: EventHandler | None = None,
) -> Iterator[bytes]:
    """Convert a whole SSE stream, synchronously.

    ``source`` is the protocol the chunks speak, ``target`` the one the caller
    wants. The returned iterator yields bytes ready to write to the client.

    Example::

        for chunk in convert_stream("openai_responses", "anthropic_messages", upstream):
            response_stream.write(chunk)
    """
    codec = StreamCodec(source, target, chunk_size=chunk_size, capabilities=capabilities, on_event=on_event)
    for chunk in chunks:
        yield from codec.feed(chunk)
    yield from codec.finalize()


async def astream(
    source: Protocol | str,
    target: Protocol | str,
    chunks: AsyncIterable[bytes],
    *,
    chunk_size: int = DEFAULT_CHUNK_SIZE,
    capabilities: ModelCapabilities = DEFAULT_CAPABILITIES,
    on_event: EventHandler | None = None,
) -> AsyncIterator[bytes]:
    """Convert an SSE stream that arrives asynchronously.

    The conversion itself is pure CPU work, so it runs inline on the event
    loop; only the upstream read is awaited.
    """
    codec = StreamCodec(source, target, chunk_size=chunk_size, capabilities=capabilities, on_event=on_event)
    async for chunk in chunks:
        for out in codec.feed(chunk):
            yield out
    for out in codec.finalize():
        yield out


def encode_stream_terminator(protocol: Protocol | str) -> bytes:
    """Encode just the protocol's stream-terminating event.

    Useful when an upstream connection dies mid-body: the missing events
    cannot be recovered, but the client still needs a terminator
    (``message_stop`` / ``response.completed`` / ``[DONE]``) so its parser
    closes instead of hanging on a dangling block.
    """
    target = _as_protocol(protocol)
    encoder = _ENCODER_CLASSES[target]()
    events = encoder.encode_stream_event(
        IRStreamEvent(type=StreamEventType.DONE), options={"output_format": "sse"}
    )
    # The gateway has always joined these with newlines; keep that shape so
    # downstream byte comparisons stay identical.
    return "\n".join(events).encode()


async def _lines(chunks: AsyncIterable[bytes]) -> AsyncIterator[bytes]:
    pending = b""
    async for chunk in chunks:
        parts = (pending + chunk).split(b"\n")
        pending = parts.pop()
        for part in parts:
            yield part + b"\n"
    if pending:
        yield pending


async def map_sse(chunks: AsyncIterable[bytes], on_event: EventHandler) -> AsyncIterator[bytes]:
    """Edit JSON data lines without protocol conversion. Keep SSE metadata intact."""
    async for line in _lines(chunks):
        if not line.startswith(b"data:") or line[5:].strip() in (b"", b"[DONE]"):
            yield line
            continue
        event = json.loads(line[5:])
        on_event(event)
        yield b"data: " + json.dumps(event, ensure_ascii=False).encode() + b"\n"
