"""Request-local adapters for structured output and Responses summaries."""
from apicompat import Protocol

from .reasoning import ReasoningSummary, add_summaries
from .structured import StructuredOutput


class ResponseAdapter:
    def __init__(self, *, structured: bool = True, mirror: bool = False):
        self.structured = structured
        self.reasoning = ReasoningSummary() if mirror else None
        self.output: StructuredOutput | None = None

    def prepare(self, body: dict, source: Protocol) -> None:
        """Preserve JSON mode through protocol conversion."""
        if not self.structured or source != Protocol.OPENAI_RESPONSES:
            return
        # Anthropic conversion preserves json_schema but drops json_object.
        text = body.get("text") or {}
        if (text.get("format") or {}).get("type") == "json_object":
            text["format"] = {"type": "json_schema", "schema": {"type": "object"}}

    def finalize(self, body: dict, upstream: Protocol) -> None:
        """Adapt the final upstream fields after prompt templates."""
        if not self.structured:
            return
        if upstream == Protocol.ANTHROPIC_MESSAGES:
            config_key, prompt_key = "output_config", "system"
        else:
            config_key, prompt_key = "text", "instructions"

        config = body.get(config_key) or {}
        fmt = body.get("output_format") or config.get("format")
        if not fmt or fmt.get("type") not in ("json_schema", "json_object"):
            return

        schema = fmt.get("schema") if fmt["type"] == "json_schema" else {"type": "object"}
        self.output = StructuredOutput(schema)
        body.pop("output_format", None)
        config.pop("format", None)
        if not config:
            body.pop(config_key, None)
        self.output.append_instructions(body, prompt_key)

    def on_response(self, response: dict) -> None:
        if self.reasoning:
            add_summaries(response)
        if self.output:
            self.output.read_response(response)
            self.output.validate()

    def on_event(self, event: dict) -> None:
        if self.output:
            self.output.read_event(event)
