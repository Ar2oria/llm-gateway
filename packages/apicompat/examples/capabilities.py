"""Run with Python 3.11+ after installing apicompat. No network required."""
from apicompat import Conversion, ModelCapabilities

# Reuse this description for a model. Create a new Conversion for every request.
model = ModelCapabilities(thinking_mode="adaptive", effort_map={"xhigh": "max"}, flatten_tools=True)
session = Conversion("openai_responses", "anthropic_messages", capabilities=model)
request = {
    "model": "my-model",
    "input": "Check the weather",
    "reasoning": {"effort": "xhigh"},
    "tools": [{
        "type": "namespace",
        "name": "weather",
        "tools": [{"type": "function", "name": "check", "parameters": {"type": "object"}}],
    }],
}
body = session.request(request)
assert body["thinking"] == {"type": "adaptive"}
assert body["output_config"]["effort"] == "max"
print("Upstream request:", body)

# Simulate the provider returning a call to the flattened tool.
reply = {
    "type": "message",
    "role": "assistant",
    "id": "msg_1",
    "model": "my-model",
    "content": [{"type": "tool_use", "id": "toolu_1", "name": body["tools"][0]["name"], "input": {}}],
    "stop_reason": "tool_use",
}
result = session.response(reply)
call = result["output"][0]
assert (call["namespace"], call["name"]) == ("weather", "check")
print("Client tool call:", call)
