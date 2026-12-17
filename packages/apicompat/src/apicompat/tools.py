"""Flatten Responses namespaces before protocol conversion loses their children."""
import hashlib
import re


class ToolMap:
    """Keep one map per request for both directions of the round trip."""

    def __init__(self):
        self.originals = {}

    def alias(self, namespace: str, name: str) -> str:
        # Use the same alias across turns, even for names longer than 64 characters.
        prefix = re.sub(r"[^a-zA-Z0-9_-]", "_", f"{namespace}__{name}")
        digest = hashlib.sha256(f"{namespace}\0{name}".encode()).hexdigest()[:12]
        alias = f"{prefix[:50]}__{digest}"
        self.originals[alias] = namespace, name
        return alias

    def flatten(self, body: dict) -> None:
        """Rewrite Responses tools, tool_choice and previous calls in place."""
        tools = []
        for tool in body.get("tools", []):
            if tool.get("type") != "namespace":
                tools.append(tool)
                continue
            for child in tool["tools"]:
                desc = [tool.get("description"), child.get("description")]
                tools.append({**child, "name": self.alias(tool["name"], child["name"]),
                              "description": "\n".join(filter(None, desc))})
        if tools:
            names = [t["name"] for t in tools if "name" in t]
            if len(set(names)) != len(names):
                raise ValueError("duplicate tool name after namespace expansion")
            body["tools"] = tools

        choice = body.get("tool_choice")
        if isinstance(choice, dict):
            for item in choice.get("tools", [choice]):
                self._rename(item)
        history = body.get("input")
        if isinstance(history, list):
            for item in history:
                if item.get("type") == "function_call":
                    self._rename(item)

    def _rename(self, item):
        if item.get("namespace"):
            item["name"] = self.alias(item.pop("namespace"), item["name"])

    def restore(self, item: dict) -> None:
        if item.get("type") == "function_call" and item.get("name") in self.originals:
            item["namespace"], item["name"] = self.originals[item["name"]]

    def restore_response(self, response: dict) -> None:
        for item in response.get("output", []):
            self.restore(item)

    def restore_event(self, event: dict) -> None:
        # The final snapshot repeats the items sent during streaming.
        if "item" in event:
            self.restore(event["item"])
        if "response" in event:
            self.restore_response(event["response"])
