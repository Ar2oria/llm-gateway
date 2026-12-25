"use strict";
// Local particle renderer. Only the labels, highlights and links depend on usage.
function noise(x) {
  return Math.sin(912.68 * x + 103) * 0.5 + 0.5;
}
let stopOrbit = null,
  orbitPaused = false;
const motionQuery = matchMedia("(prefers-reduced-motion: reduce)");
orbitPaused = motionQuery.matches;
const vertexShader = `
precision highp float;
attribute vec4 galaxy;
attribute vec4 strand;
attribute vec4 seed;
uniform vec4 size;
uniform vec4 view;
uniform vec4 dynamics;
uniform vec4 mouse;

uniform vec3 pan;
uniform float day;
varying vec4 pigment;
varying float star;
const float tau=6.283185307;
mat2 turn(float a){float c=cos(a),s=sin(a);return mat2(c,s,-s,c);}
void main(){
 float tm=dynamics.x,m=dynamics.y,x=seed.x,y=seed.y,z=seed.z;
 float dist=galaxy.x;
 float t=galaxy.y+view.w+dynamics.w*dist;
 vec3 g=vec3(dist*cos(t),dist*sin(t),galaxy.z);
 g.z+=.023*dist*sin(3.*t+tm*.48);
 g.xy=turn(view.x)*g.xy;
 g.yz=turn(.998+view.y)*g.yz;
 g.xy=turn(-.34)*g.xy;
 float u=strand.x+tm*.32;
 float v=strand.y;
 float ss=sin(u),cs=cos(u);
 vec3 a=vec3(.868*cs,.38*sin(2.*u),.43*ss);
 vec3 tang=normalize(vec3(-.868*ss,.76*cos(2.*u),.43*cs));
 vec3 nx=normalize(cross(tang,vec3(0.,0.,1.)));
 vec3 ny=cross(nx,tang);
 float twist=.5*u+1.17+.40*sin(tm*.52)+.19*sin(u*3.+tm*.46);
 vec3 b=a+.238*v*(cos(twist)*nx+sin(twist)*ny)+strand.z*ny;
 b.xz=turn(.19*sin(tm*.44)+view.x)*b.xz;
 b.yz=turn(-.2+.20*cos(tm*.42)+view.y)*b.yz;
 b.xy=turn(-.17+.045*sin(tm*.29))*b.xy;
 float morph=4.*m*(1.-m);
 vec3 p=mix(g,b,m);
 p+=morph*(vec3(x,y,z)-.5)*.72;
 p.xy=turn(morph*(.78+z*.75))*p.xy;
 float warp=dynamics.z;
 if(warp>.0001){
   float r0=length(p.xy);
   float stream=tm*1.42+z*6.283185;
   float wave=sin(5.2*r0-1.8*tm+2.*p.z);
   float spin=warp*(1.7-1.43*r0+.78*wave+.4*(y-.5)+.20*cos(stream));
   vec2 splinter=vec2(cos(stream+4.*x),sin(stream+4.*x));
   p.xy=turn(spin)*p.xy*(1.+warp*(.09+.18*wave));
   p.xy+=warp*(splinter*(.055+.28*x*x)+vec2(.13*sin(p.y*6.+tm),.16*cos(p.x*5.-tm)));
   p.z+=warp*(.34*sin(stream+r0*4.)+.15*wave);
 }
 float perspective=1./max(.62,1.-p.z*.21);
 vec2 q=p.xy*perspective*size.z*view.z+pan.xy;
 vec2 d=q-mouse.xy;
 float l=length(d)/min(size.z*view.z,420.);
 float attract=mouse.z*exp(-l*l*11.);
 float repel=mouse.w*exp(-l*l*38.);
 q=mouse.xy+turn(attract*.34-repel*.06)*d*(1.-attract*.135+repel*.08);
 vec2 uv=q/size.xy;
 gl_Position=vec4(uv.x*2.,-uv.y*2.,0.,1.);
 float sparkle=pow(max(0.,sin(2.1*tm+150.*y)),12.);
 float hot=1.-smoothstep(.012,.27,dist);
 float bright=pow(y,9.);
 vec3 warm=mix(vec3(1.,.49,.25),vec3(1.,.84,.59),x);
 vec3 ice=mix(vec3(.17,.48,1.),vec3(.65,.31,1.),.5+.5*sin(t*2.+x*2.+.3));
 ice=mix(ice,vec3(.44,.85,1.),bright);
 vec3 gc=mix(ice,warm,hot);
 float sweep=pow(max(0.,cos(u*3.-tm*2.7+v*.22)),16.);
 float c0=smoothstep(-.86,.81,cs+.21*sin(tm*.7));
 vec3 mc=mix(vec3(.05,.91,.91),vec3(.36,.34,1.),smoothstep(.03,.62,c0));
 mc=mix(mc,vec3(1.,.27,.59),smoothstep(.62,1.,c0));
 mc=mix(mc,vec3(.88,1.,1.),.51*sweep+.28*pow(abs(v),10.));
 float brightM=.62+.58*pow(abs(cos(v*13.)),4.)+.54*sweep+.30*b.z+.38*pow(abs(v),15.);
 float alphaG=(.265+.62*bright+.17*x)*galaxy.w*(1.-smoothstep(.98,1.39,dist));
 float alphaM=brightM*(.28+.46*bright)*strand.w;
 float strength=mix(alphaG,alphaM,m);
 float sz=mix(1.03+x*.67+bright*1.65,1.36+.47*x+.62*bright,m);
 float halo=step(.952,seed.w);
 float rare=step(.996,seed.w);
 strength*=.83+.17*sparkle+.25*bright*sparkle;
 // Diffuse light between the individual stars, only in the galaxy view.
 float dust=(1.-m)*step(.84,seed.w)*(1.-halo)*smoothstep(.09,.29,dist);
 sz*=mix(1.,4.8+2.6*z,dust);
 strength*=mix(1.,.085,dust);
 sz=mix(sz,sz*(4.8+6.*x),halo);
 strength=mix(strength,strength*.12,halo);
 strength+=rare*(.18+.18*sparkle);
 sz*=1.+.045*attract;
 vec3 rgb=mix(gc,mc,m);
 rgb=mix(rgb,vec3(.85,.95,1.),clamp(.38*bright+.055*attract,0.,1.));
 strength*=1.-.60*smoothstep(1.06,2.3,view.z)*hot*(1.-m);
 if(day>.5){rgb=mix(vec3(.12,.23,.9),rgb*.55,.65); strength*=1.5;}
 pigment=vec4(rgb,clamp(strength*(.78+.26*perspective)*(.99-.48*morph),0.,1.));
 star=rare;
 gl_PointSize=clamp(sz*size.w*perspective*sqrt(view.z)*(.9+.10*pan.z),1.,64.);
}`;
const fragmentShader = `
precision mediump float;
varying vec4 pigment;
varying float star;
void main(){
 vec2 p=gl_PointCoord-.5;
 float s=dot(p,p);
 float a=exp(-s*15.)*(1.-smoothstep(.16,.25,s));
 if(star>.5){
  vec2 v=abs(p);
  a+=exp(-s*135.)*3.2+(exp(-v.x*130.)+exp(-v.y*120.))*exp(-s*15.)*.88;
 }
 gl_FragColor=vec4(pigment.rgb,pigment.a*a);
}`;
// A shared rotation and bounded radial drift keep the spiral intact over time.
function galaxyMotion(t) {
  return { spin: (t * 0.16) % (2 * Math.PI), drift: 0.12 * Math.sin(t * 0.43) };
}

