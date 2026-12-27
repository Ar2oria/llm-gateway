// Drive the real pointer handlers, clock and camera. Record the view passed to
// the renderer so the tests don't need a GPU or a browser.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../gateway/static/scene.js", import.meta.url), "utf8");
const noop = () => {};
const gradient = () => ({ addColorStop: noop });
const ctx = {
  setTransform: noop, clearRect: noop, fillRect: noop, save: noop, restore: noop,
  translate: noop, rotate: noop, scale: noop, beginPath: noop, arc: noop, fill: noop,
  createRadialGradient: gradient, createLinearGradient: gradient,
};
const win = new EventTarget();
const root = { querySelectorAll: () => [], querySelector: () => ({}), toggleAttribute: noop };
const canvas = Object.assign(new EventTarget(), {
  clientWidth: 600, clientHeight: 400, parentElement: root, style: {},
  getContext: () => ctx, getBoundingClientRect: () => ({ left: 0, top: 0 }),
  setPointerCapture: noop,
});
const document = Object.assign(new EventTarget(), {
  body: { classList: { add: noop }, style: { setProperty: noop } }, documentElement: { dataset: {} },
  querySelectorAll: () => [],
  createElement: () => ({
    style: { setProperty: noop }, clientWidth: 900, clientHeight: 600,
    setAttribute: noop, append: noop, getContext() { return this.id === "spaceField" ? null : ctx; },
  }),
});
const frames = new Map();
let now = 0, id = 0, view;
class Observer { observe() {} }
const env = {
  window: win, document, AbortController, clearTimeout, setTimeout,
  ResizeObserver: Observer, IntersectionObserver: Observer, devicePixelRatio: 1,
  matchMedia: () => new EventTarget(),
  $: (s) => s === ".interact" ? canvas : { insertBefore: noop, prepend: noop },
  performance: { now: () => now },
  requestAnimationFrame(fn) { frames.set(++id, fn); return id; },
  cancelAnimationFrame(key) { frames.delete(key); },
  capture(v) { view = { ...v, radius: v.r * v.zoom }; },
};
runInNewContext(source +
  "\ncreateUniverse = () => ({paint: capture}); mountScene([]);", env);

