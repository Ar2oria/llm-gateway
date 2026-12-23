"""Check the exact Messages request leaving the gateway, including replay."""
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from gateway.app import build_app
from gateway.config import EndpointConfig, GatewayConfig

A = "anthropic_messages"


def gateway(model, sent, *, profile=None, reply=None, base_url="https://example.org", protocol=A):
    def handle(request):
        sent.append(json.loads(request.content))
        if reply and len(sent) == 1:
            return reply
        return httpx.Response(200, json={"type": "message", "id": "msg", "model": model,
            "role": "assistant", "content": [{"type": "text", "text": "OK"}]})

    ep = EndpointConfig("my-alias", base_url, upstream_model=model,
                        protocol=protocol, compatibility=profile)
    cfg = GatewayConfig("localhost", 8080, "k", [ep])
    return TestClient(build_app(cfg, client=httpx.AsyncClient(transport=httpx.MockTransport(handle))))


@pytest.mark.parametrize("model,effort,mode,level", [
    ("claude-sonnet-4-6", "xhigh", "adaptive", "max"),
    ("claude-opus-4-7", "high", "adaptive", "high"),
    ("anthropic/claude-opus-4.8", "max", "adaptive", "max"),
    ("claude-sonnet-5-5", "max", "adaptive", "max"),
    ("claude-sonnet-4-6", "none", "disabled", None),
    ("claude-sonnet-5-5", "none", "between_tools", "low"),
    ("claude-opus-5-5", "none", "adaptive", "low"),
])
@pytest.mark.parametrize("profile", [None, "commandcode"])
def test_upstream_model_controls_thinking(model, effort, mode, level, profile):
    sent = []
    with gateway(model, sent, profile=profile) as c:
        r = c.post("/v1/responses", json={"model": "my-alias", "input": "hi",
                                         "reasoning": {"effort": effort}})
    assert r.status_code == 200
    assert sent[0]["model"] == model
    assert sent[0]["thinking"] == {"type": mode}
    assert sent[0].get("output_config", {}).get("effort") == level


def test_manual_budget_uses_final_max_tokens_without_profile():
    sent = []
    with gateway("claude-sonnet-4-5", sent) as c:
        c.post("/v1/chat/completions", json={"model": "my-alias", "reasoning_effort": "high", "max_tokens": 32000,
               "messages": [{"role": "user", "content": "hi"}]})
    assert sent[0]["thinking"] == {"type": "enabled", "budget_tokens": 8192}
    assert "output_config" not in sent[0]


def test_native_request_keeps_explicit_budget():
    sent = []
    manual = {"type": "enabled", "budget_tokens": 2048}
    with gateway("claude-sonnet-4-6", sent, profile="commandcode") as c:
        c.post("/v1/messages", json={"model": "my-alias", "thinking": manual, "max_tokens": 4096,
               "messages": [{"role": "user", "content": "hi"}]})
    assert sent[0]["thinking"] == manual


@pytest.mark.parametrize("stream", [False, True])
def test_signed_tool_turn_survives_alias(stream):
    sent = []
    blocks = [
        {"type": "thinking", "thinking": "think", "signature": "signed"},
        {"type": "redacted_thinking", "data": "opaque"},
        {"type": "text", "text": "calling"},
        {"type": "tool_use", "name": "lookup", "id": "toolu_1", "input": {}},
    ]
    msg = {"type": "message", "role": "assistant", "id": "msg", "model": "claude-sonnet-4-6"}
    if stream:
        events = [{"type": "message_start", "message": msg}]
        for i, block in enumerate(blocks):
            start = block if i in (1, 3) else {"type": block["type"]}
            events.append({"type": "content_block_start", "index": i, "content_block": start})
            if i == 0:
                for key, value in [("thinking", "think"), ("signature", "sig"), ("signature", "ned")]:
                    events.append({"type": "content_block_delta", "index": i,
                                   "delta": {"type": key + "_delta", key: value}})
            if i == 2:
                events.append({"type": "content_block_delta", "index": i,
                               "delta": {"type": "text_delta", "text": "calling"}})
            events.append({"type": "content_block_stop", "index": i})
        events.append({"type": "message_stop"})
        raw = "".join(f"data: {json.dumps(e)}\n\n" for e in events)
        reply = httpx.Response(200, headers={"content-type": "text/event-stream"},
                               stream=httpx.ByteStream(raw.encode()))
    else:
        reply = httpx.Response(200, json={**msg, "content": blocks, "stop_reason": "tool_use"})
    user = {"role": "user", "content": "hi"}
    with gateway(msg["model"], sent, reply=reply) as c:
        r = c.post("/v1/responses", json={"model": "my-alias", "input": [user], "stream": stream})
        if stream:
            events = [json.loads(line[5:]) for line in r.text.splitlines() if line.startswith("data:")]
            out = events[-1]["response"]["output"]
        else:
            out = r.json()["output"]
        result = {"type": "function_call_output", "call_id": "toolu_1", "output": "ok"}
        c.post("/v1/responses", json={"model": "my-alias", "input": [user, *out, result]})
    assert sent[1]["messages"][1]["content"] == blocks


