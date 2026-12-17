from __future__ import annotations

import contextlib
import json
import logging
import time
import zlib
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import AsyncIterator

import httpx
from fastapi import FastAPI, Request, Response
from fastapi.responses import StreamingResponse

from apicompat import fill_thinking_budget
from gateway.admin import register_admin_routes
from gateway.compat import ResponseAdapter, for_model
from gateway.config import (
    EndpointConfig,
    GatewayConfig,
    ModelNotFoundError,
)
from gateway.convert import (
    ConversionFailed,
    UnsupportedPath,
    protocol_convert,
    convert_response_body,
    convert_sse_chunks,
    encode_stream_terminator,
    get_convert_stats,
    require_supported,
    ConvertStats,
    Protocol
)
from gateway.prompt_templates import DEFAULT_PROMPTS_DIR, PromptTemplateStore
from gateway.stats.api import register_stats_routes
from gateway.stats.capture import SseUsageScanner, Usage, extract_usage
from gateway.stats.db import StatsDb
from gateway.stats.pricing import Pricing, resolve_pricing
from gateway.stats.worker import CostWorker
from gateway.store import ConfigStore, StoreError
from gateway.watcher import ModelWatcher, default_cache_path

HOP_BY_HOP_HEADERS = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "host",
    "content-length"
}

WITH_BODY_METHODS = {"POST", "PUT"}
UPSTREAM_TIMEOUT = httpx.Timeout(connect=60, read=300, write=60, pool=60)

logger = logging.getLogger("llm-gateway")


def _decompressor(encoding: str) -> tuple[Callable[[bytes], bytes], Callable[[], bytes]] | None:
    """Build an incremental decompressor for usage parsing.

    Returns (feed, finish) where feed(bytes) decompresses a chunk and finish()
    flushes trailing output, or None when the encoding is not parseable with
    the stdlib (e.g. br). The forwarded bytes to the client are never touched —
    we decompress only a copy for usage extraction.
    """
    enc = encoding.lower()
    if enc in ("", "identity"):
        return (lambda b: b), (lambda: b"")
    if enc == "gzip":
        d = zlib.decompressobj(16 + zlib.MAX_WBITS)
    elif enc == "deflate":
        d = zlib.decompressobj()
    else:
        return None
    return d.decompress, d.flush


_DECODABLE_ENCODINGS = {"gzip", "deflate", "identity"}


def _rewrite_headers(client_headers: dict,
                     endpoint: EndpointConfig,
                     api_key: str) -> dict[str, str]:
    """Build upstream request headers from the client's (lowercased keys).

    Pipeline (order matters):
    1. Start from the client's headers minus hop-by-hop ones.
    2. Overlay endpoint.custom_headers — non-auth defaults override
       same-named client headers.
    3. Auth precedence: the client's real (non-sentinel) auth value is
       restored over the endpoint's auth default. A client value equal to
       `api_key` is the sentinel: it is left out and the endpoint's configured
       default for that header is used instead. A client that sent no auth at
       all gets no auth upstream (the endpoint default is not a fallback).
    4. Derive the missing sibling: exactly one of Authorization / x-api-key
       non-empty produces the other (empty values count as absent).
    """
    headers = {
        k.lower(): v for k, v in client_headers.items()
        if k.lower() not in HOP_BY_HOP_HEADERS
    }

    custom_headers = {
        k.lower(): v for k, v in endpoint.custom_headers.items()
    }

    # reset api key
    request_auth = headers.get("authorization", "")
    request_apikey = headers.get("x-api-key", "")

    auth_apikey = request_auth[7:].strip() if request_auth.lower().startswith("bearer ") \
        else request_auth.strip()
    sentinel_sent = (
        auth_apikey == api_key
        or request_apikey.strip() == api_key
    )

    # 把传入的apikey视为本地网关的校验位，如果传入了apikey并且可以正常匹配，替换成自定义头中的apikey
    # 否则保持请求头中的内容正常传递
    if sentinel_sent:
        headers["authorization"] = ""
        headers["x-api-key"] = ""
        headers.update(custom_headers)
    else:
        headers.update(custom_headers)
        headers["authorization"] = request_auth
        headers["x-api-key"] = request_apikey

    # 兼容两种协议验证头
    if "x-api-key" not in headers or headers["x-api-key"] == "":
        auth = headers.get("authorization", "")
        key = auth[7:].strip() if auth.lower().startswith("bearer ") else auth.strip()
        if key:
            headers["x-api-key"] = key
    if "authorization" not in headers or headers["authorization"] == "":
        key = headers.get("x-api-key", "").strip()
        if key:
            headers["authorization"] = "bearer " + key

    # 处理请求头中的编码 —— 必须放在 custom_headers 合并之后：
    # custom_headers 也可能携带 accept-encoding，若只过滤客户端值，
    # 上游仍可能按端点配置返回 br/zstd，网关解不了 → 转换/统计失败。
    accept_encoding = headers.get("accept-encoding", "")
    if accept_encoding:
        kept = [
            token.strip() for token in accept_encoding.split(",")
            if token.split(";", 1)[0].strip().lower() in _DECODABLE_ENCODINGS
        ]
        headers["accept-encoding"] = ", ".join(kept) if kept else "identity"

    return headers


