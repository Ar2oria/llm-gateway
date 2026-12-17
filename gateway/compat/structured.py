"""Prompt for JSON when an upstream cannot enforce a schema, then check the reply."""
import json

from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError
from referencing import Registry
from referencing.exceptions import Unresolvable


class StructuredOutput:
    """Collect final text only. A tool call is an intermediate turn."""

    def __init__(self, schema):
        try:
            Draft202012Validator.check_schema(schema)
        except SchemaError as exc:
            raise ValueError("invalid output JSON Schema") from exc
        # Never fetch a client-supplied remote $ref.
        self.validator = Draft202012Validator(schema, registry=Registry())
        self.text = []
        self.tool_call = False

    def append_instructions(self, body: dict, key: str) -> None:
        prompt = ("Use tools only if necessary. For your final answer return only JSON matching this schema. "
                  "No Markdown or explanation.\n" + json.dumps(self.validator.schema, ensure_ascii=False))
        system = body.get(key) or ""
        if isinstance(system, list):
            body[key] = [*system, {"type": "text", "text": prompt}]
        else:
            body[key] = f"{system}\n\n{prompt}".strip()

    def _check_tool(self, item):
        if item.get("type") in ("tool_use", "function_call", "custom_tool_call"):
            self.tool_call = True

    def read_response(self, data: dict) -> None:
        for item in data.get("output", []):
            self._check_tool(item)
            if item.get("type") == "message":
                self.text.extend(c["text"] for c in item["content"] if c["type"] == "output_text")
        for block in data.get("content", []):
            self._check_tool(block)
            if block.get("type") == "text":
                self.text.append(block["text"])
        for choice in data.get("choices", []):
            message = choice["message"]
            if message.get("tool_calls"):
                self.tool_call = True
            self.text.append(message.get("content") or "")

    def read_event(self, event: dict) -> None:
        kind = event.get("type")
        if kind in ("response.output_item.added", "response.output_item.done"):
            self._check_tool(event["item"])
        elif kind == "content_block_start":
            self._check_tool(event["content_block"])
        elif kind in ("response.completed", "response.incomplete", "response.failed"):
            # The terminal snapshot repeats the text already sent in deltas.
            if self.text:
                for item in event["response"].get("output", []):
                    self._check_tool(item)
            else:
                self.read_response(event["response"])
        elif kind == "response.output_text.delta":
            self.text.append(event["delta"])
        elif kind == "content_block_delta" and event["delta"]["type"] == "text_delta":
            self.text.append(event["delta"]["text"])
        elif event.get("choices"):
            delta = event["choices"][0].get("delta", {})
            if delta.get("tool_calls"):
                self.tool_call = True
            self.text.append(delta.get("content") or "")

    def validate(self) -> None:
        if self.tool_call:
            return
        try:
            if self.validator.is_valid(json.loads("".join(self.text))):
                return
        except (json.JSONDecodeError, Unresolvable):
            pass
        raise ValueError("Upstream output failed JSON Schema validation")
