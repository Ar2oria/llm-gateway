"""Run with Python 3.11+ after installing apicompat. No network required."""
from apicompat import ModelCapabilities, ToolMap, convert_request, convert_response

# Reuse this description for a model. Create a new ToolMap for every request.
model = ModelCapabilities(thinking_mode="adaptive", effort_map={"xhigh": "max"})
names = ToolMap()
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
names.flatten(request)
body = convert_request("openai_responses", "anthropic_messages", request, capabilities=model)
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
result = convert_response("anthropic_messages", "openai_responses", reply, capabilities=model)
names.restore_response(result)
call = result["output"][0]
assert (call["namespace"], call["name"]) == ("weather", "check")
print("Client tool call:", call)
