"""Gateway-only adapters for requests that need response state."""
from apicompat import Protocol

from .rules import Capabilities
from .adapter import ResponseAdapter


def for_model(caps: Capabilities, upstream: Protocol) -> ResponseAdapter | None:
    if upstream != Protocol.OPENAI_CHAT and caps.structured_output == "prompt":
        return ResponseAdapter()
    return None
