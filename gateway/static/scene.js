"use strict";
// Local particle renderer. Only the labels, highlights and links depend on usage.
function noise(x) {
  return Math.sin(912.68 * x + 103) * 0.5 + 0.5;
}
let stopOrbit = null;
const motionQuery = matchMedia("(prefers-reduced-motion: reduce)");
let reducedMotion = motionQuery.matches,
  orbitPaused = reducedMotion;
const vertexShader = `
precision highp float;
attribute vec4 galaxy;
attribute vec4 strand;
attribute vec4 seed;
uniform vec4 size;
uniform vec4 view;
uniform vec4 dynamics;
uniform vec3 mouse;
uniform vec4 front; // press in projected model units, travel, fade
uniform vec3 propagation; // inverse reach, cloud radius and point-size ratios

uniform vec2 pan;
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
 g.yz=turn(.998+view.y)*g.yz;
 g.xz=turn(-view.x)*g.xz;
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
 b.xz=turn(.19*sin(tm*.44)-view.x)*b.xz;
 b.yz=turn(-.2+.20*cos(tm*.42)+view.y)*b.yz;
 b.xy=turn(-.17+.045*sin(tm*.29))*b.xy;
 float warp=dynamics.z, expansion=1., pointScale=1., crest=0.;
 vec2 swirl=vec2(0.);
 if(front.w>0.){
   // Measure before distortion, in the same projection used for gl_Position.
   vec3 source=mix(g,b,m);
   vec2 delta=source.xy/max(.62,1.-source.z*.21)-front.xy;
   float radius=length(delta);
   float delay=clamp((radius-.10)*propagation.x,0.,1.)*(.49+.13*z);
   float age=clamp((front.z-delay)/.38,0.,1.);
   // The leading edge curls around the press; the cloud follows behind it.
   crest=4.*age*(1.-age)*front.w;
   float impulse=crest/(1.+4.4*radius);
   float push=impulse*((.82+.56*x)*smoothstep(0.,.45,age)-.32);
   swirl=turn(impulse*(.92+.62*y))*delta*(1.+push)-delta;
   float k=smoothstep(.28,1.,age)*front.w;
   m=mix(m,.5,k);
   warp=mix(warp,1.,k);
   expansion=mix(1.,propagation.y,k);
   pointScale=mix(1.,propagation.z,k);
 }
 float morph=4.*m*(1.-m);
 vec3 p=mix(g,b,m);
 p+=morph*(vec3(x,y,z)-.5)*.72;
 p.xy=turn(morph*(.78+z*.75))*p.xy;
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
 vec2 q=(p.xy*perspective*expansion+swirl)*size.z*view.z+pan.xy;
 vec2 d=q-mouse.xy;
 float l=length(d)/min(size.z*view.z,420.);
 float attract=mouse.z*exp(-l*l*11.);
 q=mouse.xy+turn(attract*.25)*d*(1.-attract*.15);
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
 float strength=mix(alphaG,alphaM,m)*(1.+.22*crest);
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
 gl_PointSize=clamp(sz*size.w*perspective*pointScale,1.,64.);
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

// Also used by the glow and the 2D fallback. Keep the travel and local
// response in sync with the vertex shader above.
function waveAt(out, wave, x, y, spread = 0.5, twist = 0.5, seed = 0.5) {
  const px = x - wave.x, py = y - wave.y;
  const radius = Math.sqrt(px * px + py * py);
  const delay = Math.min(1, Math.max(0, (radius - 0.10) / wave.reach)) * (0.49 + 0.13 * seed);
  const age = Math.min(1, Math.max(0, (wave.phase - delay) / 0.38));
  out.mix = smooth((age - 0.28) / 0.72) * wave.fade;
  out.crest = 4 * age * (1 - age) * wave.fade;
  if (!out.crest) {
    out.x = out.y = 0;
    return out;
  }
  const impulse = out.crest / (1 + 4.4 * radius);
  const turn = impulse * (0.92 + 0.62 * twist);
  const mag = 1 + impulse * ((0.82 + 0.56 * spread) * smooth(age / 0.45) - 0.32);
  const c = Math.cos(turn) * mag, s = Math.sin(turn) * mag;
  out.x = c * px - s * py - px;
  out.y = s * px + c * py - py;
  return out;
}
function smooth(x) {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}
function pointScale(r, zoom) {
  return Math.min(1.6, Math.max(0.65, r / 195)) * Math.sqrt(zoom) * (0.9 + 0.1 * r / 180);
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
  for (let k of ["size", "view", "dynamics", "mouse", "pan", "day", "front", "propagation"])
    uni[k] = gl.getUniformLocation(p, k);
  gl.enable(gl.BLEND);
  gl.clearColor(0, 0, 0, 0);
  return {
    paint(o) {
      const { w, h, cx, cy, r, ratio, angle, tilt, zoom, t, m, pointer, light } = o;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.blendFuncSeparate(
        gl.SRC_ALPHA,
        light ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE,
        gl.ONE,
        gl.ONE_MINUS_SRC_ALPHA,
      );
      gl.uniform4f(uni.size, w, h, r, ratio * pointScale(r, zoom));
      const { spin, drift } = galaxyMotion(t);
      gl.uniform4f(uni.view, angle, tilt, zoom, spin);
      gl.uniform4f(uni.dynamics, t, m, o.warp, drift);
      gl.uniform3f(uni.mouse, pointer.x - w / 2, pointer.y - h / 2, pointer.on);
      const wave = o.wave;
      if (wave) {
        gl.uniform4f(uni.front, wave.x, wave.y, wave.phase, wave.fade);
        gl.uniform3f(uni.propagation, 1 / wave.reach, wave.scale, wave.pointScale);
      } else {
        gl.uniform4f(uni.front, 0, 0, 0, 0);
      }
      gl.uniform2f(uni.pan, cx - w / 2, cy - h / 2);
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
  const offset = {}; // Reuse one result across all particles.
  return {
    software: true,
    paint(o) {
      const { w, h, cx, cy, r, ratio, angle, tilt, zoom, t, m: shape, pointer, light, wave } = o;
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
      const pointSize = Math.sqrt(Math.max(0.7, r / 200)) * zoom ** 0.4;
      for (let i = 0; i < pts.length; i += 24) {
        let d = pts[i],
          a = pts[i + 1] + spin + drift * d,
          u = pts[i + 4] + t * 0.32,
          v = pts[i + 5],
          depth = d * si(a) * l + pts[i + 2] * k,
          z = depth * p - d * co(a) * q,
          x = d * co(a) * p + depth * q,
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
        const gx = x * 0.943 + y * 0.333, gy = y * 0.943 - x * 0.333;
        const mx = xx * 0.985 + yy * 0.17, my = yy * 0.985 - xx * 0.17;
        let m = shape, warp = o.warp, expansion = 1, crest = 0, curlX = 0, curlY = 0;
        if (wave) {
          const depth = 1 - 0.2 * (z * (1 - m) + zz * m);
          const px = (gx * (1 - m) + mx * m) / depth;
          const py = (gy * (1 - m) + my * m) / depth;
          waveAt(offset, wave, px, py, pts[i + 8], pts[i + 9], pts[i + 10]);
          crest = offset.crest;
          curlX = offset.x * r * zoom;
          curlY = offset.y * r * zoom;
          m += (0.5 - m) * offset.mix;
          warp += (1 - warp) * offset.mix;
          expansion += (wave.scale - 1) * offset.mix;
        }
        let s = (r * zoom * expansion) / (1 - 0.2 * (z * (1 - m) + zz * m));
        let X = cx + (gx * (1 - m) + mx * m) * s,
          Y = cy + (gy * (1 - m) + my * m) * s;
        if (warp > 0.0001) {
          let a = (X - cx) / s,
            b = (Y - cy) / s,
            r0 = Math.hypot(a, b),
            stream = 1.42 * t + pts[i + 10] * Math.PI * 2,
            phase = stream + 4 * pts[i + 8];
          let ripple = si(5.2 * r0 - 1.8 * t + 2 * z),
            spin =
              warp * (1.7 - 1.43 * r0 + 0.78 * ripple + 0.4 * (pts[i + 9] - 0.5) + 0.2 * co(stream));
          let mag = 1 + warp * (0.09 + 0.18 * ripple),
            spread = 0.055 + 0.28 * pts[i + 8] ** 2;
          let A = (a * co(spin) - b * si(spin)) * mag,
            B = (a * si(spin) + b * co(spin)) * mag;
          X = cx + s * (A + warp * (co(phase) * spread + 0.13 * si(B * 6 + t)));
          Y = cy + s * (B + warp * (si(phase) * spread + 0.16 * co(A * 5 - t)));
        }
        X += curlX;
        Y += curlY;
        if (pointer.on) {
          let dx = X - pointer.x,
            dy = Y - pointer.y,
            dd = (dx * dx + dy * dy) / Math.min(r * zoom, 420) ** 2,
            a = pointer.on * Math.exp(-dd * 11),
            rot = a * 0.25,
            g = 1 - a * 0.15;
          X = pointer.x + g * (dx * co(rot) - dy * si(rot));
          Y = pointer.y + g * (dy * co(rot) + dx * si(rot));
        }
        const size = (0.8 + pts[i + 9] ** 6 * 1.55) * pointSize * Math.sqrt(expansion);
        const opacity = (0.17 + 0.41 * pts[i + 8]) * (m > 0.5 ? pts[i + 7] : pts[i + 3]);
        c.globalAlpha = Math.min(1, opacity * (1 + 0.22 * crest));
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
    motionUntil = 0,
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
      const scale = Math.sqrt(perspective);
      const swell = depth * 31.4 - time * 1.24;
      const cross = depth * 19.6 - time * 0.94;
      const ripple = depth * 54.2 - time * 1.75;

      for (let col = -columns; col <= columns; col++) {
        const u = col * gap / wavelength;
        // Oblique swells travel at different speeds. Their phase varies across
        // the wavefront, breaking up the crests without separate ribbons.
        const a = swell + 4.3 * u + 0.85 * Math.sin(8.2 * u + depth * 3.1 + time * 0.24);
        const b = cross - 9.6 * u + 0.65 * Math.cos(5.8 * u - depth * 4.7);
        const sinB = Math.sin(b);
        const c = ripple + 14.8 * u + 1.2 * sinB;
        const elevation = Math.sin(a) + 0.56 * sinB + 0.22 * Math.sin(c);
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
        const side = (1.15 + 0.62 * crest) * scale;
        if (y >= h || y + side <= 0 || x + side <= 0) continue;
        const shade = 0.64 + 0.36 * (2 * x / w - 1) ** 2;
        const opacity = (0.125 + 0.32 * crest) * shade;
        ctx.globalAlpha = light ? 0.035 + opacity * 0.52 : opacity;
        ctx.fillRect(x, y, side, side);
      }
    }
  }

  const paused = () => reducedMotion || (currentTab === "overview" && orbitPaused);

  // Let the last wave settle, then retain the canvas until the next input.
  // A stationary pointer shouldn't keep thousands of dots repainting.
  function wake() {
    if (canvas.hidden || document.hidden) return;
    motionUntil = performance.now() + 3200;
    if (!frame) {
      last = 0;
      frame = requestAnimationFrame(draw);
    }
  }

  function draw(stamp) {
    frame = 0;
    if (document.hidden || canvas.hidden) return;
    const speed = paused() ? 0 : Math.min(1, Math.max(0, (motionUntil - stamp) / 1400));
    if (speed > 0) frame = requestAnimationFrame(draw);
    // Cap background work independently of the interactive foreground.
    if (last && stamp - last < 32) return;
    if (last) time += (Math.min(stamp - last, 80) * speed) / 1000;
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
    if (canvas.hidden || document.hidden || reducedMotion) {
      cancelAnimationFrame(frame);
      frame = 0;
      mouse.active = false;
      mouse.dx = mouse.dy = 0;
      displacement.fill(0);
      velocity.fill(0);
    }
    wake();
  }
  addEventListener("resize", resize);
  addEventListener(
    "pointermove",
    (e) => {
      if (canvas.hidden || document.hidden || paused()) return;
      if (mouse.active) {
        mouse.dx += e.clientX - mouse.x;
        mouse.dy += e.clientY - mouse.y;
      }
      mouse.active = true;
      mouse.x = e.clientX;
      mouse.y = e.clientY;
      wake();
    },
    { passive: true },
  );
  document.addEventListener("pointerleave", () => {
    mouse.active = false;
  });
  document.addEventListener("visibilitychange", refresh);
  motionQuery.addEventListener("change", () => {
    // Reading matches during a frame can preempt the change event in Chromium.
    reducedMotion = motionQuery.matches;
    orbitPaused = reducedMotion;
    refresh();
  });
  resize();
  return refresh;
}
const refreshWaves = mountWaveBackground();

const DEFAULT_ZOOM = 1.3;
const TAP_MS = 320;
const SPREAD_SECONDS = 1.6;
const REFORM_SECONDS = 0.62;
let world = 0,
  homeZoom = DEFAULT_ZOOM;
function sceneMarkup(points, total) {
  return `<div class="art scene">
 <canvas class="interact" tabindex="0" aria-label="交互粒子场景，单击切换星系和莫比乌斯环，长按扩散，松开切换，拖动恢复原形并旋转，滚轮缩放，回车切换图形，空格暂停，B 键铺满背景，0 键重置，F 键切换沉浸模式"></canvas>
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
    nextFrame = 0,
    activeUntil = 0,
    dirty = true,
    full = false,
    hot = -1,
    drag = null,
    pinch = null,
    vx = 0,
    vy = 0,
    spinBlend = 1,
    transition = null,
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
      pulse: 1,
      warp: 0,
      wave: null,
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
    previousFade = -1;
  let hovering = false;
  const field = aura.getContext("2d");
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
    const desired = Math.max(vw * 0.62, Math.min(vh * 0.82, vw * 0.79)) / 2;
    const sizeFor = m => (o.r + (desired * (1 - 0.11 * m) - o.r) * amount) * o.zoom;
    const size = sizeFor(o.m);
    const limit = Math.max(o.r, 305);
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
      r: Math.min(size, limit),
      zoom: Math.max(1, size / limit),
      ratio: resolution,
    };
    if (size < o.r) {
      view.r = o.r;
      view.zoom = o.zoom;
    }
    view.r *= o.pulse;
    if (o.wave) {
      // Press and projected center are both in viewport CSS pixels. Normalize
      // by the unwarped radius so zoom and device pixel ratio don't shift it.
      const radius = view.r * view.zoom;
      const x = (o.wave.x - cx) / radius, y = (o.wave.y - cy) / radius;
      const cloud = sizeFor(0.5);
      const cloudR = Math.max(o.r, Math.min(cloud, limit)) * 1.2;
      view.wave = {
        ...o.wave, x, y,
        reach: Math.hypot(x, y) + 1.5,
        scale: cloud * 1.2 / radius,
        pointScale: pointScale(cloudR, cloud * 1.2 / cloudR) / pointScale(view.r, view.zoom),
      };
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
    const { t, w, h, zoom, light, wave } = view;
    let { cx, cy, r, m, warp } = view;
    if (wave) {
      // Carry the glow with the particles as the front crosses the core.
      const core = waveAt({}, wave, 0, 0);
      cx += core.x * r * zoom;
      cy += core.y * r * zoom;
      m += (0.5 - m) * core.mix;
      warp += (1 - warp) * core.mix;
      r *= 1 + (wave.scale - 1) * core.mix;
    }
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
      // Project the glow onto the same tilted plane as the rotating disk.
      const pitch = 0.998 + view.tilt;
      field.rotate(-0.34 + Math.atan2(sin(view.angle) * cos(pitch), sin(pitch)));
      field.scale(1, Math.max(0.24, Math.abs(cos(pitch) * cos(view.angle))));
      field.globalAlpha = (1 - m) * (light ? 0.48 : 0.83) * (1 - 0.82 * warp);
      glow(0, 0, s * 1.24, "105,80,217", 0.34);
      glow(0, 0, s * 0.7, "97,149,246", 0.3);
      glow(0, 0, s * 0.45, light ? "202,94,166" : "253,135,87", 0.68);
      glow(0, 0, s * 0.22, light ? "174,120,232" : "255,183,90", 1);
      glow(0, 0, s * 0.075, "255,246,193", 1);
      field.restore();
      flare(cx, cy, Math.min(130, s * 0.32), (1 - m) * 0.84 * (1 - 0.85 * warp));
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
    activeUntil = performance.now() + 1600;
    queue();
  }
  function queue() {
    if (!frame && active && !document.hidden) frame = requestAnimationFrame(tick);
  }
  // Snapshot the current picture so dragging can reverse even a partial spread.
  // The committed shape (world) only changes on release.
  function startTransition(kind, seconds) {
    transition = { kind, seconds, phase: 0, m: o.m, pulse: o.pulse, warp: o.warp };
  }
  function cancelPreview() {
    if (!drag?.preview) return;
    drag.preview = false;
    startTransition("settle", 0.32);
  }
  function advanceTransition(dt) {
    const a = transition;
    a.phase = Math.min(1, a.phase + dt / a.seconds);
    const phase = a.phase;
    if (a.kind === "spread") {
      // Only the front advances globally. Each particle supplies its own
      // progress until the last one has joined the dispersed cloud.
      o.wave.phase = phase;
      if (phase < 1) return;
      o.m = 0.5;
      o.pulse = 1.2;
      o.warp = 1;
      o.wave = null;
    } else if (a.kind === "click") {
      const pull = smooth(phase / 0.2);
      const burst = smooth((phase - 0.2) / 0.26);
      const settle = smooth((phase - 0.46) / 0.54);
      o.pulse = a.pulse * (1 - pull) + 0.52 * (pull - burst) + 1.2 * (burst - settle) + settle;
      o.warp = a.warp * (1 - pull) + burst - settle;
      o.m = a.m + (world - a.m) * smooth((phase - 0.2) / 0.8);
    } else {
      const k = smooth(phase);
      o.pulse = a.pulse * (1 - k) + k;
      o.warp = a.warp * (1 - k);
      o.m = a.m * (1 - k) + world * k;
    }
    if (o.wave) o.wave.fade = 1 - smooth(phase);
    if (phase === 1) {
      o.wave = null;
      transition = null;
      // A release during expansion still passes through the peak of the burst.
      if (a.kind === "spread" && !drag?.preview) startTransition("settle", REFORM_SECONDS);
    }
  }
  function tick(stamp) {
    frame = 0;
    if (!active || document.hidden) return;
    // Only the CPU fallback needs a lower frame rate while idle.
    const busy = full || pinch || transition || drag?.preview || stamp < activeUntil;
    const interval = 1000 / (renderer.software && !busy ? 10 : 30);
    if (!dirty && stamp < nextFrame - 1) {
      queue();
      return;
    }
    // Keep the intended cadence across late refreshes, but don't replay
    // missed frames after a pause or a long stall.
    if (dirty || stamp - nextFrame >= interval) nextFrame = stamp;
    nextFrame += interval;
    const dt = Math.min(0.12, Math.max(0, (stamp - (last || stamp)) / 1000));
    last = stamp;
    const d = orbitPaused ? 0 : dt;
    spinBlend = clamp(spinBlend + d * (pinch ? -2 : 2.8), 0, 1);
    o.t += d * smooth(spinBlend);
    if (orbitPaused) {
      transition = null;
      o.wave = null;
      o.m = world;
      o.pulse = 1;
      o.warp = 0;
    } else if (transition) {
      advanceTransition(dt);
    }
    if (!drag?.moved && !pinch) {
      angle0 += vx * d;
      tilt0 += vy * d;
      vx *= Math.exp(-d * 8);
      vy *= Math.exp(-d * 8);
    }
    if (!orbitPaused) {
      dx += (aimX - dx) * Math.min(dt * 5, 1);
      dy += (aimY - dy) * Math.min(dt * 5, 1);
    }
    o.angle = angle0 + dx * 0.13;
    o.tilt = tilt0 + dy * 0.115;
    const z = scaleTarget - o.zoom;
    o.zoom += orbitPaused || Math.abs(z) < 0.001 ? z : z * (1 - Math.exp(-dt * 10));
    const attraction = hovering && !drag && !pinch && !transition ? 0.38 : 0;
    pointer.on = orbitPaused ? 0 : pointer.on + (attraction - pointer.on) * (1 - Math.exp(-dt * 10));
    if (pointer.on < 0.001) pointer.on = 0;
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
    // Only an intentionally enlarged galaxy needs to animate beyond the hero.
    const inView = visible || full || scaleTarget > DEFAULT_ZOOM;
    const spinning = !orbitPaused && inView && (!pinch || spinBlend > 0);
    if (spinning || Math.abs(scaleTarget - o.zoom) > 0.0001 || transition) queue();
  }
  function abortGesture() {
    cancelPreview();
    clearTimeout(touchTimer);
    lastTouch = null;
    drag = pinch = null;
    hovering = false;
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
    if (touches.has(e.pointerId)) abortGesture();
  });
  listen(
    window,
    "pointermove",
    (e) => {
      if (drag?.id === e.pointerId && !(e.buttons & 1)) abortGesture();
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
    if (orbitPaused) pointer.on = 0;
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
  function switchWorld(fromPreview = false) {
    world = 1 - world;
    if (!fromPreview) startTransition("click", 1.25);
    // Finish the remaining portion without rewinding or waiting out the hold.
    else if (transition?.kind === "spread") transition.seconds = 0.75;
    else startTransition("settle", REFORM_SECONDS);
    // Keep the first frame continuous even if the renderer was idle.
    last = Math.max(last, performance.now() - 1000 / 30);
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
  listen(window, "pointermove", (e) => {
    activeUntil = performance.now() + 1600;
    if (drag || pinch || e.pointerType === "touch") return;
    hovering = e.target === canvas || (!full && o.zoom > 1.05);
    pointer.x = e.clientX;
    pointer.y = e.clientY;
  });
  const onField = (e) =>
    !full &&
    o.zoom > 1.05 &&
    !e.target.closest("button,input,select,canvas,a,dialog,header,table,.lead,.under,.endnote");
  // Capture on the canvas even when a zoomed galaxy extends past its edges.
  // This keeps one gesture owner when the pointer crosses the canvas boundary.
  listen(window, "pointerdown", (e) => {
    if (e.pointerType === "mouse" && onField(e)) beginGesture(e, -1);
  });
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
  function beginGesture(e, i) {
    if (e.button !== 0 || e.ctrlKey || touches.size >= 2) return;
    clearTimeout(touchTimer);
    canvas.setPointerCapture(e.pointerId);
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    hovering = false;
    if (touches.size === 2) {
      cancelPreview();
      vx = vy = 0;
      lastTouch = drag = null;
      pinch = { dist: distance(), scale: scaleTarget };
      return;
    }
    // Fold hover parallax into the camera so the view stays put on release.
    angle0 += dx * 0.13;
    tilt0 += dy * 0.115;
    dx = dy = aimX = aimY = 0;
    drag = {
      id: e.pointerId, i, x: e.clientX, y: e.clientY, stamp: e.timeStamp,
      moved: false, preview: i < 0 && !orbitPaused,
    };
    if (drag.preview) {
      o.wave = { x: e.clientX, y: e.clientY, phase: 0, fade: 1 };
      startTransition("spread", SPREAD_SECONDS);
    }
    canvas.style.cursor = "grabbing";
    refresh();
  }
  function rotate(e) {
    const x = e.clientX - drag.x, y = e.clientY - drag.y;
    // Until the threshold is crossed, x/y are measured from the initial press.
    // Once crossed, returning to the origin must never turn a drag into a click.
    if (!drag.moved && Math.hypot(x, y) < 6) return;
    if (!x && !y) return;
    if (!drag.moved) {
      cancelPreview();
      drag.moved = true;
      lastTouch = null;
      highlight(-1);
      canvas.style.cursor = "grabbing";
    }
    const dt = Math.max(0.012, (e.timeStamp - drag.stamp) / 1000);
    angle0 += (x / o.r) * 1.26;
    tilt0 -= (y / o.r) * 1.18;
    vx = clamp(x / (o.r * dt), -1.4, 1.4);
    vy = clamp(-y / (o.r * dt), -1.4, 1.4);
    drag.x = e.clientX;
    drag.y = e.clientY;
    drag.stamp = e.timeStamp;
    refresh();
  }
  canvas.onpointerdown = (e) => beginGesture(e, at(e).i);
  canvas.onpointermove = (e) => {
    if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch) {
      setZoom((pinch.scale * distance()) / pinch.dist);
    } else if (drag) {
      if (drag.id === e.pointerId) rotate(e);
    } else if (e.pointerType !== "touch") {
      const p = at(e);
      highlight(p.i);
      aimX = clamp((p.x - o.cx) / o.r, -1, 1);
      aimY = clamp((p.y - o.cy) / o.r, -1, 1);
    }
  };
  canvas.onpointerup = (e) => {
    if (!touches.delete(e.pointerId)) return;
    pinch = null;
    canvas.style.cursor = "grab";
    refresh();
    if (drag?.id !== e.pointerId) return;
    rotate(e); // A fast release may arrive without a final pointermove.
    if (e.button !== 0 || e.ctrlKey) cancelPreview();
    const old = drag;
    drag = null;
    if ((old.moved && e.timeStamp - old.stamp > 90) || orbitPaused) vx = vy = 0;
    if (old.moved || e.button !== 0 || e.ctrlKey) return;
    const p = at(e);
    if (old.i >= 0) {
      if (old.i === p.i) showEndpoint(p.i);
      return;
    }
    if (e.pointerType !== "touch" || e.timeStamp - old.stamp >= TAP_MS) {
      lastTouch = null;
      switchWorld(old.preview);
      return;
    }
    // Give a second tap a chance to zoom without also switching shapes.
    if (lastTouch && e.timeStamp - lastTouch.stamp < 320 &&
        Math.hypot(p.x - lastTouch.x, p.y - lastTouch.y) < 30) {
      if (old.preview) startTransition("settle", 0.32);
      setZoom(scaleTarget <= DEFAULT_ZOOM + 0.05 ? 2 : DEFAULT_ZOOM);
      lastTouch = null;
    } else {
      lastTouch = { ...p, stamp: e.timeStamp };
      touchTimer = setTimeout(() => {
        lastTouch = null;
        if (!drag && !pinch) switchWorld(old.preview);
      }, 320);
    }
  };
  canvas.onpointerleave = () => {
    if (!drag) {
      aimX = aimY = 0;
      hovering = false;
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
      if (!drag && !pinch) switchWorld();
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