function createUniverse(canvas, forceCPU = false) {
  let seed = 143262;
  function rnd() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const bell = () => rnd() + rnd() + rnd() + rnd() - 2,
    ts = Math.PI * 2,
    N = 42000,
    arms = 6;
  const all = new Float32Array(N * 12);
  for (let j = 0; j < N; j++) {
    const i = j * 12,
      core = j % 7 === 1,
      cloud = j % 11 === 0,
      // The CPU path draws every other particle. Both subsequences need all arms.
      lane = (Math.floor(j / 2) + (j % 2) * 3) % arms,
      branch = j % 5 === 0 && !cloud && !core;
    const d = core ? 0.24 * Math.pow(rnd(), 1.7) : 0.035 + Math.pow(rnd(), 0.94) * 1.26;
    // The arms swell around the middle and taper into filaments at the tips.
    // Vary the width along each arm so the dense regions rotate with it.
    const body = Math.sin(Math.PI * d / 1.3);
    const knots = Math.sin(14 * d + lane * 2.4) * Math.cos(6 * d - lane);
    const width = 0.16 + body * (0.075 + 0.055 * knots);
    let t =
      (lane * ts) / arms +
      3.9 * Math.pow(d, 0.81) +
      0.065 * Math.sin(8 * d + lane) +
      bell() * (cloud ? 1.6 : width) +
      0.022 * Math.cos(32 * d + lane);
    if (branch) t -= 0.41 * Math.max(0, d - 0.32);
    if (core) t = ts * rnd();
    all[i] = d;
    all[i + 1] = t;
    all[i + 2] = bell() * (core ? 0.079 : cloud ? 0.144 : 0.028 + width * 0.155 * body);
    all[i + 3] = core ? 0.77 : cloud ? 0.66 : branch ? 0.94 : 1.18 + body * (0.16 - knots * 0.1);
    let streak = j % 9 === 0;
    all[i + 4] = ts * rnd();
    all[i + 5] = streak ? rnd() * 2 - 1 : Math.round(rnd() * 44) / 22 - 1;
    all[i + 6] = bell() * (streak ? 0.119 : 0.002);
    all[i + 7] = streak ? 0.46 : 1;
    all[i + 8] = rnd();
    all[i + 9] = rnd();
    all[i + 10] = rnd();
    all[i + 11] = rnd();
  }
  const gl =
    !forceCPU &&
    canvas.getContext("webgl", {
      alpha: true,
      antialias: false,
      preserveDrawingBuffer: false,
      premultipliedAlpha: true,
      depth: false,
    });
  if (!gl) return software(canvas, all);
  const p = gl.createProgram();
  for (const [kind, src] of [
    [gl.VERTEX_SHADER, vertexShader],
    [gl.FRAGMENT_SHADER, fragmentShader],
  ]) {
    const s = gl.createShader(kind);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
    gl.deleteShader(s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
  gl.useProgram(p);
  let vb = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vb);
  gl.bufferData(gl.ARRAY_BUFFER, all, gl.STATIC_DRAW);
  ["galaxy", "strand", "seed"].forEach((name, i) => {
    let a = gl.getAttribLocation(p, name);
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 4, gl.FLOAT, false, 48, i * 16);
  });
  const uni = {};
  for (let k of ["size", "view", "dynamics", "mouse", "pan", "day"])
    uni[k] = gl.getUniformLocation(p, k);
  gl.enable(gl.BLEND);
  gl.clearColor(0, 0, 0, 0);
  return {
    paint(o) {
      const { w, h, cx, cy, r, ratio, angle, tilt, zoom, t, m, down, pointer, light } = o;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.blendFuncSeparate(
        gl.SRC_ALPHA,
        light ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE,
        gl.ONE,
        gl.ONE_MINUS_SRC_ALPHA,
      );
      gl.uniform4f(uni.size, w, h, r, ratio * Math.min(1.6, Math.max(0.65, r / 195)));
      const { spin, drift } = galaxyMotion(t);
      gl.uniform4f(uni.view, angle, tilt, zoom, spin);
      gl.uniform4f(uni.dynamics, t, m, o.warp, drift);
      gl.uniform4f(uni.mouse, pointer.x - w / 2, pointer.y - h / 2, down, pointer.on);
      gl.uniform3f(uni.pan, cx - w / 2, cy - h / 2, r / 180);
      gl.uniform1f(uni.day, light ? 1 : 0);
      gl.drawArrays(gl.POINTS, 0, N);
    },
    dispose() {
      gl.deleteBuffer(vb);
      gl.deleteProgram(p);
    },
  };
}
function software(canvas, pts) {
  const c = canvas.getContext("2d");
  return {
    paint(o) {
      const { w, h, cx, cy, r, ratio, angle, tilt, zoom, t, m, down, pointer, light } = o;
      const co = Math.cos,
        si = Math.sin,
        k = co(0.998 + tilt),
        l = si(0.998 + tilt),
        p = co(angle),
        q = si(angle),
        ct = co(tilt - 0.17),
        st = si(tilt - 0.17);
      c.setTransform(ratio, 0, 0, ratio, 0, 0);
      c.clearRect(0, 0, w, h);
      c.globalCompositeOperation = light ? "source-over" : "lighter";
      const shades = light
        ? ["#7152d9", "#2361f7", "#336fa9", "#a435a9"]
        : ["#c3a0ff", "#68acff", "#40ede7", "#ff629b"];
      const { spin, drift } = galaxyMotion(t);
      for (let i = 0; i < pts.length; i += 24) {
        let d = pts[i],
          a = pts[i + 1] + angle + spin + drift * d,
          u = pts[i + 4] + t * 0.32,
          v = pts[i + 5],
          z = d * si(a) * l + pts[i + 2] * k,
          x = d * co(a),
          y = d * si(a) * k - pts[i + 2] * l;
        const twist = u / 2 + 1.14 + 0.42 * si(t * 0.5),
          dx = -0.868 * si(u),
          dy = 0.76 * co(2 * u),
          len = Math.sqrt(dx * dx + dy * dy);
        let bx = 0.868 * co(u) + (0.23 * v * co(twist) * dy) / len,
          by = 0.38 * si(2 * u) - (0.23 * v * co(twist) * dx) / len,
          bz = 0.43 * si(u) + v * 0.23 * si(twist) + pts[i + 6];
        let xx = bx * p + bz * q,
          yy = by * ct - (bz * p - bx * q) * st,
          zz = by * st + (bz * p - bx * q) * ct;
        let s = (r * zoom) / (1 - 0.2 * (z * (1 - m) + zz * m));
        let X = cx + ((x * 0.943 + y * 0.333) * (1 - m) + (xx * 0.985 + yy * 0.17) * m) * s,
          Y = cy + ((y * 0.943 - x * 0.333) * (1 - m) + (yy * 0.985 - xx * 0.17) * m) * s;
        if (o.warp > 0.0001) {
          let a = (X - cx) / s,
            b = (Y - cy) / s,
            r0 = Math.hypot(a, b),
            stream = 1.42 * t + pts[i + 10] * Math.PI * 2,
            phase = stream + 4 * pts[i + 8];
          let wave = si(5.2 * r0 - 1.8 * t + 2 * z),
            spin =
              o.warp * (1.7 - 1.43 * r0 + 0.78 * wave + 0.4 * (pts[i + 9] - 0.5) + 0.2 * co(stream));
          let mag = 1 + o.warp * (0.09 + 0.18 * wave),
            spread = 0.055 + 0.28 * pts[i + 8] ** 2;
          let A = (a * co(spin) - b * si(spin)) * mag,
            B = (a * si(spin) + b * co(spin)) * mag;
          X = cx + s * (A + o.warp * (co(phase) * spread + 0.13 * si(B * 6 + t)));
          Y = cy + s * (B + o.warp * (si(phase) * spread + 0.16 * co(A * 5 - t)));
        }
        if (down || pointer.on) {
          let dx = X - pointer.x,
            dy = Y - pointer.y,
            dd = (dx * dx + dy * dy) / Math.min(r * zoom, 420) ** 2,
            a = down * Math.exp(-dd * 11),
            b = pointer.on * Math.exp(-dd * 38),
            rot = a * 0.34 - b * 0.06,
            g = 1 - a * 0.135 + b * 0.08;
          X = pointer.x + g * (dx * co(rot) - dy * si(rot));
          Y = pointer.y + g * (dy * co(rot) + dx * si(rot));
        }
        let size = (0.8 + pts[i + 9] ** 6 * 1.55) * Math.max(0.7, r / 200) ** 0.5 * zoom ** 0.4;
        c.globalAlpha = (0.17 + 0.41 * pts[i + 8]) * (m > 0.5 ? pts[i + 7] : pts[i + 3]);
        c.fillStyle =
          m > 0.5
            ? shades[bx < -0.2 ? 2 : bx > 0.38 ? 3 : 0]
            : d < 0.26 && !light
              ? "#ffd6ad"
              : shades[pts[i + 8] > 0.5 ? 0 : 1];
        c.fillRect(X, Y, size, size);
      }
      c.globalAlpha = 1;
    },
    dispose() {},
  };
}

