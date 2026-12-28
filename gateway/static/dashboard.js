"use strict";

const $ = (s) => document.querySelector(s);
const paths = {
  logo: "M3 17V7l9-5 9 5v10l-9 5-4-2.2 M3 7l9 5 9-5 M12 12v10 M3 12l5 2.8v5",
  home: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  server: "M3 4h18v6H3zM3 14h18v6H3zM6 7h1M6 17h1",
  cube: "M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5",
  chart: "M3 3v18h18M8 16v-5M13 16V5M18 16V8",
  log: "M4 3h16v18H4z M8 8h8M8 12h8M8 16h4",
  plus: "M12 5v14M5 12h14",
  cycle: "M20 9a8 8 0 0 0-14-3L3 9m0-5v5h5M4 15a8 8 0 0 0 14 3l3-3m0 5v-5h-5",
  refresh: "M20 10a8 8 0 1 0-1 7M20 4v6h-6",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6",
  copy: "M9 9h11v12H9z M15 6V3H4v12h2",
  edit: "M4 16L17 3l4 4L8 20l-5 1zM14 6l4 4",
  arrow: "M5 12h14M13 6l6 6-6 6",
  moon: "M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14z",
  sun: "M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1 1M18 18l1 1M5 19l1-1M18 6l1-1",
  screen: "M2 4h20v13H2zM12 17v4M8 21h8",
  get: "M12 3v12M7 10l5 5 5-5M3 15v5h18v-5",
  close: "M6 6l12 12M18 6L6 18",
  dollar: "M12 2v20M17 6H9a3 3 0 0 0 0 6h6a3 3 0 0 1 0 6H6",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2",
  stack: "M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5",
};
function icon(id, size = 16) {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[id]}"/></svg>`;
}
const mark = `<svg width="30" height="30" viewBox="0 0 32 32" fill="currentColor"><path d="M1 22 12 4h7L8 22zM9 28 24 4h7L16 28zM22 28l6-10h4l-6 10z"/></svg>`;

// USAGE-START
const CODEX_URL = "subscription://codex";
const subscriptionNote = "含订阅 API 等价估算，未计价项不计入";
const endpointName = (url) => url === CODEX_URL ? "Codex 官方订阅" : url;
function providerModelCount(provider, rows) {
  if (provider.name !== CODEX_URL) return provider.config?.models.length ?? "历史";
  return new Set(rows.filter(r => r.base_url === CODEX_URL).map(r => r.model)).size;
}
function usageCost(sum, digits = 2) {
  if (sum.subscriptionOnly && sum.tokens && !sum.cost) return "未计价";
  return (sum.has_subscription ? "≈" : "") + money(sum.cost, digits);
}
function summarize(records) {
  const sum = { calls: 0, input: 0, cache_read: 0, cache_write: 0, output: 0, cost: 0, pending: 0 };
  for (const item of records) {
    sum.calls += item.calls ?? 0;
    sum.input += item.input;
    sum.output += item.output;
    sum.cache_read += item.cache_read;
    sum.cache_write += item.cache_write;
    sum.cost += item.cost ?? 0;
    sum.pending += item.pending ?? 0;
  }
  const prompt = sum.input + sum.cache_read + sum.cache_write;
  if (records.some(r => r.base_url === CODEX_URL)) {
    sum.has_subscription = true;
    sum.subscriptionOnly = records.every(r => r.base_url === CODEX_URL);
  }
  return { ...sum, tokens: prompt + sum.output, hit: prompt ? sum.cache_read / prompt : null };
}

// The day API returns sparse model maps. Keep one index per model across
// metrics, even if a model has no price or the speed ranking is different.
function analyzeDay(names, buckets) {
  const models = names.map((name, index) => {
    const samples = buckets.map((b) => {
      if (!Object.hasOwn(b.tokens, name)) return null;
      const t = b.tokens[name];
      return {
        ...t,
        tokens: t.input + t.cache_read + t.cache_write + t.output,
        cost: b.costs[name] ?? 0,
      };
    });
    return { name, index, samples, ...summarize(samples.filter(Boolean)) };
  });
  const points = buckets.map((b, i) => {
    const items = models.map((m) => m.samples[i]).filter(Boolean);
    return { ts: b.ts, active: items.length, ...summarize(items) };
  });
  return { models, points, total: summarize(models) };
}

function metricView(day, key, selected) {
  const shares = day.models
    .filter((model) => model[key] > 0)
    .sort((a, b) => b[key] - a[key])
    .map((model) => ({
      name: model.name,
      index: model.index,
      share: model[key] / day.total[key],
      values: model.samples.map((sample) => sample?.[key] ?? 0),
    }));
  const focus = shares.find((m) => m.name === selected);
  return { shares, focus, trend: focus ? [focus] : shares };
}

function tpsWidths(values, log) {
  const positive = values.filter((v) => v > 0);
  if (!positive.length) return values.map(() => 0);
  const base = Math.ceil(Math.log10(Math.min(...positive))) - 1;
  const scale = (v) => (log && v > 0 ? Math.log10(v) - base : v);
  const max = scale(Math.max(...positive));
  return values.map((v) => (scale(v) / max) * 100);
}

function endpointSeries(rows, unit, limit) {
  const count = new Set(rows.map((r) => r.ts)).size;
  const width = Math.max(1, Math.ceil(count / limit)) * { minute: 60, hour: 3600, day: 86400 }[unit];
  const groups = new Map();
  for (const row of rows) {
    const ts = Math.floor(row.ts / width) * width;
    if (!groups.has(ts)) groups.set(ts, []);
    groups.get(ts).push(row);
  }
  return Array.from(groups, ([ts, items]) => {
    const byModel = Object.create(null);
    for (const t of items) {
      byModel[t.model] = (byModel[t.model] || 0) + t.input + t.cache_read + t.cache_write + t.output;
    }
    return { ts, byModel, ...summarize(items) };
  }).sort((a, b) => a.ts - b.ts);
}

function groupUsage(records, key, include = []) {
  const groups = new Map(include.map((name) => [name, []]));
  for (const record of records) {
    const name = record[key];
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(record);
  }
  return Array.from(groups, ([name, items]) => ({ name, ...summarize(items) })).sort(
    (a, b) => b.calls - a.calls,
  );
}
// Ordinary endpoints share one sample pool per model. Codex estimates
// keep a separate identity throughout ranking and drill-down.
function performanceRows(records, speeds, include = []) {
  const api = [], sub = [], urls = new Map();
  for (const row of records) {
    if (row.base_url === CODEX_URL) sub.push(row);
    else {
      api.push(row);
      if (!urls.has(row.model)) urls.set(row.model, row.base_url);
      else if (urls.get(row.model) !== row.base_url) urls.set(row.model, "");
    }
  }
  const subscriptions = groupUsage(sub, "model");
  const subNames = new Set(subscriptions.map(g => g.name));
  const ordinary = groupUsage(api, "model", include.filter(name => !subNames.has(name)));
  const apiSpeed = new Map(), subSpeed = new Map();
  for (const p of speeds) (p.base_url === CODEX_URL ? subSpeed : apiSpeed).set(p.model, p);
  return [...ordinary, ...subscriptions].map(g => ({
    ...g,
    speed: (g.subscriptionOnly ? subSpeed : apiSpeed).get(g.name),
    sourceUrl: g.subscriptionOnly ? CODEX_URL : subNames.has(g.name) ? urls.get(g.name) || "" : "",
  })).sort((a, b) => b.calls - a.calls);
}
function rankedPerformance(rows, sort) {
  return rows.filter(r => r.speed).slice(0, 5).sort((a, b) =>
    sort === "tps" ? b.speed.tps - a.speed.tps
      : (a.speed.avg_ttft_ms ?? Infinity) - (b.speed.avg_ttft_ms ?? Infinity));
}
function endpointLabel(url) {
  if (url === CODEX_URL) return endpointName(url);
  try {
    const u = new URL(url);
    return u.host + u.pathname.replace(/\/$/, "");
  } catch {
    return url;
  }
}
// Rebucket wall-clock labels emitted in server local time. Preserve totals across
// gaps in the series and never average percentages from unequal prompt sizes.
function chartBuckets(records, unit, minStep = 1) {
  if (!records.length) return [];
  // Treat server-local clock labels as a regular grid, independent of browser timezone.
  const stamp = (s) => Date.parse(s.length === 10 ? s : s + ":00Z") / 60000;
  const start = stamp(records[0].bucket);
  const end = stamp(records[records.length - 1].bucket);
  const base = { minute: 1, hour: 60, day: 1440 }[unit];
  const width = Math.ceil((end - start + base) / (120 * base));
  const step = Math.max(minStep, base * ([1, 2, 5, 10, 15, 30, 60].find((n) => n >= width) || width));
  const floor = (time) => Math.floor(time / step) * step;
  const grouped = new Map();
  for (let time = floor(start); time <= end; time += step) grouped.set(time, []);
  for (const row of records) grouped.get(floor(stamp(row.bucket))).push(row);
  return Array.from(grouped, ([time, items]) => ({
    bucket: new Date(time * 60000).toISOString().slice(0, unit === "day" ? 10 : 16),
    step,
    items,
    ...summarize(items),
  }));
}

