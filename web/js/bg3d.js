// LANDING BACKGROUND STORY - one fixed WebGL particle field behind every section that MORPHS as you scroll:
// Mumbai's skyline -> the two bins -> the drum -> a steaming compost mound -> the passport hash-chain -> a pipeline helix
// -> a sprout -> the globe. Between shapes the grains burst apart and re-form, the camera turns with scroll, the cursor
// pushes grains away. One draw call (~14k points), additive points, transform-free DOM, pauses off-screen/hidden tab.
import { RM } from './core.js';

const VS = `
attribute vec3 s0; attribute vec3 s1; attribute vec3 s2; attribute vec3 s3; attribute vec3 s4; attribute vec3 s5; attribute vec3 s6; attribute vec3 s7; attribute vec4 sd;
uniform vec4 wA; uniform vec4 wB; uniform mat4 M; uniform float T; uniform float px; uniform vec2 mouse; uniform float asp; uniform vec3 cA[4]; uniform vec3 cB[4];
varying vec3 vc; varying float va;
void main(){
  vec3 p = s0*wA.x + s1*wA.y + s2*wA.z + s3*wA.w + s4*wB.x + s5*wB.y + s6*wB.z + s7*wB.w;
  float mx = max(max(max(wA.x,wA.y),max(wA.z,wA.w)),max(max(wB.x,wB.y),max(wB.z,wB.w)));
  float burst = (1.0 - mx) * 2.0;                                   // 0 on a shape, peaks mid-morph: grains fly apart and re-form
  vec3 dir = normalize(sd.xyz - 0.5 + 0.0001);
  p += dir * burst * (0.9 + sd.w * 1.4);
  p += 0.035 * vec3(sin(T * (0.6 + sd.x) + sd.y * 40.0), cos(T * (0.5 + sd.y) + sd.z * 40.0), sin(T * (0.7 + sd.z) + sd.x * 40.0));
  vec4 cp = M * vec4(p, 1.0);
  vec2 ndc = cp.xy / cp.w; vec2 d = (ndc - mouse) * vec2(asp, 1.0); float r = length(d);
  if (r < 0.28) { ndc += normalize(d + 0.0001) / vec2(asp, 1.0) * (0.28 - r) * 0.55; cp.xy = ndc * cp.w; }
  gl_Position = cp;
  vec3 col = cA[0]*wA.x + cA[1]*wA.y + cA[2]*wA.z + cA[3]*wA.w + cB[0]*wB.x + cB[1]*wB.y + cB[2]*wB.z + cB[3]*wB.w;
  col = mix(col, vec3(0.83, 1.0, 0.35), step(0.94, sd.w) * 0.8);  // a few bright sprout-green sparks
  col = mix(col, vec3(1.0, 0.62, 0.26), step(sd.w, 0.06) * 0.7);  // and a few amber embers
  vc = col * 1.15; va = 0.5 + 0.5 * sd.z;
  gl_PointSize = px * (2.0 + sd.w * 3.6) * (9.5 / cp.w) * (1.0 + burst * 0.5);
}`;
const FS = `precision mediump float; varying vec3 vc; varying float va; uniform float alpha;
void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d); if (r > 0.5) discard; float core = smoothstep(0.5, 0.0, r); gl_FragColor = vec4(vc, alpha * va * core * core * 1.4); }`;

