import pytest

from gateway.stats.codex import CodexParser


def record(kind, **data):
    return {"timestamp": "2026-12-28T00:00:00.123Z", "type": kind, "payload": data}


def event(kind, **data):
    return record("event_msg", type=kind, **data)


def plan(name="plus"):
    return event("token_count", rate_limits={"plan_type": name})


def response(name="a", thread="t", turn="1", model=None, **usage):
    counts = dict(input_tokens=100, cached_input_tokens=80, output_tokens=20,
                  total_tokens=120, reasoning_output_tokens=15)
    counts.update(usage)
    return record("token_usage_record", response_id=name, thread_id=thread, turn_id=turn,
                  model=model, usage=counts)


def start(provider="openai", **kw):
    parser = CodexParser("t", **kw)
    parser.feed(record("session_meta", id="t", model_provider=provider))
    parser.feed(event("task_started", turn_id="1"))
    parser.feed(record("turn_context", turn_id="1", model="gpt-5.4", effort="high"))
    return parser


def test_plan_after_response():
    p = start()
    assert not p.feed(response())
    rows = p.feed(plan())
    assert [r["external_id"] for r in rows] == ["a"]
    assert rows[0]["reasoning_effort"] == "high"
    assert rows[0]["model"] == "gpt-5.4"
    assert not p.feed(plan())
    assert p.feed(response("b", model="gpt-5.5"))[0]["model"] == "gpt-5.5"


def test_conflict_and_next_turn():
    p = start()
    p.feed(plan("pro"))
    assert p.feed(response())
    p.feed(plan("free"))
    p.feed(plan("pro"))
    assert not p.feed(response("b"))
    p.feed(event("task_complete", turn_id="1"))
    p.feed(record("turn_context", turn_id="2", model="new"))
    assert not p.feed(response("c", turn="2"))
    assert p.feed(plan("business"))[0]["model"] == "new"
    p.feed(event("task_started", turn_id="3"))
    assert not p.feed(response("d", turn="3", model="m"))
    p.feed(event("turn_aborted", turn_id="3"))
    assert not p.feed(plan())


@pytest.mark.parametrize("provider,level", [("gateway","plus"), ("openai","free"),
                                             ("openai","unknown"), ("openai",None)])
def test_skip_source(provider, level):
    p = start(provider)
    p.feed(plan(level))
    assert not p.feed(response())


def test_skip_bad_events():
    p = start()
    p.feed(plan())
    for bad in [None, 1, [], {"payload": 1}, response(thread="ancestor"),
                response(turn="other"), response(" "), response(output_tokens=False),
                response(total_tokens=0), response(cached_input_tokens=101),
                response(input_tokens=-1), dict(response(), timestamp="broken"),
                record("compacted", latest_token_usage_record=response()["payload"])]:
        assert not p.feed(bad)
    assert p.feed(response())
    p.feed(record("turn_context", turn_id="1", auth_mode="api"))
    assert not p.feed(response("b"))


@pytest.mark.parametrize("total,net", [(120, 15), (125, 20)])
def test_usage_split(total, net):
    p = start()
    p.feed(plan())
    row, = p.feed(response(total_tokens=total, cache_write_input_tokens=5))
    assert (row["input_tokens"], row["cache_read_tokens"], row["cache_write_tokens"],
            row["output_tokens"]) == (net, 80, 5, 20)


def test_estimate():
    p = start()
    p.feed(plan())
    assert p.feed(response(model="unpriced"))[0]["cost_usd"] == 0
    assert p.feed(response(model="gpt-6.3-astra"))[0]["cost_usd"] == pytest.approx(0.000992)
    for tokens, expected in [(272000, 2.1768), (272001, 4.353216)]:
        row, = p.feed(response(model="gpt-6.3-astra", input_tokens=tokens,
                               total_tokens=tokens + 20, cached_input_tokens=0))
        assert row["cost_usd"] == pytest.approx(expected)
