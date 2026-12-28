// Exercise the pure transformations shipped in the dashboard.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const js = readFileSync(new URL("../gateway/static/dashboard.js", import.meta.url), "utf8");
const source = js.split("// USAGE-START")[1].split("// USAGE-END")[0];
const {
  summarize,
  groupUsage,
  chartBuckets,
  endpointLabel,
  flowSeries,
  nextFlowDimension,
  flowLayout,
  terrainSlice,
  blendFlow,
} = new Function(
  source +
    "\nreturn {summarize, groupUsage, chartBuckets, endpointLabel, flowSeries, nextFlowDimension, flowLayout, terrainSlice, blendFlow}",
)();
const base = {
  base_url: "https://old.test",
  model: "__proto__",
  bucket: "2026-10-12T01:00",
  input: 10,
  cache_read: 5,
  cache_write: 5,
  output: 12,
  cost: 0.25,
  calls: 3,
  pending: 0,
};
const other = {
  ...base,
  base_url: "https://now.test",
  bucket: "2026-10-12T01:01",
  input: 0,
  cache_read: 10,
  cache_write: 0,
  output: 1,
  calls: 1,
  pending: 1,
  cost: 0,
};
const rows = [base, other];
assert.equal(summarize(rows).hit, 0.5);
assert.equal(summarize(rows).tokens, 43);
assert.equal(summarize(rows).pending, 1);
assert.equal(summarize([]).hit, null);
const points = groupUsage(rows, "base_url", ["https://new.test"]);
assert.equal(points.length, 3);
assert.equal(points[0].name, base.base_url);
assert.equal(points[2].calls, 0);
assert.equal(groupUsage(rows, "model")[0].calls, 4);
assert.equal(groupUsage(rows, "model")[0].cost, 0.25);
assert.equal(chartBuckets(rows, "minute").length, 2);
assert.equal(chartBuckets([base, base], "minute")[0].calls, 6);
assert.equal(chartBuckets([], "day").length, 0);
const sparse = chartBuckets([base, { ...other, bucket: "2026-10-12T11:00" }], "minute");
assert.ok(sparse.length > 2 && sparse.length <= 121);
assert.equal(sparse[1].calls, 0);
assert.equal(sparse[1].hit, null);
assert.equal(sparse.at(-1).calls, 1);
assert.equal(
  chartBuckets(
    [
      { ...base, bucket: "2026-10-01" },
      { ...other, bucket: "2026-10-04" },
    ],
    "day",
  ).length,
  4,
);
assert.equal(endpointLabel("https://example.com:8081/v1"), "example.com:8081/v1");
const flow = flowSeries(rows, "minute", "parts");
assert.equal(flow.tracks.length, 4);
assert.equal(
  flow.tracks.reduce((s, t) => s + t.total, 0),
  43,
);
assert.equal(flow.tracks.find((t) => t.name === "缓存读").total, 15);
assert.equal(flow.buckets.length, 1);
assert.deepEqual(flowSeries([], "hour", "model").tracks, []);
const multi = Array.from({ length: 7 }, (_, i) => ({ ...base, model: "m/" + i, output: i }));
const byModel = flowSeries(multi, "hour", "model");
assert.equal(byModel.tracks.length, 4);
assert.equal(byModel.tracks[3].name, "其他模型");
assert.equal(
  byModel.tracks.reduce((s, t) => s + t.total, 0),
  summarize(multi).tokens,
);
const byEndpoint = flowSeries([base, { ...other, bucket: "2026-10-12T02:00" }], "minute", "base_url");
assert.equal(byEndpoint.buckets.length, 5);
assert.equal(byEndpoint.tracks[0].values[1], 0);
assert.deepEqual(byEndpoint.tracks[1].values, [0, 0, 0, 0, 11]);
assert.equal(nextFlowDimension("base_url"), "model");
assert.equal(nextFlowDimension("model"), "parts");
assert.equal(nextFlowDimension("parts"), "base_url");
const one = flowLayout(flowSeries(rows, "minute", "model").tracks);
const four = flowLayout(flow.tracks);
const half = blendFlow(one, four, 0.5);
// One projection for both edges, each crest and the front time axis.
for (const layout of [one, four, half]) {
  const far = terrainSlice(layout[0], 0);
  const near = terrainSlice(layout.at(-1), 1);
  assert.equal(far.y, 94);
  assert.equal(near.y, 262);
  assert.ok(far.x > near.x && far.width < near.width);
  for (const [i, row] of layout.entries()) {
    const back = terrainSlice(row, 0);
    const top = terrainSlice(row, 0.25);
    const front = terrainSlice(row, 1);
    assert.ok(back.y < top.y && top.y < front.y);
    assert.equal(back.scale, 0);
    assert.equal(top.scale, 1);
    assert.equal(front.scale, 0);
    if (i) assert.deepEqual(back, terrainSlice(layout[i - 1], 1));
  }
}
assert.equal(half.length, 4);
assert.equal(half[0].y, (one[0].y + four[0].y) / 2);
assert.equal(half[1].opacity, 0.5);
assert.equal(half[1].levels[0], four[1].levels[0] / 2);
assert.deepEqual(blendFlow(half, one, 0), half);
assert.deepEqual(blendFlow(half, one, 1), one);
assert.deepEqual(flowLayout([]), []);
console.log("Dashboard usage tests passed");