// ---------- shape generators (all ~fit in a radius-2 ball) ----------
function rng(seed) { let s = seed; return () => (s = (s * 16807) % 2147483647) / 2147483647; }
const SH = {
  skyline(n, R) { const out = [], towers = []; for (let i = 0; i < 34; i++) towers.push({ x: -2.6 + i * .16 + R() * .05, z: (R() - .5) * 1.4, w: .06 + R() * .07, h: .3 + Math.pow(R(), 1.6) * 2.4 });
    for (let i = 0; i < n; i++) { if (i % 9 === 0) { out.push([(R() - .5) * 5.4, -1.05, (R() - .5) * 2]); continue; } const t = towers[i % towers.length], f = R() * 4 | 0, u = R() - .5, y = -1.05 + R() * t.h;
      out.push(f < 2 ? [t.x + u * t.w * 2, y, t.z + (f ? t.w : -t.w)] : [t.x + (f === 2 ? t.w : -t.w), y, t.z + u * t.w * 2]); } return out; },
  bins(n, R) { const out = []; for (let i = 0; i < n; i++) { const side = i % 2 ? 1 : -1, a = R() * 6.283, y = -1.1 + R() * 2.0, r = .62 + (y > .85 ? 0 : 0) ; const lid = R() < .12;
      out.push(lid ? [side * 1.15 + Math.cos(a) * r * Math.sqrt(R()), .95, Math.sin(a) * r * Math.sqrt(R())] : [side * 1.15 + Math.cos(a) * r * (1 - (y + 1.1) * .05), y, Math.sin(a) * r]); } return out; },
  drum(n, R) { const out = []; for (let i = 0; i < n; i++) { const x = (R() - .5) * 2.8; if (i % 3) { const a = R() * 6.283; out.push([x, Math.sin(a), Math.cos(a)]); } else { const a = -1.57 + (R() - .5) * 1.9, r = Math.sqrt(R()) * .92; out.push([x, Math.sin(a) * r, Math.cos(a) * r]); } } return out; },
  mound(n, R) { const out = []; for (let i = 0; i < n; i++) { if (i % 5 === 0) { const a = R() * 6.283, rr = R() * .8, h = R(); out.push([Math.cos(a) * rr * (1 - h * .6), -.2 + h * 2.1, Math.sin(a) * rr * (1 - h * .6)]); continue; }
      const a = R() * 6.283, v = Math.acos(R()), r = 1.7 * Math.sqrt(R() * .15 + .85); out.push([Math.cos(a) * Math.sin(v) * r, -1.1 + Math.cos(v) * r * .62, Math.sin(a) * Math.sin(v) * r]); } return out; },
  chain(n, R) { const out = []; for (let i = 0; i < n; i++) { const k = i % 7, a = R() * 6.283, b = R() * 6.283, cx = -2.4 + k * .8, tilt = k % 2 ? 1.571 : 0, rr = .36 + .07 * Math.cos(b);
      let x = rr * Math.cos(a) * 1.25, y = rr * Math.sin(a), z = .07 * Math.sin(b); const y2 = y * Math.cos(tilt) - z * Math.sin(tilt), z2 = y * Math.sin(tilt) + z * Math.cos(tilt); out.push([cx + x, y2 + Math.sin(k) * .15, z2]); } return out; },
  helix(n, R) { const out = []; for (let i = 0; i < n; i++) { const u = R(), a = u * 6.283 * 3.2, strand = i % 3; if (strand === 2) { const s = R(); out.push([-2.4 + u * 4.8, Math.sin(a) * (s * 2 - 1) * .7, Math.cos(a) * (s * 2 - 1) * .7]); }
      else { const ph = strand ? Math.PI : 0; out.push([-2.4 + u * 4.8 + (R() - .5) * .04, Math.sin(a + ph) * .7, Math.cos(a + ph) * .7]); } } return out; },
  sprout(n, R) { const out = []; for (let i = 0; i < n; i++) { const k = i % 10;
      if (k < 2) { const y = -1.4 + R() * 1.9; out.push([Math.sin(y * 1.3) * .08 + (R() - .5) * .05, y, (R() - .5) * .05]); }
      else if (k < 4) { const a = R() * 6.283, r = Math.sqrt(R()) * 1.6; out.push([Math.cos(a) * r, -1.42 + (R() - .5) * .06, Math.sin(a) * r * .5]); }
      else { const side = k % 2 ? 1 : -1, t = R(), w = Math.sin(t * Math.PI) * .42 * (R() * 2 - 1), len = 1.35; const x = side * t * len, y = .45 + t * .55 * (1 - t * .3) + w * .2;
        out.push([x * Math.cos(.35) - 0 + side * 0.04, y + w * .5 * side * .2 + Math.abs(w) * .1, w]); } } return out; },
  globe(n, R) { const out = []; for (let i = 0; i < n; i++) { const u = R() * 2 - 1, a = R() * 6.283, s = Math.sqrt(1 - u * u), r = i % 6 === 0 ? 1.95 : 1.6; out.push([s * Math.cos(a) * r, u * r, s * Math.sin(a) * r]); } return out; },
};
const ORDER = ['skyline', 'bins', 'drum', 'mound', 'chain', 'helix', 'sprout', 'globe'];
const COLS = [[.55, .8, .62], [.49, 1, .42], [1, .62, .26], [1, .45, .2], [.83, 1, .35], [.31, .76, .97], [.49, 1, .42], [.45, .85, .95]];