def test_unsigned_summary_is_not_replayed_as_a_claude_signature():
    sent = []
    history = [
        {"role": "user", "content": "hi"},
        {"type": "reasoning", "summary": [{"type": "summary_text", "text": "unsigned"}]},
        {"type": "function_call", "name": "lookup", "arguments": "{}", "call_id": "call_1"},
        {"type": "function_call_output", "call_id": "call_1", "output": "ok"},
    ]
    with gateway("claude-opus-4-7", sent) as c:
        c.post("/v1/responses", json={"model": "my-alias", "input": history})
    blocks = sent[0]["messages"][1]["content"]
    assert [b["type"] for b in blocks] == ["tool_use"]


def test_non_claude_messages_provider_with_no_profile():
    sent = []
    with gateway("deepseek-v4.1-flash", sent) as c:
        c.post("/v1/responses", json={"model": "my-alias", "input": "hi",
                                     "max_output_tokens": 32000, "reasoning": {"effort": "max"}})
    assert sent[0]["thinking"] == {"type": "enabled", "budget_tokens": 32000 - 8192}
    assert sent[0]["output_config"] == {"effort": "max"}


@pytest.mark.parametrize("limit,expected", [(None, 131072), (20000, 20000)])
def test_sankuai_deepseek_codex_output_limit(limit, expected):
    sent = []
    body = {"model": "my-alias", "input": "hi", "stream": True,
            "reasoning": {"effort": "max", "summary": "detailed"}}
    if limit is not None:
        body["max_output_tokens"] = limit
    with gateway("deepseek-v4.1-flash", sent, base_url="https://mcli.sankuai.com") as c:
        assert c.post("/v1/responses", json=body).status_code == 200
    assert sent[0]["max_tokens"] == expected
    assert sent[0]["thinking"]["budget_tokens"] == min(65536, expected - 8192)
    assert sent[0]["output_config"]["effort"] == "max"


@pytest.mark.parametrize("model,default_limit,xhigh_budget", [
    ("gemini-4-neon", 65536, 16384),
    ("deepseek-v4.1-flash", 131072, 32768),
    ("provider/DeepSeek-R1", 131072, 32768),
])
@pytest.mark.parametrize("limit,reserve", [
    (None, 8192), (4096, 2048), (20000, 8192), (32000, 8192),
])
def test_model_reserves_answer_tokens(model, default_limit, xhigh_budget, limit, reserve):
    sent = []
    body = {"model": "my-alias", "input": "hi", "stream": True,
            "reasoning": {"effort": "xhigh", "summary": "detailed"}}
    if limit:
        body["max_output_tokens"] = limit
    with gateway(model, sent) as c:
        assert c.post("/v1/responses", json=body).status_code == 200
    total = sent[0]["max_tokens"]
    assert total == (limit or default_limit)
    budget = sent[0]["thinking"]["budget_tokens"]
    assert budget == min(xhigh_budget, total - reserve)
    assert total - budget >= reserve


