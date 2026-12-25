// Sample the fallback renderer face-on. Six spiral arms should stay distinct
// in every radial band, even after spending time in the Möbius view.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../gateway/static/scene.js", import.meta.url), "utf8");
const renderer = new Function(
  source.slice(source.indexOf("function noise("), source.indexOf("let stopOrbit")) +
    source.slice(
      source.indexOf("function galaxyMotion("),
      source.indexOf("function mountWaveBackground("),
    ) +
    "\nreturn createUniverse",
)();
const points = [];
const context = {
  setTransform() {},
  clearRect() {
    points.length = 0;
  },
  fillRect(x, y) {
    points.push([Math.hypot(x, y), Math.atan2(y, x)]);
  },
};
const galaxy = renderer({ getContext: () => context }, true);
function render(t, m) {
  galaxy.paint({
    w: 2,
    h: 2,
    cx: 0,
    cy: 0,
    r: 1,
    ratio: 1,
    angle: 0,
    tilt: -0.998,
    zoom: 1,
    t,
    m,
    down: 0,
    pointer: { on: 0 },
    warp: 0,
    light: false,
  });
}
for (const t of [0, 20, 90, 600, 3600]) {
  if (t) render(t - 2, 1);
  render(t, 0);
  for (const radius of [0.38, 0.64, 0.88, 1.06]) {
    const ring = points.filter(([r]) => Math.abs(r - radius) < 0.025);
    assert.ok(ring.length > 250, "sufficient outer arm density");
    // The sixth angular harmonic measures six evenly spaced concentrations.
    let x = 0,
      y = 0;
    for (const [, angle] of ring) {
      x += Math.cos(6 * angle);
      y += Math.sin(6 * angle);
    }
    assert.ok(Math.hypot(x, y) / ring.length > 0.36, `lost spiral arms at t=${t}s, r=${radius}`);
    // Fold all six arms onto their mean direction. The inner and middle
    // bands should have broad shoulders, not just a thin line of stars.
    if (radius < 0.9) {
      const phase = Math.atan2(y, x);
      const shoulders = ring.filter(([, angle]) => {
        const delta = 6 * angle - phase;
        return Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) > 0.6;
      });
      assert.ok(shoulders.length / ring.length > 0.46, `thin spiral at t=${t}s, r=${radius}`);
    }
  }
}
console.log("Galaxy arm density and long-running rotation passed");
