import datetime
from urllib.parse import quote

import httpx
import pytest
from fastapi.testclient import TestClient

from gateway.app import build_app
from gateway.config import EndpointConfig, GatewayConfig


def make_config() -> GatewayConfig:
    return GatewayConfig(
        host="127.0.0.1", port=8080, api_key="local-secret",
        endpoints=[
            EndpointConfig(model="gpt-4o", base_url="https://upstream.example",
                           custom_headers={"Authorization": "Bearer real-key"},
                           pricing={"input": 3.0}),
            EndpointConfig(model="claude-sonnet", base_url="https://anthropic.example",
                           pricing={"input": 3.0, "cache_read": 0.3,
                                    "cache_write": 3.75, "output": 15.0}),
        ],
    )


def make_client(tmp_path):
    config = make_config()
    http_client = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda r: httpx.Response(404)))
    app = build_app(config, client=http_client, stats_db_path=tmp_path / "usage.db")
    return TestClient(app), app.state.stats_db, app.state.cost_worker


def _today_range() -> tuple[str, int]:
    today = datetime.date.today()
    start = int(datetime.datetime(today.year, today.month, today.day).timestamp())
    return today.isoformat(), start


def _seed(db, start, i=10, cr=2, cw=1, o=5, status=200, base_url="https://upstream.example",
          model="gpt-4o", ts_offset=10, duration_ms=None, ttft_ms=None,
          client_protocol=None, upstream_protocol=None, reasoning_effort=None):
    db.insert(ts=start + ts_offset, base_url=base_url, model=model, input_tokens=i,
              cache_read_tokens=cr, cache_write_tokens=cw, output_tokens=o, status=status,
              duration_ms=duration_ms, ttft_ms=ttft_ms,
              client_protocol=client_protocol, upstream_protocol=upstream_protocol,
              reasoning_effort=reasoning_effort)


def test_stats_disabled_without_path():
    config = make_config()
    app = build_app(config)
    client = TestClient(app)
    resp = client.get("/admin/api/stats/day?date=2026-08-19")
    assert resp.status_code == 503
    assert "disabled" in resp.json()["error"]["message"]
    resp = client.get("/admin/api/requests?from=2026-08-19&to=2026-08-19")
    assert resp.status_code == 503


def test_day_returns_minutes_and_models(tmp_path):
    client, db, worker = make_client(tmp_path)
    day, start = _today_range()
    _seed(db, start, model="gpt-4o", i=100, cr=50, cw=0, o=20)
    _seed(db, start, model="claude-sonnet", i=40, cr=10, cw=5, o=8,
          base_url="https://anthropic.example", ts_offset=70)
    worker.process_pending()
    resp = client.get(f"/admin/api/stats/day?date={day}")
    assert resp.status_code == 200
    data = resp.json()
    assert data["date"] == day
    assert data["models"] == ["gpt-4o", "claude-sonnet"]   # token desc: 170 > 63
    assert len(data["minutes"]) == 2
    m0 = data["minutes"][0]
    assert m0["tokens"]["gpt-4o"]["input"] == 100
    assert m0["tokens"]["gpt-4o"]["cache_read"] == 50
    assert m0["costs"]["gpt-4o"] > 0


def test_day_requires_valid_date(tmp_path):
    client, db, worker = make_client(tmp_path)
    assert client.get("/admin/api/stats/day").status_code == 400
    assert client.get("/admin/api/stats/day?date=2026-13-99").status_code == 400


def test_day_empty(tmp_path):
    client, db, worker = make_client(tmp_path)
    resp = client.get(f"/admin/api/stats/day?date={datetime.date.today().isoformat()}")
    assert resp.json() == {"date": datetime.date.today().isoformat(), "models": [], "minutes": []}


