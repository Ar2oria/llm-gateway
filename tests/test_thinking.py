"""Check the exact Messages request leaving the gateway, including replay."""
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from gateway.app import build_app
from gateway.config import EndpointConfig, GatewayConfig

A = "anthropic_messages"


def gateway(model, sent, *, profile=None, extra=None, reply=None):
    def handle(request):
        sent.append(json.loads(request.content))
        if reply and len(sent) == 1:
            return reply
        return httpx.Response(200, json={"type": "message", "id": "msg", "model": model,
            "role": "assistant", "content": [{"type": "text", "text": "OK"}]})

    ep = EndpointConfig("my-alias", "https://example.org", upstream_model=model,
                        protocol=A, compatibility=profile)
    cfg = GatewayConfig("localhost", 8080, "k", [ep], extra_body={A: extra or {}})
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
    with gateway("claude-sonnet-4-5", sent, extra={"max_tokens": 32000}) as c:
        c.post("/v1/chat/completions", json={"model": "my-alias", "reasoning_effort": "high",
               "messages": [{"role": "user", "content": "hi"}]})
    assert sent[0]["thinking"] == {"type": "enabled", "budget_tokens": 8192}
    assert "output_config" not in sent[0]


def test_native_and_extra_body_keep_explicit_budgets():
    sent = []
    manual = {"type": "enabled", "budget_tokens": 2048}
    with gateway("claude-sonnet-4-6", sent, extra={"thinking": manual}) as c:
        c.post("/v1/responses", json={"model": "my-alias", "input": "hi", "reasoning": {"effort": "high"}})
        c.post("/v1/messages", json={"model": "my-alias", "thinking": manual, "max_tokens": 4096,
               "messages": [{"role": "user", "content": "hi"}]})
    assert [b["thinking"] for b in sent] == [manual, manual]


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


def test_explicit_effort_survives_legacy_model_cleanup():
    sent = []
    config = {"effort": "medium"}
    with gateway("claude-sonnet-4-5", sent, extra={"output_config": config}) as c:
        c.post("/v1/responses", json={"model": "my-alias", "input": "hi",
                                     "reasoning": {"effort": "high"}})
    assert sent[0]["output_config"] == config == {"effort": "medium"}
    assert sent[0]["thinking"]["budget_tokens"] == 4096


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
    with gateway("deepseek-v4.1-flash", sent, extra={"max_tokens": 32000}) as c:
        c.post("/v1/responses", json={"model": "my-alias", "input": "hi",
                                     "reasoning": {"effort": "max"}})
    assert sent[0]["thinking"] == {"type": "enabled", "budget_tokens": 16384}
    assert sent[0]["output_config"] == {"effort": "max"}