// Keep the three busiest series separate. Materialize "other" for every
// bucket so the overview and pointer readout always reconcile with the total.
function flowSeries(records, unit, dimension) {
  const buckets = chartBuckets(records, unit, unit === "minute" ? 15 : 1);
  const tracks = [];
  if (dimension === "parts") {
    for (const [field, name] of [
      ["cache_read", "缓存读"],
      ["input", "输入"],
      ["output", "输出"],
      ["cache_write", "缓存写"],
    ]) {
      const values = buckets.map((b) => b[field]);
      const total = values.reduce((sum, value) => sum + value, 0);
      if (total > 0) tracks.push({ name, total, values });
    }
  } else {
    const groups = groupUsage(records, dimension)
      .filter((g) => g.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens);
    const byBucket = buckets.map(
      (b) => new Map(groupUsage(b.items, dimension).map((g) => [g.name, g.tokens])),
    );
    const count = groups.length > 4 ? 3 : groups.length;
    for (const g of groups.slice(0, count)) {
      tracks.push({
        name: dimension === "base_url" ? endpointLabel(g.name) : g.name,
        total: g.tokens,
        values: byBucket.map((values) => values.get(g.name) || 0),
      });
    }
    if (groups.length > count) {
      const values = buckets.map((b, i) => b.tokens - tracks.reduce((sum, g) => sum + g.values[i], 0));
      tracks.push({
        name: dimension === "model" ? "其他模型" : "其他接入点",
        total: values.reduce((sum, v) => sum + v, 0),
        values,
      });
    }
  }
  return { buckets, tracks };
}
const flowDimensions = { base_url: "按接入点", model: "按模型", parts: "按构成" };
function nextFlowDimension(key) {
  const order = Object.keys(flowDimensions);
  return order[(order.indexOf(key) + 1) % order.length];
}
// Project time along a common trapezoid. The far edge is higher, narrower
// and further to the right. Each ridge has a short back and a longer front.
const terrainBack = 94,
  terrainFront = 262;
function terrainSlice(row, fraction) {
  const y = row.y + (fraction - 0.25) * row.depth;
  const distance = terrainFront - y;
  const slope = fraction <= 0.25 ? fraction * 4 : (1 - fraction) / 0.75;
  return {
    x: 22 + distance * 0.6,
    y,
    width: 764 - distance * 0.26,
    scale: Math.sin((slope * Math.PI) / 2),
  };
}
function flowLayout(tracks) {
  if (!tracks.length) return [];
  const peak = Math.max(...tracks.flatMap((t) => t.values));
  const depth = (terrainFront - terrainBack) / tracks.length;
  const height = terrainBack + depth * 0.25 - 12;
  return tracks.map((track, i) => ({
    y: terrainBack + (i + 0.25) * depth,
    depth,
    opacity: 1,
    levels: track.values.map((v) => (Math.log1p(v) / Math.log1p(peak)) * height),
  }));
}

// The time buckets do not change between dimensions. Interpolate each height
// in place and let extra ridges rise from, or settle into, the grid.
function blendFlow(from, to, t) {
  if (t >= 1) return to;
  const mix = (a, b) => a + (b - a) * t;
  return Array.from({ length: Math.max(from.length, to.length) }, (_, i) => {
    const collapsed = { y: terrainFront, depth: 0 };
    const a = from[i] || collapsed,
      b = to[i] || collapsed;
    return {
      y: mix(a.y, b.y),
      depth: mix(a.depth, b.depth),
      opacity: mix(from[i]?.opacity ?? 0, to[i]?.opacity ?? 0),
      levels: (from[i] || to[i]).levels.map((_, j) =>
        mix(from[i]?.levels[j] ?? 0, to[i]?.levels[j] ?? 0),
      ),
    };
  });
}

const num = (v) => v.toLocaleString("en-US");
const compact = (v) =>
  v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : v >= 1000 ? (v / 1000).toFixed(1) + "K" : num(v);
const percent = (v) => (v === null ? "—" : (v * 100).toFixed(1) + "%");
const money = (v, digits = 2) => "$" + v.toFixed(v > 0 && v < 0.01 ? 6 : digits);
function shareContents(slices, total, costs) {
  const exact = v => costs ? money(v, 6) : num(v) + " Token";
  let end = 0;
  const arcs = [], labels = [];
  for (const { name, index, value, color } of slices) {
    const start = end, fraction = value / total;
    end += fraction * 100;
    const gap = slices.length === 1 ? 0 : Math.min(0.48, fraction * 24);
    const title = `${escapeHtml(name)} · ${exact(value)} · ${percent(fraction)}`;
    arcs.push(`<circle data-index="${index}" cx="50" cy="50" r="45" pathLength="100"
      stroke="${color}" stroke-dasharray="${end - start - gap} 100" stroke-dashoffset="${-start}"/>`);
    labels.push(`<button data-index="${index}" aria-label="${title}" style="--ink:${color}">
      <i></i><span>${escapeHtml(name)}</span><b>${percent(fraction)}</b></button>`);
  }
  return `<div class="share-ring">
    <svg viewBox="0 0 100 100" aria-hidden="true"><g transform="rotate(-90 50 50)" fill="none" stroke-width="10">${arcs.join("")}</g></svg>
    <div data-total="${exact(total)}"><strong>${costs ? money(total) : compact(total)}</strong><small>${costs ? "USD" : "Tokens"}</small></div>
  </div><div class="share-labels">${labels.join("")}</div>
  <div class="flow-tip share-tip" role="tooltip" hidden></div>`;
}
function tpsText(p) {
  if (p?.tps == null) return "—";
  return (p.tps_estimated ? "≈" : "") + p.tps.toFixed(1);
}
function durationText(ms) {
  return ms == null ? "—" : ms >= 1000 ? (ms / 1000).toFixed(2) + " s" : Math.round(ms) + " ms";
}
const latency = (p) => durationText(p?.avg_ttft_ms);
// USAGE-END

function dayOffset(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}
const periods = ["今日", "近 7 天", "近 30 天"];
const lengths = [1, 7, 30];
const metrics = ["请求量", "Token 用量", "预估成本", "缓存命中率"];
const metricKeys = ["calls", "tokens", "cost", "hit"];
const palette = ["#8c9cff", "#36b8ab", "#ac88ea", "#e89949", "#548dda", "#cf7199"];
const media = matchMedia("(prefers-color-scheme:dark)");
const themes = [
  { icon: "moon", label: "深色" },
  { icon: "sun", label: "浅色" },
  { icon: "screen", label: "跟随系统" },
];
let theme = 0,
  metric = null,
  period = 0;
let beginDate = todayStr(),
  endDate = todayStr(),
  detailUrl = "",
  modelFilter = [];
let overview = null,
  providers = [],
  dailySpeed = [],
  speedSort = "tps",
  speedError = false;
let sortUsage = "calls",
  ascending = false,
  costMode = false;
let pageChart = null,
  fetchId = 0;
let selectedEndpoint = "",
  modelQuery = "",
  groupedConfig = false,
  returnTab = "usage";
