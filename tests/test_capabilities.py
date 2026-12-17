import json

import pytest

from gateway.compat import rules as compatibility
from gateway.config import ConfigError, GatewayConfig, EndpointConfig, config_to_dict
from gateway.store import ConfigStore


def config(profile=None):
    ep = EndpointConfig("alias", "https://example.org", upstream_model="real-v1",
                        compatibility=profile)
    return GatewayConfig("localhost", 8080, "k", [ep])


@pytest.fixture
def rules(tmp_path, monkeypatch):
    path = tmp_path / "compatibility.json"
    monkeypatch.setattr(compatibility, "RULES_PATH", path)
    return path


def test_rules_resolve_actual_model_then_apply_named_overrides(rules):
    rules.write_text(json.dumps({
        "profiles": {"custom": {"supports_sampling": True}},
        "rules": [
            {"match": {"model": "alias"}, "capabilities": {"supports_effort": False}},
            {"match": {"model": "*", "base_url": "https://other.org"},
             "capabilities": {"flatten_tools": True}},
            {"match": {"model": ["real-*", "other"], "base_url": "https://*.org"},
             "capabilities": {"supports_sampling": False, "thinking_mode": "enabled"}},
            {"match": {"model": "real-v1"}, "capabilities": {"thinking_mode": "adaptive"}},
        ]
    }))
    cfg = config("custom")
    caps = cfg.endpoints[0].capabilities
    assert caps.supports_effort and caps.supports_sampling
    assert caps.thinking_mode == "adaptive" and not caps.flatten_tools
    assert not config().endpoints[0].capabilities.supports_sampling
    assert config_to_dict(cfg)["endpoints"][0]["models"] == [
        {"name": "alias", "upstream_model": "real-v1", "compatibility": "custom"}
    ]


def test_reload_replaces_snapshot_only_when_rules_are_valid(rules):
    rules.write_text("{}")
    store = ConfigStore(config())
    old = store.router.route("alias")
    rules.write_text('{"rules":[{"match":{},"capabilities":{"flatten_tools":true}}]}')
    assert store.router.route("alias") is old
    store.reload_compatibility()
    assert not old.capabilities.flatten_tools
    current = store.router.route("alias")
    assert current.capabilities.flatten_tools
    rules.write_text('{"rules":[{"match":{"model":"unmatched"},"capabilities":{"typo":true}}]}')
    with pytest.raises(ConfigError, match="typo"):
        store.reload_compatibility()
    assert store.router.route("alias") is current


@pytest.mark.parametrize("model,mode", [
    ("claude-sonnet-4-5-20250929", "enabled"),
    ("vendor/claude-opus-4.7", "adaptive"),
    ("claude-opus-4-20250514", "enabled"),
    ("other-5-5", None),
])
def test_builtin_rules(model, mode):
    assert compatibility.load_rules().resolve(model, "https://example.org", None).thinking_mode == mode