function mat4() { return new Float32Array(16); }
function persp(f, a, n, fa) { const m = mat4(), t = 1 / Math.tan(f / 2); m[0] = t / a; m[5] = t; m[10] = (fa + n) / (n - fa); m[11] = -1; m[14] = 2 * fa * n / (n - fa); return m; }
function mul(a, b) { const o = mat4(); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + j] * b[i * 4 + k]; o[i * 4 + j] = s; } return o; }
function rotY(a) { const m = mat4(), c = Math.cos(a), s = Math.sin(a); m[0] = c; m[2] = -s; m[5] = 1; m[8] = s; m[10] = c; m[15] = 1; return m; }
function rotX(a) { const m = mat4(), c = Math.cos(a), s = Math.sin(a); m[0] = 1; m[5] = c; m[6] = s; m[9] = -s; m[10] = c; m[15] = 1; return m; }
function trans(x, y, z) { const m = mat4(); m[0] = m[5] = m[10] = m[15] = 1; m[12] = x; m[13] = y; m[14] = z; return m; }

/** anchors: [{el, shape}] in page order; hide: elements over which the field fades out (hero, journey, map story) */
export function initBg3d({ anchors, hide = [] }) {
  const cv = document.createElement('canvas'); cv.className = 'bg3d'; cv.setAttribute('aria-hidden', 'true'); document.body.prepend(cv);
  const gl = cv.getContext('webgl', { antialias: false, alpha: true, premultipliedAlpha: false, powerPreference: 'low-power' });
  if (!gl) { cv.remove(); return null; }
  const mobile = matchMedia('(max-width:900px)').matches, N = mobile ? 4000 : (navigator.hardwareConcurrency || 4) <= 4 ? 6000 : 9000;
  const prog = (() => { const p = gl.createProgram(); for (const [t, s] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]]) { const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh); if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh)); gl.attachShader(p, sh); } gl.linkProgram(p); return p; })();
  gl.useProgram(prog);
  ORDER.forEach((name, i) => { const R = rng(1000 + i * 77), pts = SH[name](N, R), arr = new Float32Array(N * 3); pts.forEach((p, k) => arr.set(p, k * 3));
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW); const loc = gl.getAttribLocation(prog, 's' + i); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0); });
  { const R = rng(4242), arr = new Float32Array(N * 4); for (let i = 0; i < arr.length; i++) arr[i] = R(); const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW); const loc = gl.getAttribLocation(prog, 'sd'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 0, 0); }
  const U = n => gl.getUniformLocation(prog, n);
  const uA = U('wA'), uB = U('wB'), uM = U('M'), uT = U('T'), uPx = U('px'), uMo = U('mouse'), uAsp = U('asp'), uAl = U('alpha');
  gl.uniform3fv(U('cA'), new Float32Array(COLS.slice(0, 4).flat())); gl.uniform3fv(U('cB'), new Float32Array(COLS.slice(4).flat()));
  gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE); gl.clearColor(0, 0, 0, 0);
  const dpr = Math.min(devicePixelRatio || 1, 1) * .8;   // soft glowing points don't need full resolution
  const size = () => { cv.width = innerWidth * dpr; cv.height = innerHeight * dpr; gl.viewport(0, 0, cv.width, cv.height); };
  size(); addEventListener('resize', size);
  const mouse = [9, 9], tm = [9, 9];
  addEventListener('pointermove', e => { tm[0] = e.clientX / innerWidth * 2 - 1; tm[1] = 1 - e.clientY / innerHeight * 2; }, { passive: true });
  const sm = u => u * u * (3 - 2 * u);
  let vis = 0, yaw = 0, sp = 0, raf = 0, t0 = performance.now();
  function weights() {
    const mid = innerHeight * .5, cs = anchors.map(a => { const r = a.el.getBoundingClientRect(); return r.top + r.height * .5; });
    let i = 0; while (i < cs.length - 1 && cs[i + 1] < mid) i++;
    let u = 0; if (i < cs.length - 1 && cs[i] < mid) u = (mid - cs[i]) / Math.max(1, cs[i + 1] - cs[i]);
    // hold on each shape for the middle of its section, morph in the gap between sections
    u = sm(Math.max(0, Math.min(1, (u - .3) / .4)));
    const w = new Float32Array(8); w[ORDER.indexOf(anchors[i].shape)] += 1 - u; if (i < cs.length - 1) w[ORDER.indexOf(anchors[i + 1].shape)] += u; return w;
  }
  function hiddenAmt() { let h = 0; for (const n of hide) { const r = n.getBoundingClientRect(); const ov = Math.max(0, Math.min(innerHeight, r.bottom) - Math.max(0, r.top)) / innerHeight; h = Math.max(h, ov); } return h; }
  let lastF = 0, op = -1, idle = false;
  const setOp = o => { if (o !== op) { op = o; cv.style.opacity = o; } };
  function frame(now) {
    raf = 0;
    if (now - lastF < 32) { schedule(); return; }       // 30 fps is plenty for a slow background drift
    lastF = now;
    const target = 1 - Math.min(1, hiddenAmt() * 1.4);
    vis += (target - vis) * .14;
    if (vis < .01 && target < .01) { if (!idle) { gl.clear(gl.COLOR_BUFFER_BIT); setOp(0); idle = true; } return; }   // hidden: stop until the next scroll
    idle = false; setOp(1);
    const T = RM ? 0 : (now - t0) / 1000, w = weights();
    const scroll = scrollY / Math.max(1, document.documentElement.scrollHeight - innerHeight);
    yaw += ((RM ? 0 : T * .06) + scroll * 5.2 - yaw) * .06; sp += (scroll - sp) * .1;
    mouse[0] += (tm[0] - mouse[0]) * .12; mouse[1] += (tm[1] - mouse[1]) * .12;
    const asp = cv.width / cv.height, X = mobile ? 0 : 2.5, Y = mobile ? .4 : -.1;
    const M = mul(persp(.85, asp, .1, 60), mul(trans(X, Y, mobile ? -9.2 : -8.4), mul(rotX(.16 + Math.sin(sp * 6.283) * .12), rotY(yaw))));
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform4f(uA, w[0], w[1], w[2], w[3]); gl.uniform4f(uB, w[4], w[5], w[6], w[7]); gl.uniformMatrix4fv(uM, false, M);
    gl.uniform1f(uT, T); gl.uniform1f(uPx, dpr * (mobile ? .9 : 1)); gl.uniform2f(uMo, mouse[0], mouse[1]); gl.uniform1f(uAsp, asp); gl.uniform1f(uAl, vis * (mobile ? .5 : .78));
    gl.drawArrays(gl.POINTS, 0, N);
    schedule();
  }
  let running = true;
  const schedule = () => { if (running && !document.hidden && !raf) raf = requestAnimationFrame(frame); };
  document.addEventListener('visibilitychange', schedule);
  addEventListener('scroll', schedule, { passive: true });
  schedule();
  return { stop() { running = false; cv.remove(); } };
}