function applyTheme() {
  document.documentElement.dataset.dark = String(theme === 0 || (theme === 2 && media.matches));
  const css = getComputedStyle(document.body);
  Chart.defaults.color = css.getPropertyValue("--muted");
  Chart.defaults.borderColor = css.getPropertyValue("--line");
}
function changeTheme() {
  theme = (theme + 1) % themes.length;
  try {
    localStorage.setItem("admin.theme", String(theme));
  } catch {}
  applyTheme();
  render();
}
media.addEventListener("change", () => {
  if (theme === 2) {
    applyTheme();
    render();
  }
});
function action(text, handler, cls = "btn") {
  return `<button type="button" class="${cls}" onclick="${handler}">${text}</button>`;
}
function link(text, handler) {
  return action(text + " " + icon("arrow", 14), handler, "link");
}
function refreshControl() {
  return action(icon("refresh") + "刷新", "loadEndpoints()");
}

const codexApi = "/admin/api/codex-subscription";
let codexInfo = null, codexSaving = false, codexTimer;
function statsEndpoints() {
  if (!codexInfo?.enabled && !codexInfo?.models?.length) return endpoints;
  return [...endpoints, { base_url: CODEX_URL, models: codexInfo.models.map(name => ({ name })) }];
}
function subscriptionControl() {
  const { enabled, writable } = codexInfo || {};
  return `<label class="subscription-toggle">
    <input type="checkbox" role="switch" ${enabled ? "checked" : ""}
      ${!writable || codexSaving ? "disabled" : ""} onchange="toggleCodex(this.checked)">
    同步 Codex 官方订阅
  </label>`;
}
async function toggleCodex(enabled) {
  if (codexSaving) return;
  codexSaving = true;
  clearTimeout(codexTimer);
  const input = $(".subscription-toggle input");
  if (input) input.disabled = true;
  try {
    codexInfo = await api("PUT", codexApi, { enabled });
  } catch (err) {
    toast(err.message, "error");
  } finally {
    codexSaving = false;
    if (currentTab === "usage") render();
  }
}
function pollSubscription() {
  clearTimeout(codexTimer);
  if (!codexInfo?.enabled || codexInfo.state === "watching" || codexSaving) return;
  const id = fetchId;
  codexTimer = setTimeout(async () => {
    const next = await api("GET", codexApi).catch(() => null);
    if (id !== fetchId || currentTab !== "usage" || codexSaving) return;
    if (next) {
      codexInfo = next;
      if (!next.enabled || next.state === "watching") return render();
      const control = $(".subscription-toggle");
      if (control) control.outerHTML = subscriptionControl();
    }
    pollSubscription();
  }, codexInfo.state === "syncing" ? 600 : 5000);
}
function header() {
  const tab =
    currentTab === "models"
      ? "endpoints"
      : currentTab === "detail" || currentTab === "stats"
        ? "usage"
        : currentTab;
  document
    .querySelectorAll("#topbar nav button")
    .forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  $("#brand").innerHTML = mark + "<span>LLM Gateway</span>";
  const button = $("#theme");
  const current = themes[theme];
  button.innerHTML = icon(current.icon, 17) + current.label;
  button.title = `当前主题为${current.label}，点击切换到${themes[(theme + 1) % themes.length].label}`;
  button.setAttribute("aria-label", button.title);
  $("#refresh-btn").innerHTML = icon("refresh", 17);
}
function switchTab(tab, trendMetric = null) {
  metric = trendMetric;
  if (tab === "models") {
    selectedEndpoint = "";
    groupedConfig = false;
  }
  if (tab === "usage" && currentTab === "overview") {
    setDates(period);
    flowDimension = "base_url";
  }
  currentTab = tab;
  history.replaceState(null, "", "#" + tab);
  render();
  window.scrollTo(0, 0);
}
function setDates(i) {
  beginDate = dayOffset(1 - lengths[i]);
  endDate = todayStr();
}
function pickPeriod(i) {
  if (currentTab === "overview") period = i;
  setDates(i);
  render();
}
function periodsBar() {
  return (
    '<div class="period">' +
    periods
      .map((name, i) =>
        action(
          name,
          "pickPeriod(" + i + ")",
          endDate === todayStr() && beginDate === dayOffset(1 - lengths[i]) ? "on" : "",
        ),
      )
      .join("") +
    "</div>"
  );
}
function changeDate(input, begin) {
  if (!input.value || input.value > todayStr()) {
    render();
    return;
  }
  if (begin) {
    beginDate = input.value;
    if (beginDate > endDate) endDate = beginDate;
  } else {
    endDate = input.value;
    if (beginDate > endDate) beginDate = endDate;
  }
  render();
}
function dateFields() {
  return `<div class="rangebox"><input type="date" aria-label="开始日期" max="${todayStr()}" value="${beginDate}" onchange="changeDate(this,true)"><small>至</small><input type="date" aria-label="结束日期" max="${todayStr()}" value="${endDate}" onchange="changeDate(this,false)"></div>`;
}
function disposePage() {
  clearTimeout(codexTimer);
  if (stopOrbit) stopOrbit();
  stopRequests?.();
  if (pageChart) {
    pageChart.destroy();
    pageChart = null;
  }
  destroyStatsCharts();
  for (const card of cardStates) card.chart?.destroy();
  cardStates = [];
}
function render() {
  const id = ++fetchId;
  disposePage();
  refreshWaves();
  header();
  const conf = currentTab === "models" || currentTab === "endpoints";
  for (const [selector, on] of [
    ["#configuration", conf],
    ["#stats-view", currentTab === "stats"],
    ["#requests-view", currentTab === "requests"],
    ["#dashboard", !conf && currentTab !== "stats" && currentTab !== "requests"],
  ]) {
    $(selector).hidden = !on;
  }
  $("#dashboard").innerHTML = "";
  if (conf) {
    renderConfiguration();
    return;
  }
  if (currentTab === "stats") {
    loadStatsTop();
    return;
  }
  if (currentTab === "requests") {
    if (!requestsState.from || !requestsState.to) {
      requestsState.from = todayStr() + "T00:00";
      requestsState.to = todayStr() + "T23:59";
    }
    renderRequestsFilters();
    loadRequests();
    return;
  }
  if (currentTab === "overview") setDates(period);
  $("#dashboard").innerHTML = '<div class="empty">正在读取用量…</div>';
  loadDashboard(id);
}
async function loadDashboard(id) {
  const params = new URLSearchParams({ from: beginDate, to: endDate });
  const speedParams = new URLSearchParams({ date: currentTab === "overview" ? todayStr() : endDate });
  if (currentTab === "detail" && detailUrl) speedParams.set("base_url", detailUrl);
  try {
    const [data, speeds] = await Promise.all([
      api("GET", "/admin/api/stats/overview?" + params),
      currentTab === "usage"
        ? []
        : api("GET", "/admin/api/stats/model-tps?" + speedParams).catch(() => null),
    ]);
    if (id !== fetchId) return;
    overview = data;
    speedError = !speeds;
    dailySpeed = speeds || [];
    providers = groupUsage(data.rows, "base_url", [
      ...endpoints.map((e) => e.base_url),
      ...(currentTab === "detail" && detailUrl ? [detailUrl] : []),
    ]);
    const hosts = providers.map((p) => endpointLabel(p.name));
    providers.forEach((p, i) => {
      const short = p.name === CODEX_URL ? endpointName(p.name) : domainLabel(p.name);
      const matches = providers.filter((v) => domainLabel(v.name) === short);
      p.label = matches.length > 1 ? hosts[i] : short;
      p.config = endpoints.find((e) => e.base_url === p.name);
    });
    if (currentTab === "overview") homePage();
    else if (currentTab === "usage") usagePage();
    else modelPage();
  } catch (err) {
    if (id !== fetchId) return;
    disposePage();
    $("#dashboard").innerHTML =
      (currentTab === "usage" ? `<div class="usage-title"><h1>接入点用量</h1>${subscriptionControl()}</div>` : "") +
      '<div class="empty">统计暂不可用 · ' +
      escapeHtml(err.message) +
      '<div class="head">' +
      refreshControl() +
      "</div></div>";
  }
}
function pendingNote(sum) {
  return (sum.pending ? `<small class="waiting">另有 ${num(sum.pending)} 条请求待计价</small>` : "") +
    (sum.has_subscription ? `<small class="subscription-note">${subscriptionNote}</small>` : "");
}
function statValues(sum, exact = false) {
  return [
    num(sum.calls),
    exact ? num(sum.tokens) : compact(sum.tokens),
    usageCost(sum, exact ? 4 : 2),
    percent(sum.hit),
  ];
}
function summary(sum) {
  const values = statValues(sum, true);
  return (
    '<div class="summary">' +
    metrics.map((k, i) => `<div><span>${k}</span><strong>${values[i]}</strong></div>`).join("") +
    "</div>" +
    pendingNote(sum)
  );
}
function showEndpoint(i) {
  detailUrl = providers[i]?.name || "";
  modelFilter = [];
  costMode = false;
  switchTab("detail");
}
function openPerformanceModel(model, sourceUrl) {
  detailUrl = sourceUrl;
  modelFilter = [model];
  beginDate = endDate = todayStr();
  costMode = false;
  switchTab("detail");
}
function openPerformance(i) {
  const { name, sourceUrl } = homeModels()[i];
  openPerformanceModel(name, sourceUrl);
}
function performanceLabel(name, subscription) {
  return `<span>${escapeHtml(name)}</span>${subscription ? '<span class="badge sub-badge">订阅</span>' : ""}`;
}
function homeModels() {
  return rankedPerformance(performanceRows(overview.rows, dailySpeed), speedSort);
}
function speedPanel() {
  const list = homeModels(),
    max = Math.max(1, ...list.map(item => item.speed.tps));
  const heading = `<div class="group"><h2>模型性能</h2><div class="row">${action(tpsLogScale ? "对数刻度" : "线性刻度", "toggleScale()", "scale")}${link("全部模型", "showEndpoint(-1)")}</div></div>
 <div class="statrow heading"><span>模型</span><button onclick="sortSpeed('ttft')">TTFT ${speedSort === "ttft" ? "↑" : ""}</button><button onclick="sortSpeed('tps')">输出速度 (tok/s) ${speedSort === "tps" ? "↓" : ""}</button></div>`;
  if (!list.length)
    return (
      heading +
      `<div class="empty">${speedError ? "暂时无法读取模型性能" : "今日暂无足够的有效样本"}</div>`
    );
  return (
    heading +
    list
      .map(({ name, speed: p, subscriptionOnly }, i) => {
        const width = 100 * (tpsLogScale ? Math.log1p(p.tps) / Math.log1p(max) : p.tps / max);
        return `<button class="statrow" title="${escapeHtml(name)} · ${p.samples} 次采样" onclick="openPerformance(${i})"><span class="cell">${icon("cube")}${performanceLabel(name, subscriptionOnly)}</span><span>${latency(p)}</span><div class="speed"><div class="track"><div class="fill" style="width:${width}%"></div></div><span>${tpsText(p)}</span></div></button>`;
      })
      .join("") +
    '<div class="note">按请求量选取有采样的前 5 个模型 · 两项均取今日最近 5 次有效请求的中位数</div>'
  );
}
function sortSpeed(key) {
  speedSort = key;
  $("#speed").innerHTML = speedPanel();
}
function toggleScale() {
  tpsLogScale = !tpsLogScale;
  sortSpeed(speedSort);
}
function providerPanel(sum) {
  return `<section><div class="group"><h2>接入点用量</h2>${link("用量分析", "switchTab('usage')")}</div>
 <div class="statrow uses heading"><span>接入点</span><span class="calls">请求量</span><span>Token</span><span>成本</span><span>命中率</span></div>
 ${providers
   .slice(0, 4)
   .map(
     (p, i) =>
       `<button class="statrow uses" title="${escapeHtml(p.name)}" onclick="showEndpoint(${i})"><span class="cell">${icon("server")}<span>${escapeHtml(endpointLabel(p.name))}</span></span>${providerValues(p)}</button>`,
   )
   .join("")}
 <div class="statrow uses"><span>全部合计</span>${providerValues(sum)}</div>
 <div class="note">${periods[period]} · 共 ${providers.length} 个接入点${providers.length > 4 ? "，展示请求量前 4 个" : ""}</div></section>`;
}
function providerValues(p) {
  return `<span class="calls">${num(p.calls)}</span><span title="${num(p.tokens)}">${compact(p.tokens)}</span><span title="${usageCost(p, 6)}">${usageCost(p)}</span><span>${percent(p.hit)}</span>`;
}
function homePage() {
  const sum = summarize(overview.rows),
    values = statValues(sum);
  const prev = overview.previous_calls;
  const delta = prev ? (100 * (sum.calls - prev)) / prev : null;
  const points = providers.slice(0, 4);
  const change =
    delta == null
      ? ""
      : `<span class="change" style="color:var(--${delta < 0 ? "amber" : "green"})">${delta < 0 ? "↘" : "↗"} ${Math.abs(delta).toFixed(1)}%</span>`;
  const lead = `<div class="lead"><div class="between"><div class="pair"><i class="point"></i>${periods[period]}请求量</div>${periodsBar()}</div>
 <button class="value" title="查看请求量趋势" onclick="switchTab('usage', 0)">${values[0]}</button>${change}<small>${prev ? (period ? "较上个周期同期" : "较昨日同期") : "上个周期暂无请求"}</small>
 <div class="routeStats">${values
   .slice(1)
   .map(
     (s, i) =>
       `<button title="查看${metrics[i + 1]}趋势" onclick="switchTab('usage', ${i + 1})"><span class="key">${metrics[i + 1]}</span><b>${s}</b></button>`,
   )
   .join("")}</div>${pendingNote(sum)}</div>`;
  $("#dashboard").innerHTML = `<section class="route">${lead}${sceneMarkup(points, sum.calls)}</section>
    <div class="under"><section id="speed">${speedPanel()}</section>${providerPanel(sum)}</div>`;
  mountScene(points);
}

