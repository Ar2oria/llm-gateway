"""Protocol features selected by the caller. No model catalog or file access."""
from dataclasses import dataclass, field
from typing import Literal


@dataclass(frozen=True)
class ModelCapabilities:
    """Reusable across requests. Keep per-request tool aliases in a separate ToolMap."""

    thinking_mode: Literal["enabled", "adaptive"] | None = None
    none_mode: Literal["disabled", "adaptive", "between_tools"] | None = None
    supports_effort: bool = True
    effort_map: dict[str, str] = field(default_factory=dict)
    thinking_budget: dict[str, int] = field(default_factory=dict)
    require_signed_thinking: bool = False
    preserve_thinking: bool = True
    supports_sampling: bool = True


DEFAULT_CAPABILITIES = ModelCapabilities()
