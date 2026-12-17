"""One client request and its upstream reply share a conversion context."""
from __future__ import annotations

import json
from collections.abc import AsyncIterable, AsyncIterator

from .capabilities import DEFAULT_CAPABILITIES, ModelCapabilities
from .converters import convert_request, convert_response
from .protocol import Protocol
from .stream import EventHandler, astream, encode_stream_terminator, map_sse
from .thinking import fill_thinking_budget
from .tools import ToolMap


def _check_output(response: dict) -> None:
    """Codex needs a visible answer or a tool call before a turn can succeed."""
    if response["status"] != "completed":
        return
    for item in response["output"]:
        if item["type"] == "function_call":
            return
        if any(part.get("text", "").strip() for part in item.get("content", [])):
            return
    response["status"] = "failed"
    response["error"] = {"code": "server_error", "message": "Upstream returned no answer or tool call."}


class Conversion:
    """Create once per request. Same-protocol payloads bypass IR conversion."""

    def __init__(self, client: Protocol | str, upstream: Protocol | str, *,
                 capabilities: ModelCapabilities = DEFAULT_CAPABILITIES):
        self.client = Protocol(client)
        self.upstream = Protocol(upstream)
        self._caps = capabilities
        self._tools = ToolMap()
        self._terminal = False
        self._created = {}
        self._sequence = 0

    @property
    def needs_response(self) -> bool:
        return self.client != self.upstream or bool(self._tools.originals)

    def request(self, body: dict) -> dict:
        """May edit native fields and namespace aliases in place."""
        if (self._caps.flatten_tools and self.client == Protocol.OPENAI_RESPONSES
                and self.upstream != Protocol.OPENAI_CHAT):
            self._tools.flatten(body)
        if self.client != self.upstream:
            body = convert_request(self.client, self.upstream, body, capabilities=self._caps)
        if self._caps.default_limit_all_protocols:
            if self.upstream == Protocol.OPENAI_RESPONSES:
                body.setdefault("max_output_tokens", self._caps.default_max_tokens)
            elif self.upstream == Protocol.ANTHROPIC_MESSAGES:
                body.setdefault("max_tokens", self._caps.default_max_tokens)
            elif "max_tokens" not in body:
                body.setdefault("max_completion_tokens", self._caps.default_max_tokens)
        if self.client == self.upstream == Protocol.ANTHROPIC_MESSAGES and self._caps.fill_native_budget:
            fill_thinking_budget(body, self._caps)
        return body

    def response(self, body: dict) -> dict:
        # Error envelopes have no output to decode. Preserve the original cause.
        error = body.get("error")
        if isinstance(error, dict) and "output" not in body and "choices" not in body:
            if self.client == Protocol.ANTHROPIC_MESSAGES:
                return {"type": "error", "error": {
                    "type": error.get("type", "api_error"), "message": error.get("message", ""),
                }}
            return body
        if self.client != self.upstream:
            body = convert_response(self.upstream, self.client, body, capabilities=self._caps)
            if self.client == Protocol.OPENAI_RESPONSES:
                _check_output(body)
        if self._tools.originals:
            self._tools.restore_response(body)
        return body

    def _observe(self, event: dict) -> None:
        kind = event.get("type")
        self._sequence = event.get("sequence_number", self._sequence) + 1
        if kind == "response.created":
            self._created = event["response"]
        if kind in ("response.completed", "response.incomplete", "response.failed", "error"):
            self._terminal = True
        if kind == "response.completed":
            response = event["response"]
            _check_output(response)
            if response["status"] == "failed":
                event["type"] = "response.failed"

    async def astream(self, chunks: AsyncIterable[bytes], *,
                      on_event: EventHandler | None = None) -> AsyncIterator[bytes]:
        """Restore aliases before the caller observes client events."""
        converted_responses = self.client == Protocol.OPENAI_RESPONSES and self.client != self.upstream

        def handle(event: dict) -> None:
            if converted_responses:
                self._observe(event)
            if self._tools.originals:
                self._tools.restore_event(event)
            if on_event:
                on_event(event)

        if self.client != self.upstream:
            chunks = astream(self.upstream, self.client, chunks, capabilities=self._caps, on_event=handle)
        elif self.needs_response or on_event:
            chunks = map_sse(chunks, handle)
        async for chunk in chunks:
            yield chunk
        if converted_responses and not self._terminal:
            yield self.interrupted()

    def interrupted(self) -> bytes:
        """End a converted stream after a transport error without claiming success."""
        if self._terminal or self.client == self.upstream:
            return b""
        self._terminal = True
        if self.client != Protocol.OPENAI_RESPONSES:
            return encode_stream_terminator(self.client)
        response = {**self._created, "status": "failed", "output": [],
                    "error": {"code": "server_error", "message": "Upstream stream interrupted."}}
        event = {"type": "response.failed", "sequence_number": self._sequence, "response": response}
        return f"event: response.failed\ndata: {json.dumps(event)}\n\n".encode()
