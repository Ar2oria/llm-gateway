"""Responses-only summary compatibility. All event text here is synthetic."""
import asyncio
import gzip
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from gateway.app import build_app
from gateway.compat import for_model
from gateway.compat.reasoning import ReasoningSummary
from gateway.compat.rules import Capabilities, load_rules
from gateway.config import EndpointConfig, GatewayConfig
from apicompat import Protocol


def item(ident="rs_1", text="样例"):
    return {"type": "reasoning", "id": ident, "summary": [], "encrypted_content": "opaque",
            "content": [{"type": "reasoning_text", "text": text}]}


def gateway(handler, profile="codex"):
    endpoint = EndpointConfig("model", "https://test.invalid", protocol="openai_responses",
                              compatibility=profile)
    config = GatewayConfig("localhost", 8080, "k", [endpoint])
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return TestClient(build_app(config, client=client))


def wire(events):
    return b": keep-alive\r\n\r\n" + b"".join(
        b"event: " + e["type"].encode() + b"\r\ndata: " +
        json.dumps(dict(e, sequence_number=i), ensure_ascii=False).encode() + b"\r\n\r\n"
        for i, e in enumerate(events)
    ) + b"data: [DONE]\r\n\r\n"


def read_events(data):
    return [json.loads(line[5:]) for line in data.splitlines()
            if line.startswith(b"data:") and b"[DONE]" not in line]


def test_choices():
    book = load_rules()
    assert book.profiles["codex"] == {"reasoning_summary": True}
    assert book.profiles["codex-tools"] == {"flatten_tools": True}
    assert book.profiles["commandcode"] == {
        "flatten_tools": True, "fill_native_budget": True, "structured_output": "prompt"}
    assert not Capabilities().reasoning_summary
    caps = book.resolve("test", "https://example.org", "codex")
    for src in Protocol:
        for dst in Protocol:
            adapter = for_model(caps, dst, src, {})
            assert bool(adapter) == (src == dst == Protocol.OPENAI_RESPONSES)


def test_json_only_populates_missing_summaries():
    first = item()
    native = dict(item("rs_2"), summary=[{"type": "summary_text", "text": "original"}])
    opaque = {"type": "reasoning", "id": "rs_3", "encrypted_content": "opaque"}
    tool = {"type": "function_call", "namespace": "n", "name": "f", "call_id": "c"}
    reply = {"output": [first, native, opaque, tool], "usage": {"output_tokens": 17}}
    fmt = {"format": {"type": "json_object"}}
    namespace = {"type": "namespace", "name": "n", "tools": [{"type": "function", "name": "f"}]}

    def check(request):
        body = json.loads(request.content)
        assert body["text"] == fmt
        assert body["tools"] == [namespace]
        return httpx.Response(200, json=reply)

    with gateway(check) as client:
        data = client.post("/v1/responses", json={"model": "model", "text": fmt,
                           "input": "test", "tools": [namespace]}).json()
    first["summary"] = [{"type": "summary_text", "text": "样例"}]
    assert data == reply


def stream_events():
    r = item()
    meta = dict(item_id=r["id"], output_index=0, content_index=0)
    tool = dict(type="function_call", namespace="mcp__cua_repl", name="js",
                arguments="{}", id="fc_2", call_id="call_1")
    return [
        {"type": "response.created", "response": {"id": "r"}},
        {"type": "response.output_item.added", "item": dict(r, content=[]), "output_index": 0},
        {"type": "response.content_part.added", "part": dict(type="reasoning_text", text=""), **meta},
        {"type": "response.reasoning_text.delta", "delta": "样", **meta},
        {"type": "response.reasoning_text.delta", "delta": "例", **meta},
        {"type": "response.reasoning_text.done", "text": "样例", **meta},
        {"type": "response.content_part.done", "part": dict(type="reasoning_text", text="样例"), **meta},
        {"type": "response.output_item.done", "item": r, "output_index": 0},
        {"type": "response.output_item.done", "item": tool, "output_index": 1},
        {"type": "response.output_text.delta", "delta": "OK"},
        {"type": "response.completed", "response": {"id": "r", "output": [r, tool],
                                                     "usage": {"output_tokens": 7}}},
    ]


class Compressed(httpx.AsyncByteStream):
    async def __aiter__(self):
        data = gzip.compress(wire(stream_events()))
        for i in range(0, len(data), 5):
            yield data[i:i + 5]


