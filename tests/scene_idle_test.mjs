// Drive the page-wide wave canvas with a deterministic browser clock.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../gateway/static/scene.js", import.meta.url), "utf8");
const frames = new Map();
let id = 0, now = 0, paints = 0, dots = 0, outside = 0;
const gradient = () => ({ addColorStop() {} });
const ctx = {
  setTransform() {},
  clearRect() { paints++; },
  fillRect(x, y, w, h) {
    if (w !== h || w > 4) return;
    dots++;
    if (y + h <= 0 || y >= canvas.height) outside++;
  },
  createRadialGradient: gradient,
  createLinearGradient: gradient,
};
const canvas = { setAttribute() {}, getContext: () => ctx };
const win = new EventTarget();
const document = Object.assign(new EventTarget(), {
  hidden: false,
  body: { classList: { contains: () => false } },
  documentElement: { dataset: { dark: "true" } },
  createElement: () => canvas,
});
const motion = Object.assign(new EventTarget(), { matches: false });
const context = {
  document, currentTab: "overview", devicePixelRatio: 1, innerWidth: 180, innerHeight: 100,
  $: () => ({ prepend() {} }),
  matchMedia: () => motion,
  performance: { now: () => now },
  addEventListener: win.addEventListener.bind(win),
  requestAnimationFrame(fn) { frames.set(++id, fn); return id; },
  cancelAnimationFrame(key) { frames.delete(key); },
};
runInNewContext(source, context);
function elapse(ms) {
  const before = paints;
  for (let i = 0; i < ms; i += 16) {
    now += 16;
    const batch = [...frames.values()];
    frames.clear();
    for (const fn of batch) fn(now);
  }
  return paints - before;
}
function move(x) {
  win.dispatchEvent(Object.assign(new Event("pointermove"), { clientX: x, clientY: 50 }));
}
assert.ok(elapse(500) > 1, "initial wave motion");
assert.ok(dots > 0, "visible wave particles are drawn");
assert.equal(outside, 0, "don't submit dots above or below the canvas");
elapse(5000);
assert.equal(elapse(500), 0, "idle waves keep the last image without repainting");
assert.equal(frames.size, 0, "no idle animation callbacks");
move(20);
move(80);
assert.equal(frames.size, 1, "pointer events wake one loop");
assert.ok(elapse(500) > 1);
document.hidden = true;
document.dispatchEvent(new Event("visibilitychange"));
move(90);
assert.equal(elapse(500), 0, "hidden page stays asleep");
document.hidden = false;
document.dispatchEvent(new Event("visibilitychange"));
assert.ok(elapse(500) > 0);
motion.matches = true;
motion.dispatchEvent(new Event("change"));
elapse(100);
move(100);
assert.equal(elapse(500), 0, "reduced motion remains static");
motion.matches = false;
motion.dispatchEvent(new Event("change"));
runInNewContext("orbitPaused = true; refreshWaves()", context);
elapse(100);
move(110);
assert.equal(elapse(500), 0, "pointer movement respects manual pause");
runInNewContext("orbitPaused = false; refreshWaves()", context);
assert.ok(elapse(500) > 1, "resuming restarts animation");
elapse(5000);
win.dispatchEvent(new Event("resize"));
assert.ok(elapse(100) > 0, "a resize refreshes the sleeping canvas");
console.log("Wave scheduling passed");