def _requests_structured_output(data: dict, protocol: Protocol) -> bool:
    """Whether the request pins a JSON schema instead of free text.

    A structured-output call is machine-facing: the caller reads a parsed
    object, and its own system prompt is the instruction that produces that
    object. Replacing it with a persona template strips the only instruction
    the caller depends on, so the template is skipped for these requests.

    The three protocols spell the constraint differently — Anthropic
    ``output_format`` / ``output_config.format``, Responses ``text.format``,
    Chat ``response_format``. A ``{"type": "text"}`` format is the absence of
    a constraint and does not count.
    """
    if protocol == Protocol.ANTHROPIC_MESSAGES:
        candidates = [data.get("output_format")]
        config = data.get("output_config")
        if isinstance(config, dict):
            candidates.append(config.get("format"))
    elif protocol == Protocol.OPENAI_RESPONSES:
        text = data.get("text")
        candidates = [text.get("format") if isinstance(text, dict) else None]
    else:
        candidates = [data.get("response_format")]

    for candidate in candidates:
        if isinstance(candidate, dict) and candidate.get("type") not in (None, "text"):
            return True
    return False


def _rewrite_system_prompt(data, effective_prompt, final_protocol):
    # 分协议处理系统提示词重写
    if final_protocol == Protocol.ANTHROPIC_MESSAGES:
        # Anthropic accepts ``system`` as a string or as text blocks.
        # Emit a single block carrying a cache breakpoint: a bare string
        # would discard whatever cache_control the client sent and leave
        # the upstream with no marker for the system prefix.
        data["system"] = [
            {
                "type": "text",
                "text": effective_prompt,
                "cache_control": {"type": "ephemeral"},
            }
        ]
    elif final_protocol == Protocol.OPENAI_RESPONSES:
        # Responses has two system channels: the top-level
        # ``instructions`` string and SYSTEM-role items inside ``input``.
        # Both must go, or the client's prompt survives alongside the
        # injected one. Clients put those items at the head of the array;
        # only the first four are considered — anything later is real
        # conversation and stays untouched.
        data.pop("instructions", None)
        items = data.get("input")
        if isinstance(items, list):
            kept = [
                item
                for index, item in enumerate(items)
                if not (
                        index < 4
                        and isinstance(item, dict)
                        and item.get("role") in ("system", "developer")
                )
            ]
            if len(kept) != len(items):
                data["input"] = kept
        data["instructions"] = effective_prompt
    else:
        # Chat accepts system content only at the head of ``messages``,
        # and clients may send ``system`` or ``developer`` there. Drop
        # both from the first four entries, then put the injected prompt
        # in slot 0. Later system/developer turns are conversation, not a
        # system prompt, and stay untouched.
        messages = data.get("messages")
        if isinstance(messages, list):
            kept = [
                msg
                for index, msg in enumerate(messages)
                if not (
                        index < 4
                        and isinstance(msg, dict)
                        and msg.get("role") in ("system", "developer")
                )
            ]
            if len(kept) != len(messages):
                messages = kept
            messages.insert(0, {"role": "system", "content": effective_prompt})
            data["messages"] = messages
        else:
            data["messages"] = [{"role": "system", "content": effective_prompt}]