function table(headers, body) {
  return `<div class="tablewrap"><table><thead><tr>${headers.map((s) => "<th>" + s + "</th>").join("")}</tr></thead><tbody>${body || '<tr><td class="empty" colspan="' + headers.length + '">暂无数据</td></tr>'}</tbody></table></div>`;
}
function rowOpen(handler) {
  return `<tr role="button" tabindex="0" data-open onclick="${handler}" onkeydown="if(event.key==='Enter'&&event.target===this){${handler}}">`;
}
// The ridges use one shared log(1 + tokens) scale. The labels, the
// distribution ring and all readouts keep the original units.
let flowDimension = "base_url";
const flowColors = ["var(--flow-ice)", "var(--flow-lilac)", "var(--flow-mint)", "var(--flow-amber)"];

function flowLabel(bucket) {
  return bucket.replace("T", " ").slice(beginDate === endDate ? 11 : 5);
}
function flowPath(samples, width) {
  if (samples.length === 1) return `M0 0 L${width / 2} ${-samples[0]} L${width} 0`;
  const step = width / (samples.length - 1);
  let path = "M0 " + -samples[0];
  // Horizontal tangents prevent overshoot at local peaks and zero buckets.
  for (let i = 1; i < samples.length; i++) {
    const middle = ((i - 0.5) * step).toFixed(1);
    path += ` C${middle} ${-samples[i - 1]} ${middle} ${-samples[i]} ${(i * step).toFixed(1)} ${-samples[i]}`;
  }
  return path;
}