// The page background lives for the document's lifetime. Navigating between
// tabs must not create another animation loop or reset the current phase.
function mountWaveBackground() {
  const canvas = document.createElement("canvas");
  canvas.id = "spaceField";
  canvas.setAttribute("aria-hidden", "true");
  $("#app").prepend(canvas);
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};

  const mouse = { x: 0, y: 0, dx: 0, dy: 0, active: false };
  let displacement, velocity;
  let w,
    h,
    gap,
    time = 0,
    last = 0,
    frame = 0;

  function resize() {
    w = innerWidth;
    h = innerHeight;
    const ratio = Math.min(1.6, devicePixelRatio, Math.sqrt(4_000_000 / (w * h)));
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    gap = Math.max(w < 650 ? 8 : 10, Math.sqrt((w * h) / 14500));
    const columns = Math.ceil(w / gap) + 1;
    displacement = new Float32Array(columns);
    velocity = new Float32Array(columns);
    refresh();
  }

  // Pointer travel excites a damped wave along the sheet. A stationary
  // pointer adds no energy, and never displaces dots radially.
  function advanceWave() {
    const span = Math.min(145, w * 0.23);
    const dx = Math.max(-36, Math.min(36, mouse.dx));
    const dy = Math.max(-36, Math.min(36, mouse.dy));
    for (let i = 0; i < displacement.length; i++) {
      const u = (i * gap - mouse.x) / span;
      const drag = (dy - dx * u * 2) * Math.exp(-2 * u * u);
      const left = displacement[i - 1] ?? displacement[i];
      const right = displacement[i + 1] ?? displacement[i];
      const bend = left + right - 2 * displacement[i];
      velocity[i] = velocity[i] * 0.8 + bend * 0.56 - displacement[i] * 0.08 + drag * 0.24;
    }
    for (let i = 0; i < displacement.length; i++) displacement[i] += velocity[i];
    mouse.dx = mouse.dy = 0;
  }

  function cloud(x, y, radius, alpha) {
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, "rgba(108,137,255," + alpha + ")");
    gradient.addColorStop(1, "rgba(108,137,255,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }

  // Project one continuous water surface from the far edge towards the viewer.
  // The same perspective applies to particle spacing, height and lateral drift.
  function drawWave(light) {
    const lift = Math.min(h * 0.08, 64);
    const wavelength = Math.max(w, h * 0.86);
    const color = ctx.createLinearGradient(0, 0, 0, h);
    color.addColorStop(0, light ? "#4361b8" : "#90afff");
    color.addColorStop(0.52, light ? "#3552d8" : "#698eff");
    color.addColorStop(1, light ? "#8058bf" : "#ac84ff");
    ctx.fillStyle = color;

    // Overscan both edges so the troughs don't expose a seam during a swell.
    const rowCount = Math.ceil(h / gap);
    for (let row = -Math.ceil(rowCount * 0.23); row <= rowCount * 1.16; row++) {
      const depth = row / rowCount;
      const perspective = 1 / (1.55 - 0.83 * depth);
      const level = depth * 0.72 * perspective;
      const spacing = gap * perspective;
      const columns = Math.ceil((w / 2 + h * 0.034) / spacing);
      const height = h * 0.041 * perspective ** 1.5;
      const swell = depth * 31.4 - time * 1.24;
      const cross = depth * 19.6 - time * 0.94;
      const ripple = depth * 54.2 - time * 1.75;

      for (let col = -columns; col <= columns; col++) {
        const u = col * gap / wavelength;
        // Oblique swells travel at different speeds. Their phase varies across
        // the wavefront, breaking up the crests without separate ribbons.
        const a = swell + 4.3 * u + 0.85 * Math.sin(8.2 * u + depth * 3.1 + time * 0.24);
        const b = cross - 9.6 * u + 0.65 * Math.cos(5.8 * u - depth * 4.7);
        const c = ripple + 14.8 * u + 1.2 * Math.sin(b);
        const elevation = Math.sin(a) + 0.56 * Math.sin(b) + 0.22 * Math.sin(c);
        const x = w / 2 + col * spacing + height * (0.17 * Math.cos(a) - 0.12 * Math.cos(b));
        if (x < -3 || x > w) continue;
        const baseY = level * h - elevation * height;
        if (baseY < -lift || baseY > h + lift) continue;

        const index = Math.max(0, x / gap);
        const i = Math.floor(index);
        const left = displacement[i], right = displacement[i + 1] ?? left;
        const shift = lift * Math.tanh((left + (right - left) * (index - i)) / lift);
        const distance = (baseY - mouse.y) / h;
        const y = baseY + shift / (1 + 7 * distance * distance);
        const crest = Math.max(0, Math.min(1, 0.46 + elevation * 0.38));
        const shade = 0.64 + 0.36 * (2 * x / w - 1) ** 2;
        const opacity = (0.125 + 0.32 * crest) * shade;
        ctx.globalAlpha = light ? 0.035 + opacity * 0.52 : opacity;
        const side = (1.15 + 0.62 * crest) * Math.sqrt(perspective);
        ctx.fillRect(x, y, side, side);
      }
    }
  }

  function draw(stamp) {
    frame = 0;
    if (document.hidden || canvas.hidden) return;
    const paused = motionQuery.matches || (currentTab === "overview" && orbitPaused);
    if (!paused) frame = requestAnimationFrame(draw);
    // Cap background work independently of the interactive foreground.
    if (last && stamp - last < 32) return;
    if (last && !paused) time += Math.min(stamp - last, 80) / 1000;
    last = stamp;
    const light = document.documentElement.dataset.dark === "false";
    advanceWave();
    ctx.clearRect(0, 0, w, h);
    ctx.globalAlpha = 1;
    cloud(w * 0.82, h * 0.35, w * 0.44, 0.062);
    drawWave(light);
    ctx.globalAlpha = 1;
  }

  function refresh() {
    last = 0;
    canvas.hidden = document.body.classList.contains("in-space");
    if (canvas.hidden || document.hidden || motionQuery.matches) {
      cancelAnimationFrame(frame);
      frame = 0;
      mouse.active = false;
      mouse.dx = mouse.dy = 0;
      displacement.fill(0);
      velocity.fill(0);
    }
    if (!frame && !canvas.hidden && !document.hidden) frame = requestAnimationFrame(draw);
  }
  addEventListener("resize", resize);
  addEventListener(
    "pointermove",
    (e) => {
      if (canvas.hidden || motionQuery.matches) return;
      if (mouse.active) {
        mouse.dx += e.clientX - mouse.x;
        mouse.dy += e.clientY - mouse.y;
      }
      mouse.active = true;
      mouse.x = e.clientX;
      mouse.y = e.clientY;
    },
    { passive: true },
  );
  document.addEventListener("pointerleave", () => {
    mouse.active = false;
  });
  document.addEventListener("visibilitychange", refresh);
  motionQuery.addEventListener("change", () => {
    orbitPaused = motionQuery.matches;
    refresh();
  });
  resize();
  return refresh;
}
const refreshWaves = mountWaveBackground();