async def _rewrite_body(app: FastAPI,
                        endpoint: EndpointConfig,
                        data: dict,
                        convert_stats: ConvertStats,
                        extra_body: dict):
    """Rewrite the request body per model config, in place.

    `upstream_model` replaces the `model` field; the `system_prompt` argument
    targets the format's system field — Anthropic top-level `system`,
    Responses top-level `instructions`, OpenAI the first `role: system`
    message (prepended if absent). `extra_body` (per-protocol) overrides
    fields after conversion, with a `null` value deleting the field (see the
    merge loop below).

    The `system_prompt` argument is the request-time override (the injected
    prompt template's body). ``None`` falls back to ``endpoint.system_prompt``;
    an empty string counts as "no prompt": nothing is written, so neither the
    client's own system field nor ``endpoint.system_prompt`` is replaced.
    """

    if endpoint.upstream_model:
        data["model"] = endpoint.upstream_model

    final_protocol = convert_stats.target or convert_stats.source
    if not _requests_structured_output(data, final_protocol):
        prompt_body = None
        if endpoint.prompt_template:
            # aget_prompt: 冷缓存时可能执行模板钩子（最长 30s），必须让出
            # 事件循环 —— 同步版会阻塞所有并发请求。
            prompt_body = await app.state.prompt_templates.aget_prompt(
                endpoint.prompt_template
            )
        prompt_body = prompt_body if prompt_body is not None else endpoint.system_prompt
        if prompt_body:
            _rewrite_system_prompt(data, prompt_body, final_protocol)

    converted = convert_stats.need_convert()
    extra = (extra_body or {}).get(final_protocol.value, {}) if converted else {}
    for key, value in extra.items():
        if value is None:
            data.pop(key, None)
        else:
            data[key] = value

    # max_tokens may have changed above. Explicit output_config always wins.
    caps = endpoint.capabilities
    if final_protocol == Protocol.ANTHROPIC_MESSAGES and (converted or caps.fill_native_budget):
        fill_thinking_budget(data, caps, generated_effort=converted and "output_config" not in extra)


def _reasoning_effort(data: dict) -> str | None:
    """Return the reasoning effort explicitly present in the final upstream body."""
    effort = data.get("reasoning_effort")
    if isinstance(effort, str) and effort:
        return effort

    reasoning = data.get("reasoning")
    if isinstance(reasoning, dict):
        effort = reasoning.get("effort")
        if isinstance(effort, str) and effort:
            return effort

    output_config = data.get("output_config")
    if isinstance(output_config, dict):
        effort = output_config.get("effort")
        if isinstance(effort, str) and effort:
            return effort

    thinking = data.get("thinking")
    if isinstance(thinking, dict):
        thinking_type = thinking.get("type")
        if thinking_type == "disabled":
            return "none"
        if thinking_type == "adaptive":
            return "adaptive"
        budget = thinking.get("budget_tokens")
        if isinstance(budget, (int, float)) and not isinstance(budget, bool) and budget > 0:
            return f"budget:{int(budget)}"
    return None


def _debug_log_request(client_headers: dict, final_headers: dict,
                       client_body: dict, final_body: dict) -> None:
    """Log the full incoming request (bodies pretty-printed when JSON).

    Logs real API keys — enable only in trusted contexts.
    """

    logger.debug(
        "客户端请求头:\n%s\n转换后的请求头:\n%s\n客户端请求body:\n%s\n转换后的请求body:\n%s\n" + "="*20,
        json.dumps(client_headers), json.dumps(final_headers),
        json.dumps(client_body), json.dumps(final_body)
    )


@dataclass
class _UsageCapture:
    """Collect upstream usage now, persist it once the client status is known."""

    stats_db: StatsDb | None
    endpoint: EndpointConfig
    start_time: float
    client_protocol: str
    upstream_protocol: str
    reasoning_effort: str | None
    usage: Usage = Usage()
    ttft_ms: int | None = None

    def scan_buffered(self, content: bytes, encoding: str) -> None:
        if self.stats_db is None:
            return
        decomp = _decompressor(encoding)
        if decomp is None:
            return
        try:
            data = json.loads(decomp[0](content))
        except (ValueError, zlib.error):
            return
        if isinstance(data, dict):
            self.usage = extract_usage(data)

    def record(self, status: int) -> None:
        if self.stats_db is None:
            return
        usage = self.usage
        try:
            self.stats_db.insert(
                ts=int(time.time()),
                base_url=self.endpoint.base_url,
                model=self.endpoint.model,
                input_tokens=usage.input_tokens,
                cache_read_tokens=usage.cache_read_tokens,
                cache_write_tokens=usage.cache_write_tokens,
                output_tokens=usage.output_tokens,
                status=status,
                duration_ms=int((time.monotonic() - self.start_time) * 1000),
                ttft_ms=self.ttft_ms,
                client_protocol=self.client_protocol,
                upstream_protocol=self.upstream_protocol,
                reasoning_effort=self.reasoning_effort,
            )
        except Exception:
            logger.exception("failed to record usage stats")