const sub = { ...base, base_url: "subscription://codex", model: "gpt-5.4" };
assert.equal(endpointLabel(sub.base_url), "Codex 官方订阅");
const { usageCost, providerModelCount } = new Function(
  source + "\nreturn {usageCost, providerModelCount}",
)();
const imported = summarize([sub]);
assert.equal(usageCost(imported), "≈$0.25");
assert.equal(usageCost(summarize([base, sub])), "≈$0.50");
assert.equal(usageCost(summarize([{ ...sub, cost: 0 }])), "未计价");
assert.equal(usageCost(summarize([base])), "$0.25");
assert.equal(providerModelCount({ name: sub.base_url }, [sub, sub, base]), 1);
assert.equal(providerModelCount({ name: base.base_url }, [sub, base]), "历史");

const { performanceRows, rankedPerformance } = new Function(
  source + "\nreturn {performanceRows, rankedPerformance}",
)();
const apiSame = { ...sub, base_url: "https://proxy", calls: 12 };
const subSample = { model: sub.model, base_url: sub.base_url, tps_estimated: true,
  tps: 41, avg_ttft_ms: 90, samples: 5 };
const apiSample = { model: sub.model, tps: 85, avg_ttft_ms: 200, samples: 5 };
const same = performanceRows([apiSame, sub, sub], [subSample, apiSample], ["idle", sub.model]);
assert.equal(same.length, 3);
assert.deepEqual(same.map(r => [r.name, r.calls, r.speed?.tps, r.sourceUrl]), [
  [sub.model, 12, 85, "https://proxy"], [sub.model, 6, 41, "subscription://codex"], ["idle", 0, undefined, ""],
]);
assert.equal(performanceRows([apiSame], [subSample])[0].speed, undefined);
assert.equal(performanceRows([sub], [apiSample])[0].speed, undefined);
assert.deepEqual(rankedPerformance(same, "ttft").map(r => r.speed.tps), [41, 85]);
assert.deepEqual(rankedPerformance(same, "tps").map(r => r.speed.tps), [85, 41]);
const lowTraffic = Array.from({length: 4}, (_, i) =>
  ({ name: "model" + i, calls: 5 - i, speed: { tps: 100 + i } }));
assert.deepEqual(rankedPerformance([...same, ...lowTraffic], "tps").map(r => r.speed.tps),
  [102, 101, 100, 85, 41]);

const { shareContents } = new Function("escapeHtml", source + "\nreturn {shareContents}")(
  text => String(text).replaceAll("<", "&lt;"),
);
const pieces = [
  { name: "model<a", index: 2, value: 75000001, color: "blue" },
  { name: "其他模型", index: -1, value: 24999999, color: "red" },
];
const donut = shareContents(pieces, 100000000, false);
assert.match(donut, /<circle data-index="2"/);
assert.match(donut, /<circle data-index="-1"/);
assert.ok(donut.includes("model&lt;a · 75,000,001 Token · 75.0%"));
assert.ok(donut.includes("其他模型 · 24,999,999 Token · 25.0%"));
assert.ok(donut.includes("100,000,000 Token"));
const dollar = shareContents([{ ...pieces[0], value: 0.125 }], 0.125, true);
assert.ok(dollar.includes("$0.125000 · 100.0%"));