function rangeCaption() {
  if (endDate === todayStr()) {
    const i = lengths.findIndex((days) => beginDate === dayOffset(1 - days));
    if (i >= 0) return periods[i];
  }
  return beginDate === endDate ? beginDate : "所选时段";
}
function usageHero(total, flow) {
  const { buckets, tracks } = flow;
  const values = statValues(total, true);
  const modelCount = new Set(overview.rows.map((r) => r.model)).size;
  const peak = Math.max(1, ...buckets.map((b) => b.tokens));
  const spark = flowPath(
    buckets.map((b) => Math.round((34 * b.tokens) / peak)),
    320,
  );
  const step = buckets[0]?.step;
  const interval =
    step >= 1440 ? step / 1440 + " 天" : step >= 60 ? step / 60 + " 小时" : step + " 分钟";
  const stat = (i) =>
    `<button aria-pressed="${metric === i}" title="查看${metrics[i]}趋势" onclick="selectTrend(${i})"><span>${metrics[i]}</span><strong>${values[i]}</strong></button>`;
  return `<section class="flow-hero">
    <div class="flow-numbers">
     <button class="flow-total" data-length="${values[1].length > 12 ? "long" : "normal"}" aria-pressed="${metric === 1}" title="查看 Token 用量趋势" onclick="selectTrend(1)">
       <span><i class="point"></i>${rangeCaption()} Token 用量</span>
       <strong>${values[1]}</strong>
     </button>
     ${
       tracks.length
         ? `<svg class="flow-spark" aria-hidden="true" viewBox="0 0 320 44" preserveAspectRatio="none">
       <defs><linearGradient id="spark-fill" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".3"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
       <g transform="translate(0 39)"><path d="${spark} L320 3 H0 Z" fill="url(#spark-fill)"/><path d="${spark}" stroke="currentColor" fill="none" stroke-width="1.6" vector-effect="non-scaling-stroke"/></g>
     </svg>`
         : ""
     }
     <div class="flow-stats">${stat(0)}${stat(2)}${stat(3)}
       <button onclick="showEndpoint(-1)" title="查看各模型明细"><span>活跃模型</span><strong>${modelCount}</strong></button>
     </div>${pendingNote(total)}
    </div>
    <div class="flow-visual">
     <div class="flow-controls">
       <div class="flow-legend"></div>
       <button type="button" id="flow-dimension" aria-controls="flow-chart">
         ${icon("cycle", 15)}<span aria-live="polite"></span>
       </button>
     </div>
     ${
       tracks.length
         ? `<div id="flow-chart" tabindex="0" role="button" aria-label="Token 分时用量，点击切换分组，左右方向键查看时段"></div>
      <div class="flow-foot"><span>每 ${interval} · 对数刻度</span><span>峰值 ${flowLabel(buckets.find((b) => b.tokens === peak).bucket)}　<b>${compact(peak)}</b></span></div>`
         : '<div class="empty">所选时段暂无 Token 用量</div>'
     }
    </div>
  </section>`;
}

function renderFlow({ buckets, tracks }) {
  const toggle = $("#flow-dimension");
  const legend = $(".flow-legend");
  const chart = $("#flow-chart");
  function label() {
    const current = flowDimensions[flowDimension];
    const next = flowDimensions[nextFlowDimension(flowDimension)];
    toggle.querySelector("span").textContent = current;
    toggle.title = `当前${current}展示，点击切换为${next}`;
    toggle.setAttribute("aria-label", toggle.title);
  }
  label();
  if (!chart) {
    toggle.disabled = true;
    toggle.removeAttribute("aria-controls");
    return;
  }
  const count = buckets.length;
  const xAt = (i, line) => line.x + line.width * (count === 1 ? 0.5 : i / (count - 1));
  const far = terrainSlice({ y: terrainBack, depth: 0 }, 0);
  const front = terrainSlice({ y: terrainFront, depth: 0 }, 0);
  let rows = flowLayout(tracks);
  // Each cross-section paints over the previous one down to its own
  // baseline. This hides the far side of steep peaks, including the ribs.
  const slices = 24;
  function addLane(i) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", "g");
    el.setAttribute("class", "flow-lane");
    el.style.color = flowColors[i];
    const sections = Array.from({ length: slices + 1 }, (_, k) => {
      const crest = k === slices / 4;
      const intensity = 1 - Math.abs(k / slices - 0.25) / 0.75;
      return `<g>
        <path class="ribs" stroke="currentColor" stroke-width=".72" opacity=".32" fill="none"/>
        <g class="contour">
         <use href="#curtain-${i}" fill="var(--terrain-base)"/>
         <use href="#curtain-${i}" fill="currentColor" opacity="${0.06 + 0.17 * intensity}"/>
         <use href="#ridge-${i}" fill="none" stroke="currentColor"
           class="${crest ? "crest" : "wire"}" stroke-width="${crest ? 1.8 : 0.82}" opacity="${crest ? 1 : 0.29 + 0.45 * intensity}"/>
        </g>
        ${
          crest
            ? `<path class="flow-tracer" pathLength="100" fill="none" style="animation-delay:-${i * 2.4}s"/>
        <g class="summit">
          <circle r="4.2" fill="currentColor" class="apex"/>
          <circle r="2.1" fill="white"/>
        </g>`
            : ""
        }
      </g>`;
    }).join("");
    el.innerHTML = `<defs>
        <path id="ridge-${i}" vector-effect="non-scaling-stroke"/>
        <path id="curtain-${i}"/>
      </defs>
      <path class="ground" fill="currentColor" opacity=".055"/>
      <g class="sections">${sections}</g>
      <path class="end-face" stroke="currentColor" stroke-width=".75" fill="var(--terrain-base)"/>
      <path class="end-wires" stroke="currentColor" stroke-width=".7" opacity=".4" fill="none"/>
      <path class="foot-line" stroke="currentColor" stroke-width=".6" opacity=".45"/>`;
    probe.before(el);
    const ridge = el.querySelector("#ridge-" + i);
    const curtain = el.querySelector("#curtain-" + i);
    const ground = el.querySelector(".ground");
    const base = el.querySelector(".foot-line");
    const endFace = el.querySelector(".end-face");
    const endWires = el.querySelector(".end-wires");
    const tracer = el.querySelector(".flow-tracer");
    const summit = el.querySelector(".summit");
    const contours = Array.from(el.querySelectorAll(".contour"));
    const ribs = Array.from(el.querySelectorAll(".ribs"));
    return {
      el,
      paint(row) {
        const { levels, opacity } = row;
        el.setAttribute("opacity", opacity);
        const width = front.width;
        const path = flowPath(
          levels.map((v) => v.toFixed(2)),
          width,
        );
        ridge.setAttribute("d", path);
        // Tuck the opaque cross-sections just inside the final time boundary.
        // A continuous end face covers their joins when the last sample is high.
        const endHeight = count > 1 ? levels.at(-1) : 0;
        const inset = (row.depth * 0.4) / slices;
        curtain.setAttribute("d", path + (endHeight ? `h-${inset}` : "") + " V0 H0 Z");
        tracer.setAttribute("d", path);
        const back = terrainSlice(row, 0),
          edge = terrainSlice(row, 1);
        ground.setAttribute(
          "d",
          `M${back.x} ${back.y}h${back.width}L${edge.x + edge.width} ${edge.y}h${-edge.width}Z`,
        );
        base.setAttribute("d", `M${edge.x} ${edge.y}h${edge.width}`);
        let prev = back,
          edgePath = "",
          edgeWires = "";
        for (let k = 0; k <= slices; k++) {
          const slice = terrainSlice(row, k / slices);
          if (endHeight) {
            const endX = slice.x + slice.width;
            const rise = slice.scale * endHeight;
            edgePath += `${k ? "L" : "M"}${endX} ${slice.y - rise}`;
            edgeWires += `M${endX} ${slice.y}v${-rise}`;
          }
          const transform = `translate(${slice.x} ${slice.y}) scale(${slice.width / width} ${slice.scale})`;
          contours[k].setAttribute("transform", transform);
          if (k === slices / 4) {
            tracer.setAttribute("transform", transform);
            const peak = Math.max(...levels);
            summit.setAttribute(
              "transform",
              `translate(${xAt(levels.indexOf(peak), slice)} ${slice.y - peak})`,
            );
          }
          if (k > 0) {
            ribs[k].setAttribute(
              "d",
              levels
                .map(
                  (v, j) =>
                    `M${xAt(j, prev).toFixed(1)} ${(prev.y - prev.scale * v).toFixed(1)}L${xAt(j, slice).toFixed(1)} ${(slice.y - slice.scale * v).toFixed(1)}`,
                )
                .join(""),
            );
          }
          prev = slice;
        }
        endFace.setAttribute("d", edgePath ? edgePath + "Z" : "");
        endWires.setAttribute("d", edgeWires);
      },
    };
  }
  const divisions = Math.min(5, count - 1);
  const axis = Array.from({ length: divisions + 1 }, (_, k) => {
    const i = divisions ? Math.round((k * (count - 1)) / divisions) : 0;
    const x = xAt(i, front);
    return `<span style="left:${x / 8.8}%;top:${((front.y - x * 0.04 + 36) / 300) * 100}%">${flowLabel(buckets[i].bucket)}</span>`;
  }).join("");
  chart.innerHTML = `<svg class="flow-mesh" viewBox="0 -24 880 300" preserveAspectRatio="none" aria-hidden="true">
   <g transform="matrix(1 -.04 0 1 0 12)">
     <g id="flow-probe"></g>
   </g></svg><div class="flow-axis">${axis}</div><output class="flow-tip" hidden></output>`;
  const tip = chart.querySelector("output"),
    probe = $("#flow-probe");
  const lanes = [];
  const series = new Map([[flowDimension, tracks]]);
  let frame = 0;
  function paint(layout) {
    rows = layout;
    while (lanes.length > rows.length) lanes.pop().el.remove();
    rows.forEach((row, i) => {
      if (!lanes[i]) lanes.push(addLane(i));
      lanes[i].paint(row);
    });
  }
  function renderLegend() {
    legend.replaceChildren();
    tracks.forEach((series, i) => {
      const button = document.createElement("button");
      button.type = "button";
      button.title = series.name + " · " + num(series.total) + " Token";
      button.style.setProperty("--ink", flowColors[i]);
      button.innerHTML = `<i></i><span>${escapeHtml(series.name)}</span><b>${compact(series.total)}</b>`;
      const highlight = (on) =>
        lanes.forEach(({ el }, j) => el.classList.toggle("faint", on && i !== j));
      button.onpointerenter = button.onfocus = () => highlight(true);
      button.onpointerleave = () => highlight(false);
      button.onblur = () => {
        highlight(false);
        hide();
      };
      button.onclick = () => show(series.values.indexOf(Math.max(...series.values)));
      legend.append(button);
    });
  }
  function cycle() {
    hide();
    cancelAnimationFrame(frame);
    frame = 0;
    flowDimension = nextFlowDimension(flowDimension);
    if (!series.has(flowDimension)) {
      series.set(flowDimension, flowSeries(overview.rows, overview.granularity, flowDimension).tracks);
    }
    tracks = series.get(flowDimension);
    label();
    renderLegend();
    lanes.forEach(({ el }) => el.classList.remove("faint"));
    const target = flowLayout(tracks);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      paint(target);
      return;
    }
    toggle
      .querySelector("svg")
      .animate([{ transform: "rotate(-180deg)" }, { transform: "rotate(0deg)" }], {
        duration: 460,
        easing: "ease-out",
      });
    legend.animate(
      [
        { opacity: 0, transform: "translateY(4px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 300, easing: "ease-out" },
    );
    // A second click starts at the current frame, even midway through a morph.
    const source = rows,
      start = performance.now();
    function animate(now) {
      if (!chart.isConnected) return;
      const p = Math.max(0, Math.min(1, (now - start) / 480));
      paint(blendFlow(source, target, p * p * (3 - 2 * p)));
      frame = p < 1 ? requestAnimationFrame(animate) : 0;
    }
    frame = requestAnimationFrame(animate);
  }
  paint(rows);
  renderLegend();
  toggle.onclick = chart.onclick = cycle;
  let selected = buckets.map((b) => b.tokens).indexOf(Math.max(...buckets.map((b) => b.tokens)));
  function show(index) {
    if (frame) return;
    selected = Math.max(0, Math.min(count - 1, index));
    const x = xAt(selected, front),
      b = buckets[selected];
    probe.innerHTML = `<path d="M${xAt(selected, far)} ${far.y}L${x} ${front.y}" stroke="var(--muted)" stroke-dasharray="3 4"/>
     ${rows.map((row, i) => `<circle cx="${xAt(selected, terrainSlice(row, 0.25))}" cy="${row.y - row.levels[selected]}" r="4" stroke="${flowColors[i]}" fill="var(--panel)" stroke-width="2"/>`).join("")}`;
    tip.innerHTML =
      `<b>${flowLabel(b.bucket)} · ${num(b.tokens)} Token</b>` +
      tracks
        .map(
          (t, i) =>
            `<span style="--ink:${flowColors[i]}"><i></i><span>${escapeHtml(t.name)}</span><b>${num(t.values[selected])}</b></span>`,
        )
        .join("");
    tip.hidden = false;
    const anchor = (x * chart.clientWidth) / 880;
    const left = anchor > chart.clientWidth / 2 ? anchor - tip.offsetWidth - 15 : anchor + 15;
    tip.style.left = Math.max(0, Math.min(chart.clientWidth - tip.offsetWidth, left)) + "px";
  }
  function hide() {
    tip.hidden = true;
    probe.replaceChildren();
  }
  chart.onpointermove = chart.onpointerdown = (e) => {
    const box = chart.querySelector("svg").getBoundingClientRect();
    const x = ((e.clientX - box.left) * 880) / box.width;
    const y = ((e.clientY - box.top) * 300) / box.height + x * 0.04 - 36;
    // Snap to the closest projected crest, not the flat bounding box.
    let nearest = Infinity,
      index = 0;
    for (const row of rows) {
      const line = terrainSlice(row, 0.25);
      const k = Math.max(0, Math.min(count - 1, Math.round(((x - line.x) / line.width) * (count - 1))));
      const distance = Math.hypot(xAt(k, line) - x, row.y - row.levels[k] - y);
      if (distance < nearest) {
        nearest = distance;
        index = k;
      }
    }
    show(index);
  };
  chart.onpointerleave = chart.onblur = hide;
  chart.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!e.repeat) cycle();
      return;
    }
    if (e.key === "Escape") hide();
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      show(selected + (e.key === "ArrowRight" ? 1 : -1));
    }
  };
}

