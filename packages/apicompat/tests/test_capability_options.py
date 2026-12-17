"""Only public SDK calls. These run outside the gateway workspace too."""
import json

from apicompat import ModelCapabilities, convert_request, convert_response, convert_stream

A = "anthropic_messages"
R = "openai_responses"


def test_same_model_can_use_two_different_modes():
    payload = {"model": "example", "input": "hello", "reasoning": {"effort": "high"}}
    adaptive = ModelCapabilities(thinking_mode="adaptive", effort_map={"high": "max"})
    manual = ModelCapabilities(thinking_mode="enabled", supports_effort=False,
                               thinking_budget={"high": 2048})
    first = convert_request(R, A, payload, capabilities=adaptive)
    second = convert_request(R, A, payload, capabilities=manual)
    assert first["thinking"] == {"type": "adaptive"}
    assert first["output_config"] == {"effort": "max"}
    assert second["thinking"] == {"type": "enabled", "budget_tokens": 2048}
    assert "output_config" not in second


def test_sampling_is_an_explicit_option():
    data = {"model": "any", "messages": [{"role": "user", "content": "hello"}],
            "temperature": 0.7, "top_p": 0.8}
    assert convert_request(A, R, data)["temperature"] == 0.7
    result = convert_request(A, R, data, capabilities=ModelCapabilities(supports_sampling=False))
    assert "temperature" not in result and "top_p" not in result


def test_preserve_thinking_controls_buffered_and_streaming_output():
    block = {"type": "thinking", "thinking": "example", "signature": "signed"}
    response = {"model": "any", "type": "message", "content": [block]}
    events = [
        {"type": "message_start", "message": response},
        {"type": "content_block_start", "index": 0, "content_block": block},
        {"type": "content_block_stop", "index": 0},
        {"type": "message_stop"},
    ]
    wire = [("data: " + json.dumps(e) + "\n\n").encode() for e in events]
    for enabled in [False, True]:
        caps = ModelCapabilities(preserve_thinking=enabled)
        result = convert_response(A, R, response, capabilities=caps)
        assert ("encrypted_content" in result["output"][0]) == enabled
        stream = b"".join(convert_stream(A, R, wire, capabilities=caps))
        assert (b"encrypted_content" in stream) == enabled