async def _sse_response(
    upstream_resp: httpx.Response,
    resp_headers: dict[str, str],
    capture: _UsageCapture,
    convert_stats: ConvertStats,
    compat: ResponseAdapter | None,
    decode: bool,
) -> Response:
    """Only structured output waits for validation before sending headers."""
    output = compat.output if compat and upstream_resp.is_success else None
    on_event = compat.on_event if compat and compat.needs_restore else None

    async def _stream_upstream() -> AsyncIterator[bytes]:
        decomp = _decompressor(resp_headers.get("content-encoding", ""))
        scanner = SseUsageScanner() if capture.stats_db and decomp else None
        upstream = upstream_resp.aiter_bytes() if decode else upstream_resp.aiter_raw()
        try:
            async with contextlib.aclosing(upstream_resp):
                async for chunk in convert_sse_chunks(upstream, convert_stats, on_event):
                    if scanner is not None:
                        scanner.feed(decomp[0](chunk))
                        if capture.ttft_ms is None and scanner.has_content:
                            capture.ttft_ms = int((time.monotonic() - capture.start_time) * 1000)
                    yield chunk
        except httpx.HTTPError:
            if output:
                raise
            # A live stream has already sent its HTTP status.
            logger.warning("upstream stream interrupted model=%s", capture.endpoint.model)
            if convert_stats.need_convert():
                yield encode_stream_terminator(convert_stats.source)
        finally:
            if scanner is not None:
                scanner.feed(decomp[1]())
                scanner.flush()
                capture.usage = scanner.usage
            if not output:
                capture.record(upstream_resp.status_code)

    if output:
        content = b"".join([chunk async for chunk in _stream_upstream()])
        output.validate()
        return Response(content, status_code=upstream_resp.status_code, headers=resp_headers)

    return StreamingResponse(_stream_upstream(), status_code=upstream_resp.status_code,
                             headers=resp_headers)


async def _buffered_response(
    upstream_resp: httpx.Response,
    resp_headers: dict[str, str],
    capture: _UsageCapture,
    convert_stats: ConvertStats,
    compat: ResponseAdapter | None,
    decode: bool,
) -> Response:
    async with contextlib.aclosing(upstream_resp):
        if decode or upstream_resp.is_stream_consumed:
            content = await upstream_resp.aread()
        else:
            content = b"".join([chunk async for chunk in upstream_resp.aiter_raw()])
    capture.scan_buffered(content, resp_headers.get("content-encoding", ""))
    if upstream_resp.is_error:
        detail = {}
        if compat:
            with contextlib.suppress(ValueError):
                payload = json.loads(content)
                if isinstance(payload, dict) and isinstance(payload.get("error"), dict):
                    detail = payload["error"]
        logger.warning("upstream status=%s model=%s type=%.64r param=%.64r",
                       upstream_resp.status_code, capture.endpoint.model,
                       detail.get("type"), detail.get("param"))
    on_response = None
    if compat and compat.needs_restore and upstream_resp.is_success:
        on_response = compat.on_response
    if convert_stats.need_convert() or on_response:
        content = convert_response_body(content, convert_stats, on_response)
    return Response(
        content=content,
        status_code=upstream_resp.status_code,
        headers=resp_headers,
    )


def _error(status: int, message: str) -> Response:
    return Response(json.dumps({"error": {"message": message}}), status_code=status,
                    media_type="application/json")