def test_endpoint_card(tmp_path):
    client, db, worker = make_client(tmp_path)
    day, start = _today_range()
    _seed(db, start, model="gpt-4o", i=40, cr=60, cw=0, o=0)
    _seed(db, start, model="gpt-4o", i=100, cr=0, cw=0, o=0, ts_offset=70)
    _seed(db, start, model="claude-sonnet", i=5, cr=0, cw=0, o=5,
          base_url="https://anthropic.example")
    worker.process_pending()
    url = f"/admin/api/stats/endpoints?date={day}&base_url={quote('https://upstream.example')}"
    resp = client.get(url)
    assert resp.status_code == 200
    data = resp.json()
    assert data["models"] == ["gpt-4o"]
    assert data["total_tokens"] == 200
    assert data["total_cost"] > 0
    row = data["per_model"][0]
    assert row["cache_hit_rate"] == 0.3   # 60 / 200
    assert row["calls"] == 2
    # model filter
    resp = client.get(url + "&models=claude-sonnet")
    assert resp.json()["per_model"] == []
    # missing base_url → 400
    assert client.get(f"/admin/api/stats/endpoints?date={day}").status_code == 400


def test_requests_list(tmp_path):
    client, db, worker = make_client(tmp_path)
    day, start = _today_range()
    for i in range(3):
        _seed(db, start, model="gpt-4o" if i % 2 == 0 else "claude-sonnet",
              ts_offset=10 + i, i=10 + i, cr=0, cw=0, o=1,
              client_protocol="anthropic_messages" if i == 2 else "openai_chat",
              upstream_protocol="openai_chat",
              reasoning_effort="high" if i == 2 else None)
    worker.process_pending()
    resp = client.get(f"/admin/api/requests?from={day}&to={day}")
    assert resp.status_code == 200
    data = resp.json()
    assert data["total"] == 3
    assert len(data["items"]) == 3
    assert data["items"][0]["ts"] >= data["items"][1]["ts"]  # desc
    item = data["items"][0]
    for key in ("ts", "base_url", "model", "input_tokens", "cache_read_tokens",
                "cache_write_tokens", "output_tokens", "status", "cost_usd",
                "client_protocol", "upstream_protocol", "reasoning_effort"):
        assert key in item
    assert item["client_protocol"] == "anthropic_messages"
    assert item["upstream_protocol"] == "openai_chat"
    assert item["reasoning_effort"] == "high"
    # model filter
    resp = client.get(f"/admin/api/requests?from={day}&to={day}&model=gpt-4o")
    assert resp.json()["total"] == 2
    # pagination
    resp = client.get(f"/admin/api/requests?from={day}&to={day}&limit=2&offset=1")
    data = resp.json()
    assert len(data["items"]) == 2
    assert data["total"] == 3
    # datetime range THH:MM
    resp = client.get(f"/admin/api/requests?from={day}T00:00&to={day}T23:59")
    assert resp.status_code == 200
    assert resp.json()["total"] == 3


@pytest.mark.parametrize("duration_ms,ttft_ms,output,status,tps,estimated", [
    (2000, 500, 100, 200, 66.7, False),
    (5000, None, 200, 200, 100.0, True),
    (3000, None, 300, 200, 100.0, True),
    (1000, None, 50, 200, 50.0, True),
    (5000, 5000, 100, 200, 50.0, True),
    (None, None, 100, 200, None, False),
    (0, None, 100, 200, None, False),
    (2000, 500, 0, 200, None, False),
    (2000, 500, 100, 502, None, False),
    (100, 50, 101, 200, None, False),
])
def test_request_timing_and_decode_speed(tmp_path, duration_ms, ttft_ms, output,
                                         status, tps, estimated):
    client, db, _ = make_client(tmp_path)
    day, start = _today_range()
    _seed(db, start, o=output, status=status, duration_ms=duration_ms, ttft_ms=ttft_ms)

    resp = client.get(f"/admin/api/requests?from={day}&to={day}")
    assert resp.status_code == 200
    item, = resp.json()["items"]
    assert item["duration_ms"] == duration_ms
    assert item["ttft_ms"] == ttft_ms
    assert item["tps"] == tps
    assert item["tps_estimated"] is estimated


def test_requests_validation(tmp_path):
    client, db, worker = make_client(tmp_path)
    assert client.get("/admin/api/requests").status_code == 400
    assert client.get("/admin/api/requests?from=2026-08-19").status_code == 400
    assert client.get("/admin/api/requests?from=2026-08-20&to=2026-08-19").status_code == 400
    assert client.get("/admin/api/requests?from=2026-08-19&to=2026-08-19&limit=0").status_code == 400
    assert client.get("/admin/api/requests?from=2026-08-19&to=2026-08-19&limit=201").status_code == 400
    assert client.get("/admin/api/requests?from=2026-08-19&to=2026-08-19&offset=-1").status_code == 400
    assert client.get("/admin/api/requests?from=not-a-date&to=2026-08-19").status_code == 400


