import gzip
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from gateway.app import build_app
from gateway.config import EndpointConfig, GatewayConfig


def client(handler, protocol="openai_responses", profile="commandcode"):
    endpoint = EndpointConfig("m", "https://example.org", protocol=protocol,
                              compatibility=profile, system_prompt="persona")
    config = GatewayConfig("localhost", 8080, "k", [endpoint])
    upstream = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return TestClient(build_app(config, client=upstream))


def namespace(name):
    return {"type": "namespace", "name": name, "description": "group",
            "tools": [{"type": "function", "name": "js", "description": "run",
                       "parameters": {"type": "object"}}]}


def sse(*events):
    raw = "".join(f"data: {json.dumps(event)}\r\n\r\n" for event in events)
    data = gzip.compress(raw.encode())

    class Split(httpx.AsyncByteStream):
        async def __aiter__(self):
            for i in range(0, len(data), 7):
                yield data[i:i + 7]

    return httpx.Response(200, headers={"content-type": "text/event-stream",
                                       "content-encoding": "gzip"}, stream=Split())


def test_parallel_tool_names_history_and_stream():
    long_name = "x" * 72
    tools = [namespace(long_name), namespace(long_name + "2")]
    call = {"type": "function_call", "name": "js", "namespace": long_name,
            "call_id": "call1", "arguments": "{}"}

    def handler(request):
        body = json.loads(request.content)
        first, second = body["tools"]
        assert len(first["name"]) <= 64 and first["name"] != second["name"]
        assert first["description"] == "group\nrun"
        assert body["input"][0]["name"] == body["tool_choice"]["name"] == first["name"]
        assert "namespace" not in body["input"][0]
        assert body["input"][1]["output"] == "js"
        item = body["input"][0]
        other = dict(item, name=second["name"], call_id="call2")
        return sse({"type": "response.output_item.added", "item": item},
                   {"type": "response.output_item.done", "item": other},
                   {"type": "response.completed", "response": {"output": [item, other]}})

    with client(handler) as c:
        r = c.post("/v1/responses", json={"model": "m", "stream": True, "tools": tools,
                   "input": [call, {"type": "function_call_output", "call_id": "call1", "output": "js"}],
                   "tool_choice": {"type": "function", "namespace": long_name, "name": "js"}})
    assert "content-encoding" not in r.headers
    a, b, end = [json.loads(line[5:]) for line in r.text.splitlines() if line]
    assert a["item"] == call
    assert b["item"] == dict(call, namespace=long_name + "2", call_id="call2")
    assert end["response"]["output"] == [a["item"], b["item"]]


def test_anthropic_round_trip():
    def handler(request):
        body = json.loads(request.content)
        assert body["thinking"]["budget_tokens"] == 32000 - 8192
        assert body["tools"][0]["input_schema"]["type"] == "object"
        return httpx.Response(200, json={"type": "message", "id": "msg", "model": "m",
            "role": "assistant", "stop_reason": "tool_use", "content": [
                {"type": "tool_use", "name": body["tools"][0]["name"], "id": "xyz", "input": {}}]})

    with client(handler, "anthropic_messages") as c:
        r = c.post("/v1/responses", json={"model": "m", "input": "hi", "tools": [namespace("node")],
                   "reasoning": {"effort": "max"}, "max_output_tokens": 32000})
    item = r.json()["output"][0]
    assert (item["namespace"], item["name"]) == ("node", "js")


@pytest.mark.parametrize("stream", [True, False])
@pytest.mark.parametrize("text,status", [('{"ok":true}', 200), ('{}', 502), ("oops", 502)])
def test_schema(stream, text, status):
    def handler(request):
        body = json.loads(request.content)
        assert body["instructions"].startswith("keep me")
        assert "required" in body["instructions"]
        assert body["text"] == {"verbosity": "low"}
        if stream:
            return sse({"type": "response.output_text.delta", "delta": text},
                       {"type": "response.completed", "response": {"output": []}})
        return httpx.Response(200, json={"output": [{"type": "message", "content": [
            {"type": "output_text", "text": text}]}]})

    fmt = {"type": "json_schema", "schema": {"type": "object", "required": ["ok"]}}
    with client(handler) as c:
        r = c.post("/v1/responses", json={"model": "m", "input": "hi", "instructions": "keep me",
                   "stream": stream, "text": {"format": fmt, "verbosity": "low"}})
    assert r.status_code == status
    if status == 502:
        assert "JSON Schema" in r.json()["error"]["message"]


def test_plain_json_survives_anthropic_conversion():
    def handler(request):
        body = json.loads(request.content)
        assert "output_format" not in body and "persona" not in str(body["system"])
        assert "JSON" in str(body["system"])
        return httpx.Response(200, json={"type": "message", "id": "msg", "model": "m",
            "role": "assistant", "stop_reason": "end_turn",
            "content": [{"type": "text", "text": "[]"}]})

    with client(handler, "anthropic_messages") as c:
        r = c.post("/v1/responses", json={"model": "m", "input": "hi",
                   "text": {"format": {"type": "json_object"}}})
    assert r.status_code == 502


def test_error_passthrough_with_schema():
    def handler(request):
        return httpx.Response(400, json={"error": {"type": "invalid_request_error", "param": "tools"}})

    with client(handler) as c:
        r = c.post("/v1/responses", json={"model": "m", "input": "hi",
                   "text": {"format": {"type": "json_object"}}})
    assert r.status_code == 400
    assert r.json()["error"]["param"] == "tools"


def test_anthropic_stream_restores_names_before_sending_to_responses_client():
    def handler(request):
        name = json.loads(request.content)["tools"][0]["name"]
        assert name != "js"
        return sse(
            {"type": "message_start", "message": {"id": "msg", "model": "m", "usage": {}}},
            {"type": "content_block_start", "index": 0,
             "content_block": {"type": "tool_use", "name": name, "id": "xyz", "input": {}}},
            {"type": "content_block_delta", "index": 0,
             "delta": {"type": "input_json_delta", "partial_json": "{}"}},
            {"type": "content_block_stop", "index": 0},
            {"type": "message_delta", "delta": {"stop_reason": "tool_use"}, "usage": {}},
            {"type": "message_stop"},
        )

    with client(handler, "anthropic_messages") as c:
        r = c.post("/v1/responses", json={"model": "m", "input": "hi", "stream": True,
                   "tools": [namespace("browser")]})
    events = [json.loads(line[5:]) for line in r.text.splitlines() if line.startswith("data:")]
    calls = [e["item"] for e in events if "item" in e]
    calls.extend(events[-1]["response"]["output"])
    assert len(calls) == 3
    for call in calls:
        assert (call["namespace"], call["name"], call["call_id"]) == ("browser", "js", "xyz")


def test_disabled_profile_preserves_tool_and_stream_bytes():
    wire = b': ping\r\ndata:{"type":"test","custom":1}\r\n\r\ndata: [DONE]\r\n\r\n'

    def handler(request):
        assert json.loads(request.content)["tools"] == [namespace("node")]
        return httpx.Response(200, headers={"content-type": "text/event-stream"},
                              stream=httpx.ByteStream(wire))

    with client(handler, profile=None) as c:
        r = c.post("/v1/responses", json={"model": "m", "input": "hi", "stream": True,
                   "tools": [namespace("node")]})
    assert r.content == wire