@pytest.mark.parametrize("ending", ["inline", "missing_stop", "empty", "max_tokens", "disconnect", "eof"])
def test_neon_stream_after_thinking(ending):
    events = [
        {"type": "message_start", "message": {"id": "msg", "model": "gemini-4-neon"}},
        {"type": "content_block_start", "index": 0, "content_block": {"type": "thinking"}},
        {"type": "content_block_delta", "index": 0,
         "delta": {"type": "thinking_delta", "thinking": "x" * 20000}},
        {"type": "content_block_stop", "index": 0},
    ]
    if ending == "inline":
        events.extend([
            {"type": "content_block_start", "index": 1, "content_block": {"type": "text", "text": "结果"}},
            {"type": "content_block_stop", "index": 1},
        ])
    if ending == "missing_stop":
        events.extend([
            {"type": "content_block_start", "index": 1, "content_block": {"type": "text"}},
            {"type": "content_block_delta", "index": 1, "delta": {"type": "text_delta", "text": "结果"}},
        ])
    if ending not in ("disconnect", "eof"):
        reason = "max_tokens" if ending == "max_tokens" else "end_turn"
        events.extend([{"type": "message_delta", "delta": {"stop_reason": reason}, "usage": {"output_tokens": 5000}},
                       {"type": "message_stop"}])

    class Stream(httpx.AsyncByteStream):
        async def __aiter__(self):
            for event in events:
                yield f"data: {json.dumps(event)}\n\n".encode()
            if ending == "disconnect":
                raise httpx.ReadError("connection lost")

    reply = httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=Stream())
    with gateway("gemini-4-neon", [], reply=reply) as c:
        r = c.post("/v1/responses", json={"model": "my-alias", "input": "hi", "stream": True,
                                          "reasoning": {"effort": "xhigh"}})
    output = [json.loads(line[5:]) for line in r.text.splitlines() if line.startswith("data:")]
    if ending in ("empty", "disconnect", "eof"):
        assert output[-1]["type"] == "response.failed"
        assert output[-1]["response"]["error"]["message"]
        assert "response.completed" not in r.text
    elif ending == "max_tokens":
        assert output[-1]["type"] == "response.incomplete"
    else:
        assert [e["delta"] for e in output if e["type"] == "response.output_text.delta"] == ["结果"]
        assert output[-1]["response"]["output"][-1]["content"][0]["text"] == "结果"


def test_neon_buffered_reasoning_only_is_not_success():
    reply = httpx.Response(200, json={"type": "message", "model": "gemini-4-neon",
        "content": [{"type": "thinking", "thinking": "private"}], "stop_reason": "end_turn"})
    with gateway("gemini-4-neon", [], reply=reply) as c:
        r = c.post("/v1/responses", json={"model": "my-alias", "input": "hi"})
    assert r.json()["status"] == "failed"
    assert "private" not in r.json()["error"]["message"]


@pytest.mark.parametrize("path,key", [
    ("/v1/responses", "max_output_tokens"),
    ("/v1/chat/completions", "max_completion_tokens"),
    ("/v1/messages", "max_tokens"),
])
@pytest.mark.parametrize("model,expected", [("deepseek/deepseek-v4.1-flash", 131072), ("other", 65536)])
def test_native_output_limit(path, key, model, expected):
    sent = []
    with gateway(model, sent, protocol=None) as c:
        for extra in ({}, {key: 4096}):
            c.post(path, json={"model": "my-alias", **extra})
        if key == "max_completion_tokens":
            c.post(path, json={"model": "my-alias", "max_tokens": 2048})
            assert "max_completion_tokens" not in sent[-1]
    assert sent[0][key] == expected
    assert sent[1][key] == 4096


@pytest.mark.parametrize("model", ["gemini-4-neon", "other"])
def test_default_max_effort_budget(model):
    sent = []
    with gateway(model, sent) as c:
        c.post("/v1/responses", json={"model": "my-alias", "input": "hi", "reasoning": {"effort": "max"}})
    assert sent[0]["max_tokens"] == 65536
    assert sent[0]["thinking"] == {"type": "enabled", "budget_tokens": 32768}