def test_endpoint_timeseries(tmp_path):
    client, db, worker = make_client(tmp_path)
    day, start = _today_range()
    _seed(db, start, base_url="https://upstream.example", model="gpt-4o", i=10, cr=2, cw=1, o=5)
    _seed(db, start, base_url="https://upstream.example", model="claude-sonnet", i=3, cr=0, cw=0, o=1)
    _seed(db, start + 120, base_url="https://upstream.example", model="gpt-4o", i=5, cr=0, cw=0, o=2)
    worker.process_pending()
    url = f"/admin/api/stats/endpoints?from={day}T00:00&to={day}T23:59&base_url={quote('https://upstream.example')}"
    resp = client.get(url)
    assert resp.status_code == 200
    data = resp.json()
    assert "from" in data
    assert "to" in data
    assert "minutes" in data
    assert data["granularity"] == "minute"
    assert len(data["minutes"]) >= 2
    assert data["per_model"][0]["model"] == "gpt-4o"
    # model filter
    url2 = url + "&models=gpt-4o"
    resp2 = client.get(url2)
    assert len(resp2.json()["minutes"]) == 2
    # backward compat: single date mode still works
    resp3 = client.get(f"/admin/api/stats/endpoints?date={day}&base_url={quote('https://upstream.example')}")
    assert resp3.status_code == 200
    assert "date" in resp3.json()
    # missing base_url → 400
    assert client.get(f"/admin/api/stats/endpoints?from={day}T00:00&to={day}T23:59").status_code == 400
    # bad granularity → 400
    assert client.get(f"/admin/api/stats/endpoints?from={day}T00:00&to={day}T23:59"
                      f"&base_url={quote('https://upstream.example')}&granularity=decade").status_code == 400


def test_model_tps_endpoint(tmp_path):
    client, db, worker = make_client(tmp_path)
    day, start = _today_range()
    # gpt-4o: 5 samples; decode tps = out/(dur-ttft)
    #   (66.7, 57.1, 200, 66.7, 66.7) -> median 66.7; median TTFT = 500 ms
    _seed(db, start, model="gpt-4o", o=100, duration_ms=2000, ttft_ms=500, ts_offset=10)
    _seed(db, start, model="gpt-4o", o=200, duration_ms=4000, ttft_ms=500, ts_offset=20)
    _seed(db, start, model="gpt-4o", o=300, duration_ms=2000, ttft_ms=500, ts_offset=30)
    _seed(db, start, model="gpt-4o", o=100, duration_ms=2000, ttft_ms=500, ts_offset=40)
    _seed(db, start, model="gpt-4o", o=100, duration_ms=2450, ttft_ms=950, ts_offset=50)
    # claude-sonnet: only 2 samples -> omitted
    _seed(db, start, model="claude-sonnet", o=100, duration_ms=1000, ts_offset=60,
          base_url="https://anthropic.example")
    _seed(db, start, model="claude-sonnet", o=100, duration_ms=1000, ts_offset=70,
          base_url="https://anthropic.example")
    resp = client.get(f"/admin/api/stats/model-tps?date={day}")
    assert resp.status_code == 200
    data = resp.json()
    assert data == [{"model": "gpt-4o", "tps": 66.7, "samples": 5, "avg_ttft_ms": 500.0}]


def test_model_tps_requires_date(tmp_path):
    client, db, worker = make_client(tmp_path)
    assert client.get("/admin/api/stats/model-tps").status_code == 400
    assert client.get("/admin/api/stats/model-tps?date=bad").status_code == 400