function modelShare(total) {
  const costs = metric === null && costMode;
  const key = costs ? "cost" : "tokens";
  const heading = `<h2>模型${costs ? "成本" : " Token "}占比</h2>`;
  if (!total[key])
    return `<section class="model-share panel">${heading}<div class="empty">${costs ? (total.pending ? "等待计价" : "暂无已计成本") : "暂无用量"}</div></section>`;
  const groups = groupUsage(overview.rows, "model")
    .filter((g) => g[key] > 0)
    .sort((a, b) => b[key] - a[key]);
  const shown =
    groups.length > flowColors.length ? groups.slice(0, flowColors.length - 1) : groups.slice();
  if (shown.length < groups.length) {
    shown.push({
      name: "其他模型",
      other: true,
      [key]: groups.slice(shown.length).reduce((sum, g) => sum + g[key], 0),
    });
  }
  const names = modelChoices("");
  const slices = shown.map((g, i) => ({
    name: g.name, index: g.other ? -1 : names.indexOf(g.name), value: g[key], color: flowColors[i],
  }));
  return `<section class="model-share panel">${heading}<div class="share-contents">
    ${shareContents(slices, total[key], costs)}
  </div></section>`;
}

function bindShare(share, select) {
  if (!share) return;
  const tip = share.querySelector(".share-tip");
  const labels = new Map([...share.querySelectorAll("button[data-index]")].map(b => [b.dataset.index, b]));
  const hide = () => { tip.hidden = true; };
  const show = e => {
    const target = e.target.closest("[data-index], [data-total]");
    if (!target) return hide();
    const label = labels.get(target.dataset.index);
    const text = label?.getAttribute("aria-label") ?? target.dataset.total;
    if (tip.textContent !== text) tip.textContent = text;
    tip.hidden = false;
    const box = share.getBoundingClientRect();
    const focus = e.type === "focus" ? target.getBoundingClientRect() : null;
    const x = (focus ? focus.left : e.clientX) - box.left;
    const y = (focus ? focus.top : e.clientY) - box.top;
    tip.style.left = Math.max(0, Math.min(x + 12, box.width - tip.offsetWidth)) + "px";
    tip.style.top = (box.top + y > tip.offsetHeight + 12 ? y - tip.offsetHeight - 10 : y + 14) + "px";
  };
  share.onpointermove = show;
  share.onpointerleave = hide;
  for (const button of labels.values()) {
    button.onfocus = show;
    button.onblur = hide;
  }
  share.onkeydown = e => { if (e.key === "Escape") hide(); };
  share.onclick = e => {
    const target = e.target.closest("[data-index]");
    if (target) select(Number(target.dataset.index));
  };
}

function openShareModel(i) {
  const name = modelChoices("")[i];
  detailUrl = "";
  modelFilter = name === undefined ? [] : [name];
  switchTab("detail");
}