function advance(ms, step = 10) {
  for (let i = 0; i < ms; i += step) {
    now += step;
    const batch = [...frames.values()];
    frames.clear();
    for (const fn of batch) fn(now);
  }
  return view;
}
function pointer(type, x = 300, y = 180) {
  canvas["onpointer" + type]({
    pointerId: 1, pointerType: "mouse", button: 0, buttons: type === "up" ? 0 : 1,
    clientX: x, clientY: y, timeStamp: now,
  });
}
const initial = advance(200);
pointer("down");
const first = advance(10);
assert.ok(first.wave?.phase > 0 && first.wave.phase < 0.03, "the first pressed frame starts a gentle spread");
const early = advance(110);
assert.ok(early.wave.phase > first.wave.phase && early.wave.phase < 0.10, "a tap only starts a subtle preview");
const middle = advance(120);
const late = advance(120);
assert.ok(early.t - initial.t > 0.08, "a short press carries the existing spin");
assert.ok(middle.t > early.t && late.t > middle.t, "spin continues through the hold");
assert.equal(late.radius, initial.radius, "the whole model must not scale before the wave arrives");
assert.equal(late.m, initial.m, "the wave controls local shape changes");
assert.ok(Math.abs(late.cx + late.wave.x * late.radius - 300) < 1e-6, "wave starts at pointer x");
assert.ok(Math.abs(late.cy + late.wave.y * late.radius - 180) < 1e-6, "wave starts at pointer y");
const spreading = advance(200);
assert.ok(spreading.wave.phase > early.wave.phase && spreading.wave.phase < 0.5, "the cloud opens slowly");
const halfway = advance(340);
assert.ok(halfway.wave.phase > spreading.wave.phase && halfway.wave.phase < 0.85, "still spreading after 900 ms");
const preview = advance(850);
assert.ok(preview.warp > 0.9 && preview.m > 0 && preview.m < 1);
const held = advance(1200);
assert.ok(held.t > preview.t && held.warp > 0.9, "the cloud keeps moving until release");
assert.equal(held.m, preview.m, "holding never commits the other shape");
pointer("move", 400, 120);
const dragged = advance(150);
const stillDragging = advance(600);
assert.ok(stillDragging.t > dragged.t + 0.4, "rotation continues during recovery");
assert.equal(stillDragging.angle, dragged.angle, "self-rotation leaves the camera where the user put it");
assert.equal(stillDragging.tilt, dragged.tilt);
assert.ok(dragged.warp > 0 && dragged.warp < held.warp, "drag eases out of the spread");
assert.equal(stillDragging.warp, 0);
assert.equal(stillDragging.m, 0, "the original galaxy is restored before release");
assert.ok(Math.abs(dragged.angle - initial.angle) > 0.3);
assert.ok(Math.abs(dragged.tilt - initial.tilt) > 0.2);
pointer("up", 400, 120);
const settled = advance(1500);
assert.equal(settled.m, 0);
assert.ok(Math.abs(settled.angle - dragged.angle) < 0.05);
assert.ok(Math.abs(settled.tilt - dragged.tilt) < 0.05);
assert.ok(settled.t > dragged.t, "slow rotation resumes");
pointer("down");
pointer("move", 345);
const moving = advance(20);
pointer("up", 345);
const coast = advance(600).angle - moving.angle;
assert.ok(coast > 0 && coast < 0.25, "a flick coasts briefly in the drag direction");
pointer("down");
pointer("move", 330);
const rotating = advance(600);
pointer("move", 375);
const continued = advance(300);
assert.ok(continued.t > rotating.t + 0.2, "a sustained drag keeps the particles moving");
assert.ok(continued.angle > rotating.angle, "the pointer still controls the camera");
assert.equal(continued.warp, 0);
pointer("move", 300);
pointer("up");
assert.equal(advance(1500).m, 0, "dragging back to the start is still a drag");
pointer("down");
pointer("up", 330);
assert.equal(advance(1500).m, 0, "release distance counts even without a move event");
pointer("down");
advance(900);
pointer("cancel");
pointer("up");
assert.equal(advance(1500).m, 0, "cancelled gestures never switch");
for (const target of [1, 0]) {
  pointer("down");
  pointer("move", 302, 179);
  const spread = advance(1750);
  assert.ok(spread.warp > 0.9 && spread.m > 0 && spread.m < 1);
  pointer("up", 302, 179);
  const forming = advance(180);
  assert.ok(forming.warp < spread.warp && forming.warp > 0);
  assert.ok(Math.abs(target - forming.m) < Math.abs(target - spread.m));
  assert.ok(forming.radius > initial.radius * 0.9, "release skips the initial contraction");
  const formed = advance(1000);
  assert.equal(formed.m, target);
  assert.equal(formed.warp, 0);
  pointer("down");
  advance(490);
  pointer("move", 340, 220);
  const fading = advance(130);
  assert.ok(fading.wave.fade > 0 && fading.wave.fade < 1, "drag gently cancels a partial wave");
  pointer("up", 340, 220);
  const recovered = advance(850);
  assert.equal(recovered.m, target, "dragging during a partial spread keeps either shape");
  assert.equal(recovered.warp, 0);
  assert.ok(!recovered.wave);
}
for (const target of [1, 0]) {
  pointer("down");
  const partial = advance(480);
  assert.ok(partial.wave.phase > 0 && partial.wave.phase < 1);
  pointer("up");
  assert.ok(advance(220).wave.phase > partial.wave.phase, "an early release completes the spread without restarting");
  const formed = advance(1000);
  assert.equal(formed.m, target);
  assert.equal(formed.warp, 0);
}
for (const target of [1, 0]) {
  pointer("down");
  pointer("move", 303, 181);
  const pressed = advance(80);
  pointer("up", 303, 181);
  const released = advance(10);
  assert.ok(released.t > pressed.t, "the first frame after release keeps moving");
  assert.ok(released.wave.phase > pressed.wave.phase, "a tap continues from the local twist");
  assert.equal(released.wave.x, pressed.wave.x, "small movements keep the original center");
  assert.equal(advance(180).radius, pressed.radius, "no global pulse during propagation");
  const burst = advance(570);
  assert.ok(burst.warp > 0.8 && !burst.wave, "the front merges into a single cloud");
  const end = advance(1000);
  assert.equal(end.m, target);
  assert.equal(end.warp, 0);
}
// Rounding each interval up to a whole refresh drifts below 30 FPS on a
// display whose refresh rate is not a multiple of 30.
advance(3000);
for (const hz of [60, 75, 120]) {
  let draws = 0;
  for (let i = 0; i < hz; i++) {
    const previous = view;
    if (advance(1000 / hz, 1000 / hz) !== previous) draws++;
  }
  assert.equal(draws, 30, `idle WebGL animation runs at 30 FPS on a ${hz} Hz display`);
}
console.log("Scene click, drag and transition tests passed");