def test_endpoint_timeseries_token_totals(tmp_path):
    # 时间范围模式返回 token 分项总和 + 总缓存命中率（接入点卡片直接展示）
    client, db, worker = make_client(tmp_path)
    day, start = _today_range()
    _seed(db, start, i=10, cr=2, cw=1, o=5)
    _seed(db, start + 120, i=100, cr=20, cw=10, o=50)
    worker.process_pending()
    url = f"/admin/api/stats/endpoints?from={day}T00:00&to={day}T23:59&base_url={quote('https://upstream.example')}"
    data = client.get(url).json()
    assert data["total_input"] == 110
    assert data["total_cache_read"] == 22
    assert data["total_cache_write"] == 11
    assert data["total_output"] == 55
    assert data["total_tokens"] == 110 + 22 + 11 + 55
    # 总命中率 = cache_read / (input + cache_read + cache_write)
    assert data["cache_hit_rate"] == round(22 / (110 + 22 + 11), 4)


def test_requests_includes_filter_scoped_totals(tmp_path):
    # 使用明细响应携带与过滤条件同口径的分项汇总（base_url/model 可选过滤）
    client, db, worker = make_client(tmp_path)
    day, start = _today_range()
    _seed(db, start, i=10, cr=2, cw=1, o=5, base_url="https://upstream.example", model="gpt-4o")
    _seed(db, start + 60, i=100, cr=20, cw=10, o=50, base_url="https://other.example", model="glm-5")
    worker.process_pending()
    url = f"/admin/api/requests?from={day}T00:00&to={day}T23:59"
    data = client.get(url).json()
    assert data["totals"]["input"] == 110
    assert data["totals"]["cache_read"] == 22
    assert data["totals"]["cache_write"] == 11
    assert data["totals"]["output"] == 55
    assert data["totals"]["cache_hit_rate"] == round(22 / (110 + 22 + 11), 4)
    # base_url 过滤后口径跟随
    data2 = client.get(url + "&base_url=" + quote("https://other.example")).json()
    assert data2["totals"]["input"] == 100
    assert data2["totals"]["output"] == 50
    # model 过滤后口径跟随
    data3 = client.get(url + "&model=gpt-4o").json()
    assert data3["totals"]["input"] == 10


def test_overview_groups_usage_by_local_time_endpoint_and_model(tmp_path):
    client, db, worker = make_client(tmp_path)
    day, start = _today_range()
    _seed(db, start, ts_offset=-86400)
    _seed(db, start, ts_offset=1)
    _seed(db, start, ts_offset=7, status=502)
    worker.process_pending()
    _seed(db, start, ts_offset=9, base_url="https://old.example", model="a/b,c")
    _seed(db, start, ts_offset=65)
    _seed(db, start, ts_offset=86400)
    data = client.get(f"/admin/api/stats/overview?from={day}&to={day}").json()
    assert data["previous_calls"] == 1
    assert data["granularity"] == "minute"
    assert len(data["rows"]) == 3
    first = next(row for row in data["rows"] if row["calls"] == 2)
    assert first["bucket"] == day + "T00:00"
    assert first["input"] == 20 and first["cache_read"] == 4
    assert first["cache_write"] == 2 and first["output"] == 10
    assert first["cost"] > 0 and first["pending"] == 0
    old = next(row for row in data["rows"] if row["model"] == "a/b,c")
    assert old["base_url"] == "https://old.example"
    assert old["pending"] == 1 and old["cost"] == 0
    assert data["rows"][-1]["bucket"] == day + "T00:01"
    earlier = (datetime.date.today() - datetime.timedelta(days=20)).isoformat()
    daily = client.get(f"/admin/api/stats/overview?from={earlier}&to={day}").json()
    assert daily["granularity"] == "day"
    assert sum(row["calls"] for row in daily["rows"] if row["bucket"] == day) == 4


def test_overview_errors_and_no_data(tmp_path):
    client, _, _ = make_client(tmp_path)
    path = "/admin/api/stats/overview"
    assert client.get(path).status_code == 400
    assert client.get(path + "?from=bad&to=2026-01-02").status_code == 400
    assert client.get(path + "?from=2026-01-02&to=2026-01-01").status_code == 400
    assert client.get(path + "?from=2026-01-01&to=2026-01-01").json()["rows"] == []
    assert TestClient(build_app(make_config())).get(path).status_code == 503