async def _parse_request(request: Request) -> dict:
    if request.method not in WITH_BODY_METHODS:
        raise ValueError("model is required in a POST or PUT request body")
    try:
        data = await request.json()
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise ValueError("request body is not valid JSON") from exc
    if not isinstance(data, dict):
        raise ValueError("request body must be a JSON object")
    model = data.get("model")
    if not isinstance(model, str) or not model:
        raise ValueError("request body must contain a top-level 'model' string field")
    return data


async def _forward(
    client: httpx.AsyncClient,
    request: httpx.Request,
    capture: _UsageCapture,
    conversion: ConvertStats,
    compat: ResponseAdapter | None,
) -> Response:
    """Use the same decoding decision for headers, conversion and usage capture."""
    try:
        upstream = await client.send(request, stream=True)
        decode = conversion.need_convert() or compat is not None
        headers = {k: v for k, v in upstream.headers.items() if k.lower() not in HOP_BY_HOP_HEADERS}
        if decode:
            headers.pop("content-encoding", None)

        if "text/event-stream" in headers.get("content-type", ""):
            response = await _sse_response(upstream, headers, capture, conversion, compat, decode)
        else:
            response = await _buffered_response(upstream, headers, capture, conversion, compat, decode)
    except httpx.HTTPError as exc:
        logger.error("upstream request failed for %s %s (model=%s): %s: %s",
                     request.method, request.url, capture.endpoint.model, type(exc).__name__, exc)
        if isinstance(exc, httpx.ReadTimeout):
            response = _error(504, "upstream read timed out")
        else:
            response = _error(502, "failed to reach upstream")
    except (ConversionFailed, ValueError) as exc:
        logger.warning("response conversion failed model=%s: %s", capture.endpoint.model, exc)
        response = _error(502, str(exc))

    # A live stream owns its usage record until the generator closes.
    if not isinstance(response, StreamingResponse):
        capture.record(response.status_code)
    return response