def test_stream_roundtrip():
    def handler(request):
        return httpx.Response(200, headers={"content-type": "text/event-stream",
                                           "content-encoding": "gzip"}, stream=Compressed())

    with gateway(handler) as client:
        res = client.post("/v1/responses", json={"model": "model", "stream": True,
                          "input": "test", "reasoning": {"effort": "high", "summary": "detailed"}})
    assert res.status_code == 200 and "content-encoding" not in res.headers
    assert res.content.startswith(b": keep-alive") and res.content.endswith(b"data: [DONE]\r\n\r\n")
    events = read_events(res.content)
    assert [e["sequence_number"] for e in events] == list(range(len(events)))
    headers = [line[7:] for line in res.text.splitlines() if line.startswith("event: ")]
    assert headers == [e["type"] for e in events]
    summary = [e for e in events if e["type"].startswith("response.reasoning_summary")]
    assert [e["type"].removeprefix("response.reasoning_summary_") for e in summary] == [
        "part.added", "text.delta", "text.delta", "text.done", "part.done"]
    assert all(e["item_id"] == "rs_1" and e["summary_index"] == 0 for e in summary)
    assert summary[-2]["text"] == "样例"
    assert [e["delta"] for e in summary if "delta" in e] == ["样", "例"]
    result = events[-1]["response"]
    r, tool = result["output"]
    assert tool == stream_events()[-1]["response"]["output"][1]
    assert result["usage"] == {"output_tokens": 7}
    assert r == dict(item(), summary=[{"type": "summary_text", "text": "样例"}])
    assert r == next(e["item"] for e in events if e["type"] == "response.output_item.done")
    assert sum(e["type"] == "response.reasoning_text.delta" for e in events) == 2


@pytest.mark.parametrize("profile,reasoning,status", [
    (None, {}, 200), ("codex-tools", {}, 200), ("codex", {"summary": "none"}, 200),
    ("codex", {}, 400),
])
def test_bypass(profile, reasoning, status):
    raw = wire(stream_events())
    with gateway(lambda _: httpx.Response(status, headers={"content-type": "text/event-stream"},
                                          stream=httpx.ByteStream(raw)), profile) as client:
        res = client.post("/v1/responses", json={"model": "model", "input": "test",
                                                 "stream": True, "reasoning": reasoning})
    assert res.status_code == status
    assert res.content == raw


def test_interleaved_and_native_first():
    adapter = ReasoningSummary()
    def delta(key, pos, text, native=False):
        return {"type": "response.reasoning_summary_text.delta" if native else "response.reasoning_text.delta",
                "item_id": key, "output_index": pos, "delta": text}

    output = [dict(item("a", "first"), summary=[{"type": "summary_text", "text": "late"}]),
              dict(item("b", "second"), summary=[{"type": "summary_text", "text": "native"}])]
    events = [delta("a", 0, "first"), delta("b", 1, "native", True),
              delta("b", 1, "second"), delta("a", 0, "late", True),
              {"type": "response.completed", "response": {"output": output}}]
    frames = [frame for e in events for frame in adapter.frame(b"data: " + json.dumps(e).encode()+b"\n\n")]
    result = read_events(b"".join(frames))
    assert [e["delta"] for e in result if e["type"] == "response.reasoning_summary_text.delta"] == ["first", "native"]
    assert [r["summary"][0]["text"] for r in result[-1]["response"]["output"]] == ["first", "native"]


def test_no_buffering_or_invented_completion_on_disconnect():
    async def check():
        async def fragments():
            for b in wire(stream_events()[:4]).split(b"data: [DONE]")[0]:
                yield bytes([b])
            raise AssertionError("blocked on next event")
        async for frame in ReasoningSummary().stream(fragments()):
            if b"response.reasoning_summary_text.delta" in frame:
                return
        raise AssertionError("missing live summary")
    asyncio.run(check())


def test_terminal_only_and_multiple_parts():
    r = item()
    r["content"].extend([{"type": "other", "text": "not reasoning"},
                         {"type": "reasoning_text", "text": "more"}])
    event = {"type": "response.completed", "response": {"output": [r]}}
    result = read_events(b"".join(ReasoningSummary().frame(b"data: " + json.dumps(event).encode())))
    assert [e["summary_index"] for e in result if e["type"].endswith("text.delta")] == [0, 1]
    assert [s["text"] for s in result[-1]["response"]["output"][0]["summary"]] == ["样例", "more"]