def test_request_multiple_models_and_endpoint_tps(tmp_path):
    client, db, worker = make_client(tmp_path)
    day, start = _today_range()
    for n in range(5):
        _seed(db, start, duration_ms=2000, ttft_ms=1000, ts_offset=n)
    _seed(db, start, duration_ms=2000, ttft_ms=100, base_url="https://other.example")
    _seed(db, start, model="a/b,c")
    _seed(db, start, model="excluded")
    worker.process_pending()
    filters = {"base_url": "https://upstream.example"}
    data = client.get("/admin/api/requests", params={
        **filters, "from": day, "to": day, "models": ["gpt-4o", "a/b,c"], "limit": 1,
    }).json()
    assert data["total"] == 6 and len(data["items"]) == 1
    assert data["totals"]["input"] == 60 and data["totals"]["cost"] > 0
    tps = client.get("/admin/api/stats/model-tps", params={**filters, "date": day}).json()
    assert tps[0]["avg_ttft_ms"] == 1000


def test_card_filters_do_not_split_model_names(tmp_path):
    client, db, _ = make_client(tmp_path)
    day, start = _today_range()
    for model in ("a/b,c", "a/b", "c", "d"):
        _seed(db, start, model=model)
    params = {"base_url": "https://upstream.example", "from": day, "to": day}
    path = "/admin/api/stats/endpoints"
    data = client.get(path, params={**params, "model": ["a/b,c", "d"]}).json()
    assert set(data["models"]) == {"a/b,c", "d"}
    legacy = client.get(path, params={**params, "models": "a/b,c"}).json()
    assert set(legacy["models"]) == {"a/b", "c"}


def test_requests_snapshot(tmp_path):
    client, db, worker = make_client(tmp_path)
    day, start = _today_range()
    for offset in [10, 30]:
        _seed(db, start, ts_offset=offset)
    path = f"/admin/api/requests?from={day}&to={day}&limit=1"
    first = client.get(path).json()
    _seed(db, start, ts_offset=20, base_url="subscription://codex")
    second = client.get(path + f"&offset=1&snapshot={first['snapshot']}").json()
    assert second["total"] == 2 and second["items"][0]["ts"] == start + 10
    assert second["totals"] == first["totals"]
    assert client.get(path).json()["totals"]["has_subscription"]
    assert client.get(path).json()["total"] == 3


def test_day_labels_mixed_subscription_cost(tmp_path):
    client, db, _ = make_client(tmp_path)
    day, start = _today_range()
    _seed(db, start, base_url="subscription://codex")
    _seed(db, start)
    data = client.get(f"/admin/api/stats/day?date={day}").json()
    assert data["has_subscription"] is True
    assert data["models"] == ["gpt-4o"]


def test_model_tps_subscription_separates_same_name_and_uses_event_time(tmp_path):
    client, db, _ = make_client(tmp_path)
    day, start = _today_range()
    url = f"/admin/api/stats/model-tps?date={day}"
    codex = "subscription://codex"
    for i in range(5):
        _seed(db, start, o=100, duration_ms=2000, ttft_ms=1000, ts_offset=i)
    for i in range(4):
        _seed(db, start, base_url=codex, o=200, duration_ms=5000,
              ttft_ms=[500, 1500, 1000, 1000][i], ts_offset=i+10)
    api, = client.get(url).json()
    assert api["tps"] == 100 and api["avg_ttft_ms"] == 1000
    _seed(db, start, base_url=codex, o=200, duration_ms=5000, ttft_ms=1000, ts_offset=14)
    _seed(db, start, base_url=codex, o=200, duration_ms=5000, ttft_ms=-3000, ts_offset=16)
    detail = client.get(f"/admin/api/requests?from={day}&to={day}&limit=1").json()["items"][0]
    assert (detail["ttft_ms"], detail["tps"], detail["tps_estimated"]) == (3000, 100, True)
    # A historical response imported later and an unfinished turn are both excluded.
    _seed(db, start, base_url=codex, o=200, duration_ms=1000, ttft_ms=900, ts_offset=1)
    _seed(db, start, base_url=codex, o=200, ts_offset=15)
    results = client.get(url).json()
    assert len(results) == 2 and results[0] == api
    assert results[1] == dict(model="gpt-4o", base_url=codex, samples=5,
                              avg_ttft_ms=1000, tps=50.0, tps_estimated=True)
    assert client.get(url + "&base_url=" + quote(codex)).json() == results[1:]
    assert client.get(url + "&base_url=" + quote("https://upstream.example")).json() == [api]