function usagePage() {
  const flow = flowSeries(overview.rows, overview.granularity, flowDimension);
  const total = summarize(overview.rows);
  const order = providers
    .map((p, i) => i)
    .sort((i, j) => {
      const a = providers[i][sortUsage],
        b = providers[j][sortUsage];
      if (a === null || b === null) return (a === null) - (b === null);
      return (a - b) * (ascending ? 1 : -1);
    });
  const headers = [
    "接入点",
    "模型数",
    ...metricKeys.map((key, i) =>
      action(
        metrics[i] + (key === sortUsage ? (ascending ? " ↑" : " ↓") : ""),
        "sortProviders(" + i + ")",
        "",
      ),
    ),
    "",
  ];
  const body = order
    .map((i) => {
      const p = providers[i];
      return (
        rowOpen("showEndpoint(" + i + ")") +
        `<td title="${escapeHtml(p.name)}"><div class="cell"><i class="swatch" style="background:${palette[i % palette.length]}"></i><span>${escapeHtml(endpointLabel(p.name))}</span></div></td>
  <td>${providerModelCount(p, overview.rows)}</td><td>${num(p.calls)}</td>
  <td title="${num(p.tokens)}"><div class="row"><div class="track"><div class="fill" style="width:${total.tokens ? (p.tokens / total.tokens) * 100 : 0}%;background:${palette[i % palette.length]}"></div></div><span>${compact(p.tokens)}</span></div></td>
  <td title="${usageCost(p, 6)}">${usageCost(p)}</td><td>${percent(p.hit)}</td><td class="link">模型明细 →</td></tr>`
      );
    })
    .join("");
  $("#dashboard").innerHTML =
    `<div class="breakdown usage other"><div class="between title"><div class="usage-title"><h1>接入点用量</h1>${subscriptionControl()}</div><div class="row">${periodsBar()}${dateFields()}${refreshControl()}</div></div>
 ${usageHero(total, flow)}
 <div class="flow-details">${modelShare(total)}
 ${
   metric === null
     ? chartShell()
     : `<div class="series-chart">
    <div class="group"><h2>${metrics[metric]}趋势</h2>${action("收起", "selectTrend(null)", "link")}</div>
    <div class="plot-box"><canvas id="timeline"></canvas></div></div>`
 }
 </div><div class="cmp"><div class="between"><h2>接入点对比</h2><div class="row">${link("详细统计", "switchTab('stats')")}${link("按模型查看", "showEndpoint(-1)")}</div></div>
 ${table(headers, body)}</div></div>`;
  pollSubscription();
  bindShare($("#dashboard .model-share .share-contents"), openShareModel);
  renderFlow(flow);
  if (metric === null) usageChart(overview.rows, "base_url", flow.buckets);
  else usageChart(overview.rows, "trend");
}
function selectTrend(index) {
  metric = metric === index ? null : index;
  usagePage();
}
function sortProviders(i) {
  ascending = sortUsage === metricKeys[i] && !ascending;
  sortUsage = metricKeys[i];
  usagePage();
}
function chartShell() {
  return `<div class="series-chart"><div class="group"><h2>${costMode ? "成本趋势" : "Token 用量与缓存命中率"}</h2><div class="pick">
 ${action("Token", "changeChart(false)", costMode ? "" : "on")}${action("成本", "changeChart(true)", costMode ? "on" : "")}</div></div>
 <div class="plot-box"><canvas id="timeline"></canvas></div></div>`;
}
function changeChart(cost) {
  costMode = cost;
  currentTab === "usage" ? usagePage() : modelPage();
}
function modelChoices(url) {
  const names = new Set(modelsForBaseUrl(url, currentTab === "requests" ? statsEndpoints() : endpoints));
  for (const r of overview?.rows || []) if (!url || url === r.base_url) names.add(r.model);
  if (currentTab === "detail") for (const name of modelFilter) names.add(name);
  return [...names];
}
function modelDropdown(names, id = "model-filter") {
  return `<details id="${id}" class="model-filter">
    <summary aria-label="筛选模型"><span></span></summary>
    <div class="model-options">
      <input type="search" class="filter-search" placeholder="搜索模型" aria-label="搜索可选模型">
      <button type="button" class="model-all">全部模型</button>
      <div class="model-items">${names
        .map(
          (name) =>
            `<label><input type="checkbox" value="${escapeHtml(name)}"><span>${escapeHtml(name)}</span></label>`,
        )
        .join("")}</div>
      <div class="model-none" hidden>没有匹配的模型</div>
    </div>
  </details>`;
}

