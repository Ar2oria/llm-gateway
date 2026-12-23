"""Gateway-only adapters for requests that need response state."""
from apicompat import Protocol

from .rules import Capabilities
from .adapter import ResponseAdapter


def for_model(caps: Capabilities, upstream: Protocol, source: Protocol, body: dict) -> ResponseAdapter | None:
    structured = upstream != Protocol.OPENAI_CHAT and caps.structured_output == "prompt"
    reasoning = body.get("reasoning")
    disabled = isinstance(reasoning, dict) and reasoning.get("summary") == "none"
    mirror = caps.reasoning_summary and source == upstream == Protocol.OPENAI_RESPONSES and not disabled
    if structured or mirror:
        return ResponseAdapter(structured=structured, mirror=mirror)
    return None
