import pytest

from apicompat.tools import ToolMap
from apicompat.thinking import fill_thinking_budget


@pytest.mark.parametrize("limit,expected", [(1024, None), (2048, 2047), (32000, 4096)])
def test_budget(limit, expected):
    body = {"thinking": {"type": "enabled"}, "max_tokens": limit}
    fill_thinking_budget(body)
    assert body.get("thinking", {}).get("budget_tokens") == expected
    body["thinking"] = {"type": "enabled", "budget_tokens": 512}
    fill_thinking_budget(body)
    assert body["thinking"]["budget_tokens"] == 512


def test_interleaved_requests_do_not_share_aliases():
    first, second = ToolMap(), ToolMap()
    alias = first.alias("browser", "js")
    second.alias("notebook", "js")
    call = {"type": "function_call", "name": alias, "arguments": alias}
    second.restore(call)
    assert call["name"] == alias
    first.restore(call)
    assert call == {"type": "function_call", "namespace": "browser", "name": "js", "arguments": alias}
    assert ToolMap().alias("browser", "js") == alias


def test_namespaced_and_ordinary_tools_can_share_a_name():
    ordinary = {"type": "function", "name": "run"}
    nested = {"type": "namespace", "name": "code", "tools": [ordinary]}
    body = {"tools": [ordinary, nested]}
    names = ToolMap()
    names.flatten(body)
    plain, renamed = body["tools"]
    assert plain["name"] == "run"
    assert renamed["name"] != "run"
    assert renamed["type"] == "function"


@pytest.mark.parametrize("mode", ["adaptive", "disabled"])
def test_non_budget_modes_stay_unchanged(mode):
    body = {"thinking": {"type": mode}, "max_tokens": 32000}
    fill_thinking_budget(body)
    assert body["thinking"] == {"type": mode}


def test_gateway_conversion_boundary():
    import apicompat
    assert not any(name.startswith("IR") for name in apicompat.__all__)
    for name in ("ToolMap", "fill_thinking_budget", "map_sse", "encode_stream_terminator"):
        assert not hasattr(apicompat, name)
    caps = apicompat.ModelCapabilities(fill_native_budget=True)
    session = apicompat.Conversion("anthropic_messages", "anthropic_messages", capabilities=caps)
    body = {"thinking": {"type": "enabled"}, "max_tokens": 32000, "unknown": True}
    assert session.request(body)["thinking"]["budget_tokens"] == 4096
    assert body["unknown"]