function bindModelDropdown(menu, selected, onChange) {
  const trigger = menu.querySelector("summary");
  const inputs = [...menu.querySelectorAll(".model-items input")];
  const search = menu.querySelector(".filter-search");
  function sync() {
    const count = selected.length;
    const label = !count ? "全部模型" : count === 1 ? selected[0] : `已选 ${count} 个模型`;
    trigger.querySelector("span").textContent = label;
    trigger.title = selected.join("、") || label;
    trigger.setAttribute("aria-label", "筛选模型，" + label);
    menu.querySelector(".model-all").setAttribute("aria-pressed", String(!count));
    for (const input of inputs) input.checked = selected.includes(input.value);
  }
  function filterOptions() {
    const query = search.value.trim().toLowerCase();
    let matches = 0;
    for (const input of inputs) {
      const match = input.value.toLowerCase().includes(query);
      input.parentElement.hidden = !match;
      if (match) matches++;
    }
    menu.querySelector(".model-none").hidden = matches > 0;
  }
  function close() {
    menu.open = false;
    trigger.focus({ preventScroll: true });
  }
  menu.ontoggle = () => {
    if (!menu.open) {
      search.value = "";
      filterOptions();
      return;
    }
    search.focus({ preventScroll: true });
  };
  menu.onkeydown = (e) => {
    if (menu.open && e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };
  search.oninput = filterOptions;
  menu.querySelector(".model-all").onclick = () => {
    selected = [];
    sync();
    onChange(selected);
    close();
  };
  menu.querySelector(".model-items").onchange = () => {
    selected = inputs.filter((input) => input.checked).map((input) => input.value);
    sync();
    onChange(selected);
  };
  sync();
  filterOptions();
}

function detailRequests(i, provider) {
  const name = modelChoices(detailUrl)[i];
  if (name !== undefined) openRequests(providers[provider]?.name || detailUrl, beginDate, endDate, [name]);
}
function modelPage() {
  const names = modelChoices(detailUrl);
  const options = providers
    .map(
      (p, i) =>
        `<option value="${i}" ${p.name === detailUrl ? "selected" : ""}>${escapeHtml(endpointName(p.name))}</option>`,
    )
    .join("");
  $("#dashboard").innerHTML = `<div class="breakdown other">
 <div class="breadcrumb">${action("接入点用量", "switchTab('usage')", "link")}　/　模型明细</div>
 <div class="between title"><h1>${detailUrl ? escapeHtml(endpointLabel(detailUrl)) : "全部接入点"}</h1><div class="row detail-controls">
 <select aria-label="选择接入点" onchange="showEndpoint(Number(this.value))"><option value="-1">全部接入点</option>${options}</select>
 ${modelDropdown(names)}
 ${dateFields()}${refreshControl()}</div></div>
 <div id="model-results"></div></div>`;
  bindModelDropdown($("#model-filter"), modelFilter, (selected) => {
    modelFilter = selected;
    renderModelResults(names);
  });
  renderModelResults(names);
}

// Keep the dropdown mounted so multi-selection preserves focus, search and scroll.
function renderModelResults(names) {
  const filtered = overview.rows.filter(
    (r) =>
      (!detailUrl || r.base_url === detailUrl) &&
      (!modelFilter.length || modelFilter.includes(r.model)),
  );
  const models = performanceRows(filtered, dailySpeed, modelFilter.length ? modelFilter : names);
  const body = models
    .map((item) => {
      const p = item.speed,
        index = names.indexOf(item.name),
        provider = providers.findIndex(ep => ep.name === item.sourceUrl);
      return (
        rowOpen("toggleModel(" + index + ")") +
        `<td>${performanceLabel(item.name, item.subscriptionOnly)}</td><td>${num(item.calls)}</td><td>${num(item.tokens)}</td>
    <td>${usageCost(item, 4)}</td><td>${percent(item.hit)}</td><td>${latency(p)}</td><td>${tpsText(p)}</td>
    <td>${action("请求明细", "event.stopPropagation();detailRequests(" + index + "," + provider + ")", "link")}</td></tr>`
      );
    })
    .join("");
  $("#model-results").innerHTML = `${summary(summarize(filtered))}${chartShell()}
 <div class="between"><h2>按模型比较</h2><small>${speedError ? "暂时无法读取模型性能" : "TTFT 和输出速度取结束日期当天最近 5 次有效请求的中位数"}</small></div>
 ${table(["模型", "请求量", "Token 用量", "成本", "命中率", "TTFT", "输出速度 (tok/s)", ""], body)}`;
  usageChart(filtered, "model");
}
function toggleModel(index) {
  const inputs = $("#model-filter").querySelectorAll(".model-items input");
  inputs[index].click();
}
function usageChart(records, kind, grouped) {
  pageChart?.destroy();
  pageChart = null;
  const el = $("#timeline"),
    buckets = grouped ?? chartBuckets(records, overview.granularity);
  if (!buckets.length) {
    el.parentElement.innerHTML = '<div class="empty">所选时段暂无请求</div>';
    return;
  }
  const trend = kind === "trend",
    accent = getComputedStyle(document.body).getPropertyValue("--accent").trim();
  const onlyOne = kind === "model" && !costMode && new Set(records.map((r) => r.model)).size === 1;
  const datasets = [];
  const labels = buckets.map((b) => b.bucket.replace("T", " ").slice(beginDate === endDate ? 11 : 5));
  if (trend) {
    const ctx = el.getContext("2d"),
      gradient = ctx.createLinearGradient(0, 0, 0, el.parentElement.clientHeight);
    gradient.addColorStop(0, accent + "64");
    gradient.addColorStop(1, accent + "00");
    datasets.push({
      label: metrics[metric],
      data: buckets.map((b) =>
        metric === 3 ? (b.hit == null ? null : b.hit * 100) : b[metricKeys[metric]],
      ),
      backgroundColor: gradient,
      borderColor: accent,
      fill: true,
      tension: 0.21,
      pointRadius: buckets.length === 1 ? 4 : 0,
      pointHoverRadius: 4,
      borderWidth: 2,
    });
  } else {
    if (onlyOne) {
      ["input", "cache_read", "cache_write", "output"].forEach((key, i) =>
        datasets.push({
          label: ["输入", "缓存读", "缓存写", "输出"][i],
          data: buckets.map((b) => b[key]),
          backgroundColor: palette[i],
        }),
      );
    } else {
      const groups = kind === "base_url" ? providers : groupUsage(records, kind);
      const points = buckets.map(
        (b) => new Map(groupUsage(b.items, kind).map((p) => [p.name, costMode ? p.cost : p.tokens])),
      );
      groups.forEach(({ name }, i) =>
        datasets.push({
          label: kind === "base_url" ? endpointLabel(name) : name,
          backgroundColor: palette[i % palette.length],
          data: points.map((p) => p.get(name) || 0),
        }),
      );
    }
    if (!costMode)
      datasets.push({
        type: "line",
        label: "缓存命中率 %",
        yAxisID: "rate",
        borderColor: getComputedStyle(document.body).getPropertyValue("--text"),
        data: buckets.map((b) => (b.hit == null ? null : b.hit * 100)),
        borderWidth: 1.5,
        pointRadius: buckets.length === 1 ? 3 : 0,
        order: -1,
      });
  }
  const scales = {
    x: { stacked: !trend, ticks: { maxTicksLimit: 9, maxRotation: 0 }, grid: { display: false } },
    y: {
      stacked: !trend,
      beginAtZero: true,
      ticks: {
        maxTicksLimit: 6,
        callback: (v) =>
          (trend ? metric === 2 : costMode)
            ? money(v, 4)
            : trend && metric === 3
              ? num(v) + "%"
              : compact(v),
      },
    },
  };
  if (!trend && !costMode)
    scales.rate = {
      min: 0,
      max: 100,
      position: "right",
      grid: { drawOnChartArea: false },
      ticks: { maxTicksLimit: 5, callback: (v) => v + "%" },
    };
  pageChart = new Chart(el, {
    type: trend ? "line" : "bar",
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: "index", intersect: false },
      scales,
      plugins: {
        legend: { display: !trend, position: "bottom", labels: { boxWidth: 10 } },
        tooltip: {
          callbacks: {
            label: (c) => {
              const v = c.parsed.y;
              const text =
                v == null
                  ? "—"
                  : (trend ? metric === 2 : costMode)
                    ? money(v, 6)
                    : c.dataset.yAxisID === "rate" || (trend && metric === 3)
                      ? v.toFixed(1) + "%"
                      : num(v);
              return c.dataset.label + " · " + text;
            },
          },
        },
      },
    },
  });
}

function chooseConfig(i) {
  selectedEndpoint = endpoints[i]?.base_url || "";
  modelQuery = "";
  groupedConfig = false;
  $("#model-search").value = "";
  renderConfiguration();
}
function renderConfiguration() {
  const ep = endpoints.find((e) => e.base_url === selectedEndpoint);
  if (!ep) selectedEndpoint = "";
  const count = endpoints.reduce((n, e) => n + e.models.length, 0);
  $("#config-count").textContent =
    endpoints.length + " 个接入点 · " + count + " 个模型 · 保存后即时生效";
  $("#config-layout").hidden = groupedConfig;
  $("#grouped-list").hidden = !groupedConfig;
  $("#group-mode").textContent = groupedConfig ? "列表视图" : "分组视图";
  const groups = $("#grouped-list");
  groups.replaceChildren();
  if (groupedConfig) {
    for (const item of endpoints) groups.appendChild(renderEndpoint(item));
    if (!endpoints.length) groups.textContent = "暂无接入点";
    return;
  }
  $("#config-points").innerHTML =
    `<button class="ep ${ep ? "" : "active"}" onclick="chooseConfig(-1)">${icon("stack")} 全部接入点 <small class="end">${count}</small></button>` +
    endpoints
      .map(
        (
          e,
          i,
        ) => `<button class="ep ${ep === e ? "active" : ""}" title="${escapeHtml(e.base_url)}" onclick="chooseConfig(${i})">
 ${icon("server")}<div><span>${escapeHtml(endpointLabel(e.base_url))}</span><small>${e.models.length} 个模型　${e.models_news?.length ? '<span class="badge news">' + escapeHtml(newsBadgeText(e.models_news)) + "</span>" : ""}</small></div></button>`,
      )
      .join("");
  const box = $("#point-actions");
  box.hidden = !ep;
  box.replaceChildren();
  if (ep) {
    const name = document.createElement("h2");
    name.textContent = ep.base_url;
    const actions = document.createElement("div");
    actions.className = "row wrap";
    actions.append(
      actionBtn("用量分析", () => {
        detailUrl = ep.base_url;
        modelFilter = [];
        switchTab("detail");
      }),
      actionBtn("编辑", () => openEndpointModal(ep)),
      actionBtn("获取模型", () => openFetchModelsModal(ep), "primary"),
      actionBtn(
        "删除",
        async () => {
          if (await confirmDialog("确定删除该接入点及其全部模型？")) deleteEndpoint(ep.base_url);
        },
        "danger",
      ),
    );
    box.append(name, actions);
  }
  $("#add-model").disabled = !endpoints.length;
  $("#model-list-title").textContent = ep ? "已配置模型" : "全部模型";
  displayModels();
}
function displayModels() {
  const el = $("#list-content");
  el.replaceChildren();
  renderModels(el);
}
function boot(initialTab) {
  try {
    theme = Number(localStorage.getItem("admin.theme")) || 0;
  } catch {}
  if (!Number.isInteger(theme) || !themes[theme]) theme = 0;
  applyTheme();
  currentTab = initialTab;
  restoreRequestsState();
  function closeModelMenu(e) {
    const menu = $(".model-filter[open]");
    if (menu && !menu.contains(e.target)) menu.open = false;
  }
  document.addEventListener("pointerdown", closeModelMenu);
  document.addEventListener("focusin", closeModelMenu);
  $("#model-search").oninput = (e) => {
    modelQuery = e.target.value.trim().toLowerCase();
    displayModels();
  };
  $("#group-mode").onclick = () => {
    groupedConfig = !groupedConfig;
    renderConfiguration();
  };
  $("#add-model").onclick = () => openModelModal(selectedEndpoint || endpoints[0]?.base_url, null);
  $("#refresh-btn").onclick = loadEndpoints;
  window.addEventListener("hashchange", () =>
    switchTab(location.hash ? tabFromHash(location.hash) : "overview"),
  );
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && overlay.classList.contains("show")) closeModal();
  });
  loadEndpoints();
  loadServerInfo();
}
