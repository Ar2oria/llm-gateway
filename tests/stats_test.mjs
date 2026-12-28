// Day statistics use model maps, unlike the flat overview rows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const js = readFileSync(new URL("../gateway/static/dashboard.js", import.meta.url), "utf8");
const source = js.split("// USAGE-START")[1].split("// USAGE-END")[0];
const { analyzeDay, metricView, tpsWidths, endpointSeries, tpsText, latency, durationText } = new Function(
  source + "\nreturn { analyzeDay, metricView, tpsWidths, endpointSeries, tpsText, latency, durationText }",
)();
const a = "provider/test,a";
const b = "__proto__";
const minutes = [
  { ts: 60, tokens: { [a]: { input: 4, cache_read: 4, cache_write: 2, output: 10 } }, costs: { [a]: 0 } },
  { ts: 120, tokens: { [b]: { input: 0, cache_read: 2, cache_write: 0, output: 1 } }, costs: { [b]: 0.75 } },
];
const day = analyzeDay([a, b], minutes);
// Overall prompt hit rate is weighted by prompt tokens, not by model or minute.
assert.equal(day.total.tokens, 23);
assert.equal(day.total.hit, 0.5);
assert.equal(day.total.cost, 0.75);
assert.equal(day.models[0].hit, 0.4);
assert.deepEqual(day.points.map((p) => p.tokens), [20, 3]);
assert.deepEqual(day.points.map((p) => p.active), [1, 1]);
// The zero-cost leader disappears from the cost ring, without recoloring the other model.
const { shares: tokens } = metricView(day, "tokens");
const { shares: costs } = metricView(day, "cost");
assert.deepEqual(tokens.map((m) => m.name), [a, b]);
assert.deepEqual(tokens[0].values, [20, 0]);
assert.equal(tokens[1].share, 3 / 23);
assert.deepEqual(costs.map((m) => m.name), [b]);
assert.equal(costs[0].index, tokens[1].index);
assert.equal(costs[0].share, 1);
assert.deepEqual(costs[0].values, [0, 0.75]);
// Selecting one model narrows only the trend. The ring still shows all models.
const focused = metricView(day, "tokens", b);
assert.deepEqual(focused.shares, tokens);
assert.deepEqual(focused.trend, [tokens[1]]);
assert.deepEqual(metricView(day, "cost", a).trend, costs);
assert.deepEqual(metricView(analyzeDay([a], minutes.slice(0, 1)), "cost").trend, []);
const empty = analyzeDay([], []);
assert.equal(empty.total.hit, null);
assert.deepEqual(metricView(empty, "tokens").shares, []);
// A logarithmic scale makes slower models visible, without changing their order.
assert.deepEqual(tpsWidths([100, 10, 1], false), [100, 10, 1]);
const widths = tpsWidths([100, 10, 1], true);
assert.ok(widths[0] === 100 && widths[1] > widths[2] && widths[2] > 1);
assert.deepEqual(tpsWidths([0], true), [0]);
// A request can have an estimated speed or no usable speed at all.
assert.equal(tpsText({ tps: 100, tps_estimated: true }), "≈100.0");
assert.equal(tpsText({ tps: 66.7, tps_estimated: false }), "66.7");
assert.equal(tpsText({ tps: null }), "—");
assert.equal(tpsText({ tps: 42 }), "42.0");
assert.equal(latency({ avg_ttft_ms: 300.5 }), "301 ms");
assert.equal(durationText(null), "—");
assert.equal(durationText(0), "0 ms");
assert.equal(durationText(500), "500 ms");
assert.equal(durationText(12350), "12.35 s");
// Endpoint summary sparklines and the expanded chart must use the same time buckets.
const rows = [
  { ts: 120, model: b, input: 2, cache_read: 0, cache_write: 0, output: 1 },
  { ts: 60, model: a, input: 0, cache_read: 3, cache_write: 1, output: 0 },
  { ts: 60, model: b, input: 1, cache_read: 0, cache_write: 0, output: 2 },
];
const series = endpointSeries(rows, "minute", 120);
assert.deepEqual(series.map((s) => s.tokens), [7, 3]);
assert.deepEqual(series.map((s) => s.byModel[b]), [3, 3]);
assert.equal(series[0].hit, 0.6);
assert.deepEqual(endpointSeries([], "day", 120), []);
const merged = endpointSeries(rows.map((r) => ({ ...r, ts: r.ts - 60 })), "minute", 1);
assert.equal(merged.length, 1);
assert.equal(merged[0].byModel[b], 6);
assert.equal(merged[0].hit, 3 / 7);
console.log("Detailed statistics tests passed");
