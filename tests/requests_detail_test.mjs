// Pure-function tests for request-detail columns, labels and pagination.
// Run: node tests/requests_detail_test.mjs

import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const html = readFileSync(new URL("../gateway/static/admin.html", import.meta.url), "utf8");
const m = html.match(/\/\/ REQUESTS-DETAIL-START([\s\S]*?)\/\/ REQUESTS-DETAIL-END/);
if (!m) {
  console.error("FAIL: REQUESTS-DETAIL markers not found in admin.html — helpers not implemented yet");
  process.exit(1);
}

const dashboard = readFileSync(new URL("../gateway/static/dashboard.js", import.meta.url), "utf8");
const formatters = dashboard.split("// USAGE-START")[1].split("// USAGE-END")[0];
const { protocolFlowLabel, reasoningEffortLabel, requestBatch, requestColumns } =
  new Function(formatters + "\n" + m[1] +
    "\nreturn { protocolFlowLabel, reasoningEffortLabel, requestBatch, requestColumns };")();

const defaults = ["时间", "模型", "思考强度", "总耗时", "总 Token"];
const labels = keys => requestColumns(keys).map(col => col.label);
assert.deepEqual(labels([]), defaults);
assert.deepEqual(labels(["tps", "ttft_ms", "tps", "unknown"]), [...defaults, "TTFT", "TPS"]);
assert.deepEqual(labels(["status"]), [...defaults, "状态"]);
assert.deepEqual(labels(["status", "base_url", "ttft_ms"]),
  ["时间", "接入点", "模型", "思考强度", "总耗时", "总 Token", "TTFT", "状态"]);
assert.deepEqual(labels([]), defaults);

const item = {
  ts: new Date(2026, 0, 2, 3, 4, 5).getTime() / 1000,
  base_url: "https://upstream.example", model: "m1", reasoning_effort: "high", duration_ms: 5000, ttft_ms: null,
  tps: 100, tps_estimated: true, input_tokens: 1000, cache_read_tokens: 300,
  cache_write_tokens: 20, output_tokens: 200, cost_usd: null,
};
assert.equal(requestColumns(["base_url"])[1].value(item), "https://upstream.example");
assert.deepEqual(requestColumns(["ttft_ms", "tps", "cost_usd"]).map(col => col.value(item)),
  ["2026-01-02 03:04:05", "m1", "high", "5.00 s", "1,520", "—", "≈100.0", "—"]);

// New requests arrive at the front while we scroll through older records.
const first = requestBatch(0, null, { total: 5, items: [5, 4] });
assert.deepEqual(first, { items: [5, 4], offset: 2, more: true });
const next = requestBatch(first.offset, 5, { total: 6, items: [4, 3] });
assert.deepEqual(next, { items: [3], offset: 4, more: true });
assert.deepEqual(requestBatch(next.offset, 6, { total: 6, items: [2, 1] }),
  { items: [2, 1], offset: 6, more: false });
assert.deepEqual(requestBatch(2, 5, { total: 8, items: [6, 5] }),
  { items: [], offset: 5, more: true });
assert.equal(requestBatch(0, null, { total: 0, items: [] }).more, false);

let failed = 0;
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { console.log("ok  " + name); }
  else { console.log("FAIL " + name + "\n  actual:   " + a + "\n  expected: " + e); failed++; }
}

eq("converted protocol flow",
  protocolFlowLabel({ client_protocol: "anthropic_messages", upstream_protocol: "openai_chat" }),
  "anthropic_messages → openai_chat");
eq("same protocol still shows flow",
  protocolFlowLabel({ client_protocol: "openai_responses", upstream_protocol: "openai_responses" }),
  "openai_responses → openai_responses");
eq("missing protocols for historical row", protocolFlowLabel({}), "—");
eq("partial protocol metadata", protocolFlowLabel({ upstream_protocol: "openai_chat" }), "openai_chat");

eq("reasoning effort", reasoningEffortLabel({ reasoning_effort: "xhigh" }), "xhigh");
eq("budget-formatted effort", reasoningEffortLabel({ reasoning_effort: "budget:4096" }), "budget:4096");
eq("missing reasoning effort", reasoningEffortLabel({ reasoning_effort: null }), "—");

if (failed) { console.error("\n" + failed + " test(s) failed"); process.exit(1); }
console.log("all ok");

const subscription = { ...item, base_url: "subscription://codex", status: 200, cost_usd: 0.001 };
const values = Object.fromEntries(requestColumns(["base_url", "cost_usd", "status"])
  .map(c => [c.label, c.value(subscription)]));
assert.equal(values["接入点"], "Codex 官方订阅");
assert.equal(values["状态"], 200);
assert.equal(values["成本"], "≈$0.001000");
assert.equal(requestColumns(["cost_usd"]).at(-1).value({ ...subscription, cost_usd: 0 }), "未计价");
assert.equal(requestColumns(["status"]).at(-1).value({ ...item, status: 502 }), 502);