def build_app(
    config: GatewayConfig,
    client: httpx.AsyncClient | None = None,
    config_path: str | Path | None = None,
    stats_db_path: str | Path | None = None,
    watcher_cache_path: str | Path | None = None,
    watcher_interval: float = 12 * 3600,
    prompts_dir: str | Path | None = None,
) -> FastAPI:

    logger.setLevel(logging.INFO)
    if not logger.handlers:
        logger.addHandler(logging.StreamHandler())
    if config.debug_log:
        logger.setLevel(logging.DEBUG)

    store = ConfigStore(config, config_path=config_path)
    db_path: Path | None = None
    if stats_db_path is not None:
        db_path = Path(stats_db_path)
    elif config_path is not None:
        db_path = Path(config_path).parent / "usage.db"
    stats_db: StatsDb | None = None
    if db_path is not None:
        try:
            stats_db = StatsDb(db_path)
        except Exception as e:
            raise StoreError(f"failed to open stats database at {db_path}; usage stats disabled") from e

    def _pricing_resolver(model_name: str) -> Pricing | None:
        for ep in store.config.endpoints:
            if ep.model == model_name:
                return resolve_pricing(ep.pricing)
        return None

    cost_worker = CostWorker(stats_db, _pricing_resolver) if stats_db is not None else None
    own_client = client is None
    http_client = (
        client
        if client is not None
        else httpx.AsyncClient(timeout=UPSTREAM_TIMEOUT)
    )
    proxied_clients: dict[str, httpx.AsyncClient] = {}

    def upstream_client_for(socks5_proxy: str | None) -> httpx.AsyncClient:
        if not socks5_proxy:
            return http_client
        proxied = proxied_clients.get(socks5_proxy)
        if proxied is None:
            proxied = httpx.AsyncClient(
                proxy=socks5_proxy,
                timeout=UPSTREAM_TIMEOUT,
            )
            proxied_clients[socks5_proxy] = proxied
        return proxied

    # Read-only mode (no config_path) never starts the watcher: it could not
    # persist models_news anyway. The baseline cache path is resolved here —
    # once — so the watcher and the admin fetch-models route always share the
    # same file (passing None from __main__ must not silently split them).
    if watcher_cache_path is not None:
        watcher_cache: Path | None = Path(watcher_cache_path)
    elif config_path is not None:
        watcher_cache = default_cache_path()
    else:
        watcher_cache = None
    model_watcher = (
        ModelWatcher(
            store,
            http_client,
            interval=watcher_interval,
            cache_path=watcher_cache,
            http_client_for=upstream_client_for,
        )
        if config_path is not None else None
    )

    @contextlib.asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        if cost_worker is not None:
            cost_worker.start()
        if model_watcher is not None:
            model_watcher.start()
        yield
        if model_watcher is not None:
            model_watcher.stop()
        if cost_worker is not None:
            cost_worker.stop(timeout=2.0)
        if stats_db is not None:
            stats_db.close()
        for proxied in proxied_clients.values():
            await proxied.aclose()
        if own_client:
            await http_client.aclose()

    app = FastAPI(title="llm-gateway", docs_url=None, redoc_url=None, lifespan=lifespan)
    app.state.stats_db = stats_db
    app.state.cost_worker = cost_worker
    app.state.model_watcher = model_watcher
    app.state.watcher_cache_path = watcher_cache
    # Template body reads are lazy, so a missing/broken prompt store never
    # fails boot. Task 6 (proxy path) reuses this same object.
    prompt_store = PromptTemplateStore(
        prompts_dir if prompts_dir is not None else DEFAULT_PROMPTS_DIR
    )
    app.state.prompt_templates = prompt_store

    # Must be registered before the catch-all route so it is matched first.
    @app.api_route("/v1/models", methods=["GET", "HEAD"])
    async def models_list() -> Response:
        return Response(
            content=json.dumps(
                {"data": [{"id": name, "type": "model"} for name in store.router.list_models()]}
            ),
            media_type="application/json",
        )

    register_admin_routes(app, store, http_client=http_client,
                          http_client_for=upstream_client_for,
                          watcher_cache_path=watcher_cache,
                          model_watcher=model_watcher,
                          prompt_store=prompt_store)
    register_stats_routes(app, stats_db)

    @app.api_route(
        "/{full_path:path}",
        methods=["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
    )
    async def proxy_request(request: Request) -> Response:
        path = request.url.path
        try:
            # Reject unsupported paths before parsing potentially binary request bodies.
            source_format = require_supported(path)
            data = await _parse_request(request)
            model = data["model"]
            endpoint = store.router.route(model)
        except UnsupportedPath:
            return _error(
                501, f"unsupported path '{path}': this gateway only proxies "
                "/v1/messages, /v1/responses , /v1/chat/completions and /v1/models",
            )
        except ValueError as exc:
            return _error(400, str(exc))
        except ModelNotFoundError:
            return _error(404, f"model '{model}' is not configured")

        # final url
        convert_stats = get_convert_stats(path, endpoint.protocol, source_format, endpoint.capabilities)
        upstream_path_ = convert_stats.get_target_path()
        if endpoint.base_url.find("/v1") >= 0:
            upstream_path_ = upstream_path_.replace("/v1", "")
        upstream_url = endpoint.base_url + upstream_path_
        if request.url.query:
            upstream_url += "?" + request.url.query

        # final headers
        origin_headers = {k.lower(): v for k, v in request.headers.items()}
        headers = _rewrite_headers(origin_headers, endpoint, store.config.api_key)

        final_protocol = convert_stats.target or convert_stats.source
        compat = for_model(endpoint.capabilities, final_protocol)
        try:
            if compat:
                compat.prepare(data, convert_stats.source)
            body = protocol_convert(convert_stats, data)
            await _rewrite_body(app, endpoint, body, convert_stats, store.config.extra_body)
            if compat:
                compat.finalize(body, final_protocol)
        except (ConversionFailed, ValueError) as exc:
            return _error(400, str(exc))

        if store.config.debug_log:
            qs = "?" + request.url.query if request.url.query else ""
            logger.debug("request: %s %s%s, model: %s", request.method, path, qs, model)
            _debug_log_request(origin_headers, headers, json.loads(await request.body()), body)

        client = upstream_client_for(endpoint.socks5_proxy)
        upstream = client.build_request(request.method, upstream_url, headers=headers,
                                        content=json.dumps(body).encode())
        capture = _UsageCapture(
            stats_db=stats_db,
            endpoint=endpoint,
            start_time=time.monotonic(),
            client_protocol=convert_stats.source.value,
            upstream_protocol=final_protocol.value,
            reasoning_effort=_reasoning_effort(body),
        )
        return await _forward(client, upstream, capture, convert_stats, compat)

    return app
