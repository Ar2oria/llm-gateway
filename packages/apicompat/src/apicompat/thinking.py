"""Translate reasoning effort into Anthropic Messages fields."""
from .capabilities import DEFAULT_CAPABILITIES, ModelCapabilities

DEFAULT_BUDGET = {"medium": 4096, "high": 8192, "xhigh": 16384, "max": 16384}


def encode_thinking(body: dict, effort: str, caps: ModelCapabilities) -> None:
    """Keep the original effort until the final token limit is known."""
    if effort == "none" and caps.none_mode:
        body["thinking"] = {"type": caps.none_mode}
        if caps.none_mode != "disabled":
            body["output_config"] = {"effort": "low"}
        return

    body["output_config"] = {"effort": effort}
    if effort != "none" and (caps.thinking_mode == "adaptive" or effort != "low"):
        body["thinking"] = {"type": caps.thinking_mode or "enabled"}


def fill_thinking_budget(
    body: dict,
    capabilities: ModelCapabilities = DEFAULT_CAPABILITIES,
    *,
    generated_effort: bool = False,
) -> None:
    """Apply effort rules and fill a missing manual budget after max_tokens is final."""
    config = body.get("output_config") or {}
    effort = config.get("effort")
    if generated_effort and effort:
        if capabilities.supports_effort:
            config["effort"] = capabilities.effort_map.get(effort, effort)
        else:
            config.pop("effort")
            if not config:
                body.pop("output_config")

    thinking = body.get("thinking") or {}
    if thinking.get("type") != "enabled" or "budget_tokens" in thinking:
        return
    budgets = capabilities.thinking_budget
    desired = budgets.get(effort, DEFAULT_BUDGET.get(effort, 4096))
    limit = body.get("max_tokens", 0)
    # With a small explicit limit, split it evenly instead of disabling
    # reasoning just because the preferred reply reserve exceeds the limit.
    reserve = max(1, min(capabilities.reply_reserve, limit // 2))
    budget = min(desired, limit - reserve)
    if budget < 1024:
        del body["thinking"]
    else:
        body["thinking"] = {**thinking, "budget_tokens": budget}
