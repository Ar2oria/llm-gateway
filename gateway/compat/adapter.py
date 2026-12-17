"""Request-local state for tool aliases and structured output."""
from apicompat import Protocol, ToolMap

from .rules import Capabilities
from .structured import StructuredOutput


class ResponseAdapter:
    def __init__(self, caps: Capabilities):
        self.caps = caps
        self.tools = ToolMap()
        self.output: StructuredOutput | None = None

    def prepare(self, body: dict, source: Protocol) -> None:
        """Expand namespaces before conversion discards their children."""
        if source != Protocol.OPENAI_RESPONSES:
            return
        if self.caps.flatten_tools:
            self.tools.flatten(body)
        if self.caps.structured_output != "prompt":
            return
        # Anthropic conversion preserves json_schema but drops json_object.
        text = body.get("text") or {}
        if (text.get("format") or {}).get("type") == "json_object":
            text["format"] = {"type": "json_schema", "schema": {"type": "object"}}

    def finalize(self, body: dict, upstream: Protocol) -> None:
        """Adapt the final upstream fields after prompt templates and extra_body."""
        if self.caps.structured_output != "prompt":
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

    @property
    def needs_restore(self) -> bool:
        return bool(self.tools.originals) or self.output is not None

    def on_response(self, response: dict) -> None:
        self.tools.restore_response(response)
        if self.output:
            self.output.read_response(response)
            self.output.validate()

    def on_event(self, event: dict) -> None:
        self.tools.restore_event(event)
        if self.output:
            self.output.read_event(event)