const DEFAULT_ZOOM = 1.3;
let world = 0,
  homeZoom = DEFAULT_ZOOM;
function sceneMarkup(points, total) {
  return `<div class="art scene">
 <canvas class="interact" tabindex="0" aria-label="交互粒子场景，按下左键扭曲粒子，松开切换星系和莫比乌斯环，拖动旋转，滚轮缩放，回车切换图形，空格暂停，B 键铺满背景，0 键重置，F 键切换沉浸模式"></canvas>
 <canvas class="sky" aria-hidden="true"></canvas>
${points.map((item, i) => `<button class="tag2" title="${escapeHtml(item.name)} · ${num(item.calls)} 次请求 · ${money(item.cost)}" onclick="showEndpoint(${i})"><span>${escapeHtml(item.label)}</span><strong>${total ? percent(item.calls / total) : "—"}</strong></button>`).join("")}
 <div class="fullTop"><div class="mark">${mark}<span>LLM Gateway</span></div><button class="spaceClose" title="退出沉浸模式 (Esc)" aria-label="退出沉浸模式">${icon("close", 23)}</button></div>
 </div>`;
}
function mountScene(points) {
  document.body.classList.add("has-scene");
  const canvas = $(".interact"),
    root = canvas.parentElement,
    ctx = canvas.getContext("2d");
  const stage = document.createElement("div"),
    aura = document.createElement("canvas");
  stage.className = "cosmosLayer";
  stage.setAttribute("aria-hidden", "true");
  const veil = document.createElement("div");
  veil.className = "veil";
  let sky = $(".sky"),
    renderer;
  try {
    renderer = createUniverse(sky);
  } catch (err) {
    console.warn("Particle rendering fallback", err);
    const fresh = sky.cloneNode();
    sky.replaceWith(fresh);
    sky = fresh;
    renderer = createUniverse(sky, true);
  }
  const tags = [...root.querySelectorAll(".tag2")],
    list = [...document.querySelectorAll("button.uses")];
  stage.append(sky, aura, veil);
  $("#app").insertBefore(stage, $("#app main"));
  const tau = 2 * Math.PI,
    cos = Math.cos,
    sin = Math.sin,
    clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  let active = true,
    visible = true,
    frame = 0,
    last = 0,
    dirty = true,
    full = false,
    hot = -1,
    drag = null,
    pinch = null,
    vx = 0,
    vy = 0,
    startMorph = world,
    phase = 1,
    scaleTarget = homeZoom,
    angle0 = 0,
    tilt0 = 0,
    dx = 0,
    dy = 0,
    aimX = 0,
    aimY = 0,
    touchTimer = null,
    lastTouch = null;
  const touches = new Map(),
    pointer = { x: 0, y: 0, on: 0 },
    o = {
      w: 1,
      h: 1,
      r: 1,
      cx: 0,
      cy: 0,
      t: 0,
      angle: 0,
      tilt: 0,
      ratio: 1,
      zoom: homeZoom,
      m: world,
      warp: 0,
      down: 0,
      pointer,
      light: false,
    };
  const stars = Array.from({ length: 680 }, (_, i) => [
    noise(i * 1.46),
    noise(i * 83.13),
    noise(i * 87),
    noise(i * 9),
  ]);
  const nodes = [];
  let vw = 0,
    vh = 0,
    resolution = 1,
    previousFade = -1,
    fieldDrag = null;
  let lensX = 0,
    lensY = 0,
    contact = 0;
  const field = aura.getContext("2d");
  const smooth = (x) => {
    let t = clamp(x, 0, 1);
    return t * t * (3 - 2 * t);
  };
  function sizeField() {
    vw = stage.clientWidth;
    vh = stage.clientHeight;
    if (!vw || !vh) return;
    resolution = Math.min(2, Math.max(1.25, devicePixelRatio), Math.sqrt(4500000 / (vw * vh)));
    for (let el of [sky, aura]) {
      el.width = Math.round(vw * resolution);
      el.height = Math.round(vh * resolution);
    }
    field.setTransform(resolution, 0, 0, resolution, 0, 0);
    refresh();
  }
  function drawField() {
    const box = canvas.getBoundingClientRect();
    const amount = full ? 0 : smooth((o.zoom - 1) / 0.76);
    const centerX = box.left + o.cx,
      centerY = box.top + o.cy;
    const px = vw < 830 ? 0.5 : 0.572,
      py = vw < 830 ? 0.537 : 0.366;
    const cx = centerX * (1 - amount) + vw * px * amount,
      cy = centerY * (1 - amount) + vh * py * amount;
    const desired = Math.max(vw * 0.62, Math.min(vh * 0.82, vw * 0.79)) * (1 - 0.11 * o.m);
    const size = full ? o.r * o.zoom : o.r * o.zoom + (desired / 2 - o.r) * amount * o.zoom;
    const f = Math.round(amount * 100) / 100;
    if (previousFade !== f) {
      previousFade = f;
      stage.style.setProperty("--fade", f);
      document.body.style.setProperty("--cover", f);
      root.toggleAttribute("data-wide", f > 0.06);
    }
    const view = {
      ...o,
      w: vw,
      h: vh,
      cx,
      cy,
      r: Math.min(size, Math.max(o.r, 305)),
      zoom: Math.max(1, size / Math.max(o.r, 305)),
      ratio: resolution,
      pointer: { x: lensX, y: lensY, on: pointer.on },
    };
    if (size < o.r) {
      view.r = o.r;
      view.zoom = o.zoom;
    }
    if (!full) {
      view.tilt -= 0.11 * amount;
      view.angle += 0.12 * amount;
    }
    background(view);
    renderer.paint(view);
  }
  const stopCtrl = new AbortController(),
    listen = (el, name, fn, opts = {}) =>
      el.addEventListener(name, fn, { ...opts, signal: stopCtrl.signal });
  const shine = (x, y, size, rgb, a) => {
    let g = ctx.createRadialGradient(x, y, 0, x, y, size);
    g.addColorStop(0, "rgba(" + rgb + "," + a + ")");
    g.addColorStop(0.27, "rgba(" + rgb + "," + a * 0.32 + ")");
    g.addColorStop(1, "rgba(" + rgb + ",0)");
    ctx.fillStyle = g;
    ctx.fillRect(x - size, y - size, 2 * size, 2 * size);
  };
  function circle(x, y, r, col) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, tau);
    ctx.fillStyle = col;
    ctx.fill();
  }

  function resize() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    const ratio = Math.min(full ? 1.65 : 2.2, Math.max(1.5, devicePixelRatio));
    for (let el of [canvas]) {
      el.width = Math.round(w * ratio);
      el.height = Math.round(h * ratio);
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    sizeField();
    o.w = w;
    o.h = h;
    o.ratio = ratio;
    o.light = document.documentElement.dataset.dark === "false";
    o.cx = w * 0.502;
    o.cy = h * (full ? 0.49 : 0.45);
    o.r = Math.min(w * (full ? 0.354 : 0.342), h * (full ? 0.47 : 0.485));
    const Y = full && w < h ? [0.265, 0.235, 0.725, 0.69] : [0.26, 0.21, 0.68, 0.65];
    for (let i = 0; i < points.length; i++) {
      const left = i % 2 === 0;
      tags[i].style.top = 100 * Y[i] + "%";
      tags[i].style[left ? "right" : "left"] = full && w < h ? "73%" : "84%";
      nodes[i] = {
        x: o.cx + o.r * [-0.58, 0.43, -0.38, 0.62][i],
        y: o.cy + o.r * [-0.19, -0.385, 0.37, 0.145][i],
        ex: w * (left ? 0.175 : 0.825),
        ey: h * Y[i],
      };
    }
    refresh();
  }
  function highlight(i) {
    if (hot === i) return;
    hot = i;
    root.classList.toggle("hasHot", i !== -1);
    tags.forEach((a, j) => {
      a.classList.toggle("lit", j === i);
      list[j]?.classList.toggle("lit", j === i);
    });
    canvas.style.cursor = i < 0 ? "grab" : "pointer";
    refresh();
  }
  function glow(x, y, size, rgb, a) {
    let g = field.createRadialGradient(x, y, 0, x, y, size);
    g.addColorStop(0, "rgba(" + rgb + "," + a + ")");
    g.addColorStop(0.27, "rgba(" + rgb + "," + a * 0.32 + ")");
    g.addColorStop(1, "rgba(" + rgb + ",0)");
    field.fillStyle = g;
    field.fillRect(x - size, y - size, 2 * size, 2 * size);
  }
  function flare(x, y, r, alpha) {
    field.save();
    field.translate(x, y);
    field.rotate(-0.16);
    field.globalAlpha = alpha;
    glow(0, 0, r * 1.8, o.light ? "95,119,255" : "126,181,255", 0.59);
    for (let k of [0, 1]) {
      field.rotate((k * Math.PI) / 2);
      const g = field.createLinearGradient(-r, 0, r, 0);
      g.addColorStop(0, "transparent");
      g.addColorStop(0.5, o.light ? "#684ce5" : "#e0fcff");
      g.addColorStop(1, "transparent");
      field.fillStyle = g;
      field.fillRect(-r, -0.5, r * 2, 1);
    }
    field.beginPath();
    field.arc(0, 0, 1.25, 0, tau);
    field.fillStyle = o.light ? "#5344cc" : "#fff";
    field.fill();
    field.restore();
  }
  function background(view) {
    const { cx, cy, r, t, w, h, m, zoom, light } = view;
    field.clearRect(0, 0, w, h);
    field.globalCompositeOperation = light ? "source-over" : "lighter";
    for (let j = 0; j < stars.length; j++) {
      const [a, b, k, f] = stars[j],
        x = (a * w + sin(t * 0.11 + f * 7) * 5 + dx * f * 26 + w) % w,
        y = (b * h + cos(t * 0.16 + a * 5) * 4 + dy * k * 21 + h) % h;
      const vis = Math.min(1, (1 - Math.abs((y / h) * 2 - 1)) * 7) * (full ? 1 : 0.62);
      field.globalAlpha = vis * (0.28 + 0.19 * sin(t * 1.3 + f * 7) + 0.23 * k);
      field.fillStyle = light ? "#6176c0" : "#96baff";
      field.fillRect(x, y, 0.56 + k, 0.56 + k);
      if (j % 77 === 0) flare(x, y, 4 + 4 * k, vis * (0.48 + 0.26 * sin(t + f * 9)));
    }
    field.globalAlpha = 1;
    if (m < 1) {
      let s = Math.pow(zoom, 0.77) * r;
      field.save();
      field.translate(cx, cy);
      field.rotate(-0.34);
      field.scale(1, Math.max(0.24, Math.abs(cos(0.998 + o.tilt))));
      field.globalAlpha = (1 - m) * (light ? 0.48 : 0.83) * (1 - 0.82 * o.warp);
      glow(0, 0, s * 1.24, "105,80,217", 0.34);
      glow(0, 0, s * 0.7, "97,149,246", 0.3);
      glow(0, 0, s * 0.45, light ? "202,94,166" : "253,135,87", 0.68);
      glow(0, 0, s * 0.22, light ? "174,120,232" : "255,183,90", 1);
      glow(0, 0, s * 0.075, "255,246,193", 1);
      field.restore();
      flare(cx, cy, Math.min(130, s * 0.32), (1 - m) * 0.84 * (1 - 0.85 * o.warp));
    }
    if (m > 0) {
      glow(cx - zoom * r * 0.59, cy + r * 0.1, zoom * r * 0.88, "35,212,240", m * 0.19);
      glow(cx + zoom * r * 0.62, cy - r * 0.1, zoom * r * 0.93, "245,82,182", m * 0.19);
    }
    if (full)
      for (let k = 0; k < 3; k++) {
        let p = (t * 0.24 + k * 0.31) % 1,
          x = w * (1.17 - p * 1.44),
          y = h * ((0.3 * k + 0.5 * p) % 1);
        const g = field.createLinearGradient(x, y, x + 78, y - 30);
        g.addColorStop(0, "rgba(180,199,255,.56)");
        g.addColorStop(1, "transparent");
        field.beginPath();
        field.moveTo(x, y);
        field.lineTo(x + 78, y - 30);
        field.strokeStyle = g;
        field.lineWidth = 1;
        field.stroke();
      }
    field.globalCompositeOperation = "source-over";
  }
  function drawLinks() {
    const { cx, cy, r, t, m, zoom, light, w } = o;
    nodes.forEach(({ x, y, ex, ey }, i) => {
      let on = hot === i,
        faded = hot >= 0 && !on;
      const mid = x + (ex - x) * 0.56;
      ctx.globalAlpha = faded ? 0.26 : 1;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.bezierCurveTo(mid, y, mid, ey, ex, ey);
      ctx.strokeStyle = light ? "rgba(61,86,194,.69)" : on ? "#f3fcff" : "rgba(171,195,255,.59)";
      ctx.lineWidth = on ? 1.65 : 0.85;
      ctx.stroke();
      function pos(s) {
        let b = 1 - s;
        return [
          b * b * b * x + 3 * s * b * mid + s * s * s * ex,
          b * b * (1 + 2 * s) * y + s * s * (3 - 2 * s) * ey,
        ];
      }
      let u = (t * (0.83 - 0.13 * i) + i * 0.243) % 1;
      for (let j = 0; j < 10; j++) {
        let [X, Y] = pos((1 + u - 0.014 * j) % 1);
        circle(X, Y, 1.6 - j * 0.13, light ? "#7a71da" : "rgba(205,242,255," + (1 - j * 0.096) + ")");
        if (!j) shine(X, Y, 7, "112,187,255", 0.81);
      }
      let p = (t * 0.74 + i * 0.19) % 1;
      circle(ex, ey, 1.65, light ? "#646add" : "#bcd7ff");
      ctx.beginPath();
      ctx.arc(x, y, (on ? 10 : 6) + p * 12, 0, tau);
      ctx.strokeStyle = "rgba(" + (light ? "92,115,216" : "163,215,255") + "," + (1 - p) * 0.8 + ")";
      ctx.lineWidth = 0.95;
      ctx.stroke();
      shine(x, y, on ? 32 : 18, "120,181,255", 0.96);
      circle(x, y, on ? 7 : 5, light ? "rgba(93,95,208,.39)" : "rgba(177,213,255,.26)");
      circle(x, y, on ? 4 : 2.65, light ? "#4d49a4" : "#fff");
      ctx.globalAlpha = 1;
    });
  }
  function refresh() {
    dirty = true;
    queue();
  }
  function queue() {
    if (!frame && active && !document.hidden) frame = requestAnimationFrame(tick);
  }
  function tick(stamp) {
    frame = 0;
    if (!active || document.hidden) return;
    if (!dirty && last && stamp - last < 21) {
      queue();
      return;
    }
    const dt = Math.min(0.06, Math.max(0, (stamp - (last || stamp)) / 1000));
    last = stamp;
    const d = orbitPaused ? 0 : dt;
    o.t += d;
    contact = Math.max(0, contact - d);
    if (!press && phase < 1) {
      phase = orbitPaused ? 1 : Math.min(1, phase + dt * 0.81);
      o.m = startMorph + (world - startMorph) * phase * phase * (3 - 2 * phase);
    }
    if (!drag && !pinch) {
      angle0 += vx * d;
      tilt0 += vy * d;
      vx *= Math.exp(-d * 4);
      vy *= Math.exp(-d * 4);
    }
    if (!orbitPaused) {
      dx += (aimX - dx) * Math.min(dt * 5, 1);
      dy += (aimY - dy) * Math.min(dt * 5, 1);
    }
    o.angle = angle0 + dx * 0.13;
    o.tilt = tilt0 + dy * 0.115;
    const z = scaleTarget - o.zoom;
    o.zoom += orbitPaused || Math.abs(z) < 0.001 ? z : z * (1 - Math.exp(-dt * 10));
    const reach = press ? 1 : 0;
    o.warp = orbitPaused ? reach : o.warp + (reach - o.warp) * (1 - Math.exp(-dt * (press ? 10 : 4.6)));
    if (Math.abs(reach - o.warp) < 0.0001) o.warp = reach;
    const target = orbitPaused ? 0 : press ? 0.46 : contact > 0 ? 0.62 : 0;
    o.down += (target - o.down) * (1 - Math.exp(-dt * (target > o.down ? 8 : 3.5)));
    if (visible || full || o.zoom > 1.001) drawField();
    else {
      field.clearRect(0, 0, vw, vh);
      stage.style.visibility = "hidden";
    }
    if (visible || full || o.zoom > 1.001) stage.style.visibility = "visible";
    if (visible) {
      ctx.clearRect(0, 0, o.w, o.h);
      drawLinks();
    }
    dirty = false;
    if (!orbitPaused || Math.abs(scaleTarget - o.zoom) > 0.0001 || (!press && phase < 1)) queue();
  }
  let press = null;
  function cancelPress() {
    if (!press) return;
    press = null;
    refresh();
  }
  function beginPress(event, gesture) {
    if (
      event.pointerType !== "mouse" ||
      event.button !== 0 ||
      event.buttons !== 1 ||
      event.ctrlKey ||
      gesture.i >= 0
    )
      return;
    press = gesture;
    o.warp = Math.max(o.warp, 0.12);
    refresh();
  }
  function releasePress(event, gesture) {
    if (!gesture || press !== gesture || event.pointerId !== gesture.id) return;
    const change = event.button === 0 && !gesture.moved;
    cancelPress();
    if (change) {
      clearTimeout(touchTimer);
      lastTouch = null;
      highlight(-1);
      switchWorld();
    }
  }
  function abortGesture() {
    clearTimeout(touchTimer);
    lastTouch = null;
    cancelPress();
    drag = pinch = fieldDrag = null;
    touches.clear();
    vx = vy = pointer.on = 0;
    canvas.style.cursor = "grab";
    highlight(-1);
    refresh();
  }
  listen(window, "blur", abortGesture);
  listen(document, "visibilitychange", () => {
    if (document.hidden) abortGesture();
  });
  listen(canvas, "lostpointercapture", (e) => {
    if (drag?.id === e.pointerId) abortGesture();
  });
  listen(
    window,
    "pointermove",
    (e) => {
      if (press && press.id === e.pointerId && !(e.buttons & 1)) abortGesture();
    },
    { capture: true },
  );
  function reset() {
    angle0 = tilt0 = dx = dy = vx = vy = aimX = aimY = 0;
    pointer.on = 0;
    setZoom(DEFAULT_ZOOM);
  }
  function setZoom(z) {
    scaleTarget = clamp(z, 0.55, full ? 5 : 3.5);
    if (!full) homeZoom = scaleTarget;
    refresh();
  }
  function toggleCover() {
    if (scaleTarget > DEFAULT_ZOOM + 0.05) reset();
    else setZoom(2);
  }
  function pause() {
    orbitPaused = !orbitPaused;
    refreshWaves();
    vx = vy = 0;
    last = 0;
    if (orbitPaused) {
      contact = 0;
      o.down = 0;
      pointer.on = 0;
    }
    refresh();
  }
  function fullscreen() {
    abortGesture();
    full = !full;
    root.classList.toggle("full", full);
    document.body.classList.toggle("in-space", full);
    refreshWaves();
    if (full) root.prepend(stage);
    else $("#app").insertBefore(stage, $("#app main"));
    scaleTarget = full ? DEFAULT_ZOOM : homeZoom;
    o.zoom = scaleTarget;
    vx = vy = 0;
    resize();
    canvas.focus({ preventScroll: true });
  }
  function switchWorld() {
    world = 1 - world;
    startMorph = o.m;
    phase = 0;
    angle0 = tilt0 = dx = dy = vx = vy = aimX = aimY = 0;
    contact = 0;
    refresh();
  }
  function at(e) {
    let r = canvas.getBoundingClientRect(),
      x = e.clientX - r.left,
      y = e.clientY - r.top;
    return {
      x,
      y,
      i: nodes.findIndex((p) => Math.hypot(x - p.x, y - p.y) < Math.max(14, Math.min(22, o.r * 0.085))),
    };
  }
  function point(e) {
    const p = at(e);
    if (contact === 0 || drag) {
      lensX = e.clientX;
      lensY = e.clientY;
    }
    pointer.on = orbitPaused ? 0 : 1;
    return p;
  }
  listen(window, "pointermove", (e) => {
    if (!full && o.zoom > 1.05 && !drag && !pinch && e.pointerType !== "touch" && contact === 0) {
      lensX = e.clientX;
      lensY = e.clientY;
      pointer.on = orbitPaused ? 0 : 1;
    }
  });
  const onField = (e) =>
    !full &&
    o.zoom > 1.05 &&
    !e.target.closest("button,input,select,canvas,a,dialog,header,table,.lead,.under,.endnote");
  listen(window, "pointerdown", (e) => {
    if (!onField(e) || e.button !== 0) return;
    if (!orbitPaused) {
      lensX = e.clientX;
      lensY = e.clientY;
      contact = 0.25;
      refresh();
    }
    if (e.pointerType === "mouse") {
      fieldDrag = { x: e.clientX, y: e.clientY, id: e.pointerId };
      e.target.setPointerCapture(e.pointerId);
      vx = vy = 0;
      beginPress(e, fieldDrag);
    }
  });
  listen(window, "pointermove", (e) => {
    if (!fieldDrag || fieldDrag.id !== e.pointerId || !(e.buttons & 1)) return;
    if (!fieldDrag.moved && Math.hypot(e.clientX - fieldDrag.x, e.clientY - fieldDrag.y) < 6) return;
    fieldDrag.moved = true;
    angle0 += (e.clientX - fieldDrag.x) * 0.005;
    tilt0 += (e.clientY - fieldDrag.y) * 0.005;
    fieldDrag.x = e.clientX;
    fieldDrag.y = e.clientY;
    refresh();
  });
  listen(
    window,
    "pointerup",
    (e) => {
      if (fieldDrag?.id !== e.pointerId) return;
      const prev = fieldDrag;
      fieldDrag = null;
      releasePress(e, prev);
    },
    { capture: true },
  );
  listen(
    window,
    "pointercancel",
    (e) => {
      if (fieldDrag?.id === e.pointerId) abortGesture();
    },
    { capture: true },
  );
  listen(
    window,
    "wheel",
    (e) => {
      if (!onField(e) || !e.ctrlKey) return;
      e.preventDefault();
      setZoom(scaleTarget * Math.exp(-clamp(e.deltaY, -140, 140) * 0.012));
    },
    { passive: false },
  );
  function distance() {
    let [a, b] = [...touches.values()];
    return Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
  }
  canvas.onpointerdown = (e) => {
    if (e.button !== 0 || touches.size >= 2) return;
    contact = 0;
    canvas.setPointerCapture(e.pointerId);
    let p = point(e);
    touches.set(e.pointerId, p);
    vx = vy = 0;
    if (touches.size === 2) {
      cancelPress();
      pinch = { dist: distance(), scale: scaleTarget };
      drag = null;
      return;
    }
    drag = { ...p, id: e.pointerId, sx: p.x, sy: p.y, moved: false, stamp: e.timeStamp };
    beginPress(e, drag);
    canvas.style.cursor = "grabbing";
    refresh();
  };
  canvas.onpointermove = (e) => {
    let p = point(e);
    if (touches.has(e.pointerId)) touches.set(e.pointerId, p);
    if (pinch && touches.size === 2) {
      setZoom((pinch.scale * distance()) / pinch.dist);
      return;
    }
    if (!drag) {
      if (e.pointerType !== "touch") {
        highlight(p.i);
        aimX = clamp((p.x - o.cx) / o.r, -1, 1);
        aimY = clamp((p.y - o.cy) / o.r, -1, 1);
      }
      return;
    }
    if (drag.id !== e.pointerId) return;
    const X = p.x - drag.x,
      Y = p.y - drag.y,
      dt = Math.max(0.012, (e.timeStamp - drag.stamp) / 1000);
    if (!drag.moved && Math.hypot(p.x - drag.sx, p.y - drag.sy) < 6) return;
    drag.moved = true;
    highlight(-1);
    canvas.style.cursor = "grabbing";
    angle0 += (X / o.r) * 1.26;
    tilt0 += (Y / o.r) * 1.18;
    vx = clamp(X / (o.r * dt), -3.6, 3.6);
    vy = clamp(Y / (o.r * dt), -3.6, 3.6);
    drag.x = p.x;
    drag.y = p.y;
    drag.stamp = e.timeStamp;
    refresh();
  };
  canvas.onpointerup = (e) => {
    touches.delete(e.pointerId);
    if (touches.size < 2) pinch = null;
    if (!drag || drag.id !== e.pointerId) return;
    let p = at(e),
      old = drag;
    drag = null;
    canvas.style.cursor = "grab";
    if (e.timeStamp - old.stamp > 90) vx = vy = 0;
    releasePress(e, old);
    if (!old.moved) {
      if (old.i >= 0 && old.i === p.i) {
        showEndpoint(p.i);
        return;
      }
      if (e.pointerType === "mouse") return;
      if (!orbitPaused) {
        lensX = e.clientX;
        lensY = e.clientY;
        contact = 0.26;
        refresh();
      }
      if (lastTouch && Math.hypot(p.x - lastTouch.x, p.y - lastTouch.y) < 30) {
        setZoom(scaleTarget <= DEFAULT_ZOOM + 0.05 ? 2 : DEFAULT_ZOOM);
        clearTimeout(touchTimer);
        lastTouch = null;
      } else {
        // Keep double-tap zoom when the scene switcher is no longer visible.
        clearTimeout(touchTimer);
        lastTouch = p;
        touchTimer = setTimeout(() => {
          lastTouch = null;
          if (!drag && !pinch) switchWorld();
        }, 320);
      }
    }
    if (e.pointerType === "touch") {
      pointer.on = 0;
      highlight(-1);
    }
  };
  canvas.onpointerleave = () => {
    if (!drag) {
      aimX = aimY = pointer.on = 0;
      highlight(-1);
    }
  };
  canvas.onpointercancel = abortGesture;
  listen(
    canvas,
    "wheel",
    (e) => {
      e.preventDefault();
      setZoom(
        scaleTarget *
          Math.exp(-clamp(e.deltaY * (e.deltaMode ? 15 : 1), -200, 200) * (e.ctrlKey ? 0.012 : 0.0021)),
      );
    },
    { passive: false },
  );
  listen(window, "keydown", (e) => {
    if (e.key === "Escape" && full) {
      fullscreen();
      return;
    }
    if (e.key === "Escape" && Math.abs(scaleTarget - DEFAULT_ZOOM) > 0.001) {
      reset();
      return;
    }
    if (e.target.closest("input,select,textarea")) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key.toLowerCase() === "b" && !full && !e.repeat) {
      toggleCover();
      return;
    }
    if (e.key.toLowerCase() === "f" && !e.repeat) {
      fullscreen();
      return;
    }
    if (e.target !== canvas) return;
    if (e.key === "Enter" && !e.repeat) {
      e.preventDefault();
      switchWorld();
      return;
    }
    if (e.key === " ") {
      pause();
      e.preventDefault();
      return;
    }
    if (e.key === "+" || e.key === "=") setZoom(scaleTarget * 1.25);
    if (e.key === "-") setZoom(scaleTarget / 1.25);
    if (e.key === "0") reset();
    if (!e.key.startsWith("Arrow")) return;
    e.preventDefault();
    angle0 += e.key === "ArrowRight" ? 0.26 : e.key === "ArrowLeft" ? -0.26 : 0;
    tilt0 += e.key === "ArrowDown" ? 0.24 : e.key === "ArrowUp" ? -0.24 : 0;
    refresh();
  });
  root.querySelector(".spaceClose").onclick = fullscreen;
  for (let items of [tags, list.slice(0, points.length)])
    items.forEach((el, i) => {
      el.onpointerenter = el.onfocus = () => highlight(i);
      el.onpointerleave = el.onblur = () => highlight(-1);
    });
  const ro = new ResizeObserver(resize);
  ro.observe(root);
  ro.observe(stage);
  listen(window, "scroll", refresh, { passive: true });
  const io = new IntersectionObserver((entries) => {
    visible = entries[0].isIntersecting;
    refresh();
  });
  io.observe(canvas);
  listen(document, "visibilitychange", () => {
    last = 0;
    refresh();
  });
  listen(motionQuery, "change", refresh);
  resize();
  cancelAnimationFrame(frame);
  tick(performance.now());
  stopOrbit = () => {
    clearTimeout(touchTimer);
    cancelPress();
    active = false;
    cancelAnimationFrame(frame);
    ro.disconnect();
    io.disconnect();
    stopCtrl.abort();
    renderer.dispose();
    stage.remove();
    document.body.style.removeProperty("--cover");
    stopOrbit = null;
    document.body.classList.remove("in-space");
    refreshWaves();
    document.body.classList.remove("has-scene");
  };
}
