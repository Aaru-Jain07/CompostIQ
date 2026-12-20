// CompostIQ Core - the signature element. A cut-away compost drum in raw WebGL (no library): soil particles tumble as the auger turns,
// the core glows with the LIVE drum temperature, water droplets show moisture, steam rises when the pile is hot.
// Cursor turns the drum, hovering spins the auger ("stir"), a click drops peels in. 2D canvas fallback without WebGL; reduced motion = still frame.
const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;

function mat4() { return new Float32Array(16); }
function persp(fov, asp, n, f) { const m = mat4(), t = 1 / Math.tan(fov / 2); m[0] = t / asp; m[5] = t; m[10] = (f + n) / (n - f); m[11] = -1; m[14] = 2 * f * n / (n - f); return m; }
function mul(a, b) { const o = mat4(); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + j] * b[i * 4 + k]; o[i * 4 + j] = s; } return o; }
function rotY(a) { const m = mat4(), c = Math.cos(a), s = Math.sin(a); m[0] = c; m[2] = -s; m[5] = 1; m[8] = s; m[10] = c; m[15] = 1; return m; }
function rotX(a) { const m = mat4(), c = Math.cos(a), s = Math.sin(a); m[0] = 1; m[5] = c; m[6] = s; m[9] = -s; m[10] = c; m[15] = 1; return m; }
function trans(x, y, z) { const m = mat4(); m[0] = m[5] = m[10] = m[15] = 1; m[12] = x; m[13] = y; m[14] = z; return m; }
function xf(m, p) { const x = p[0], y = p[1], z = p[2]; const w = m[3] * x + m[7] * y + m[11] * z + m[15]; return [(m[0] * x + m[4] * y + m[8] * z + m[12]) / w, (m[1] * x + m[5] * y + m[9] * z + m[13]) / w, w]; }
const hex = h => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];

export function tempColor(t) {     // moisture-blue -> sprout -> amber -> heat red
  const stops = [[20, '#4FC3F7'], [35, '#7CFF6B'], [48, '#D4FF5A'], [58, '#FFB547'], [68, '#FF7A3D'], [78, '#FF3B3B']];
  t = t ?? 30;
  for (let i = 1; i < stops.length; i++) if (t <= stops[i][0]) {
    const [t0, c0] = stops[i - 1], [t1, c1] = stops[i], k = Math.max(0, (t - t0) / (t1 - t0)), a = hex(c0), b = hex(c1);
    return a.map((v, j) => v + (b[j] - v) * k);
  }
  return hex('#FF3B3B');
}

const VS = `attribute vec4 a; attribute vec4 c; uniform mat4 M; uniform float T; uniform float ang; uniform float px; uniform float heat; uniform float vs; varying vec4 vc;
void main(){
  vec3 p = a.xyz; float kind = c.a; vec4 col = vec4(c.rgb, 1.0); float size = 3.0;
  if (kind > 0.5 && kind < 1.5) {          // compost particle: cylindrical (r, theta, x) tumbling at the drum bottom
    float r = p.x, th = p.y, x = p.z, sp = 0.55 + fract(th * 7.13) * 0.6;
    float ph = th + ang * sp;
    float lift = 0.5 + 0.5 * sin(ph);
    float phi = -1.5708 + sin(ph) * 0.95 + (lift > 0.92 ? (lift - 0.92) * 9.0 : 0.0);
    p = vec3(x, sin(phi) * r, cos(phi) * r);
    size = 2.6 + fract(th * 3.7) * 2.6;
    col.rgb += heat * 0.22 * vec3(1.0, 0.45, 0.1) * (1.0 - r);
  } else if (kind > 1.5 && kind < 2.5) {   // auger helix
    float u = p.x; float rr = p.y; float a2 = u * 18.85 + ang * 2.0;
    p = vec3(-1.18 + u * 2.36, sin(a2) * rr, cos(a2) * rr); size = rr > 0.2 ? 2.6 : 2.0;
  } else if (kind > 2.5 && kind < 3.5) {   // steam / droplets: rise or fall over time
    float life = fract(T * (0.06 + p.y * 0.05) + p.z);
    if (p.x > 0.0) { p = vec3(p.z * 2.4 - 1.2, 0.55 + life * 1.3, sin(p.y * 40.0 + T) * 0.25); col.a = (1.0 - life) * heat; size = 9.0 + life * 16.0; }
    else { p = vec3(p.z * 2.2 - 1.1, 0.95 - life * 1.4, cos(p.y * 30.0) * 0.3); col.a = (1.0 - life) * 0.9; size = 3.0 + (1.0 - life) * 3.0; }
  } else if (kind > 3.5) {                 // falling peel
    size = 5.5;
  }
  vc = col; gl_Position = M * vec4(p, 1.0); gl_PointSize = size * px * vs * (7.5 / gl_Position.w);
}`;
const FS = `precision mediump float; varying vec4 vc; void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d); if (r > 0.5) discard;
  float a = smoothstep(0.5, 0.18, r); gl_FragColor = vec4(vc.rgb * (0.75 + 0.5 * (0.5 - r)), vc.a * a); }`;
const LVS = `attribute vec3 a; attribute vec4 c; uniform mat4 M; varying vec4 vc; void main(){ vc = c; gl_Position = M * vec4(a, 1.0); }`;
const LFS = `precision mediump float; varying vec4 vc; void main(){ gl_FragColor = vc; }`;

function prog(gl, vs, fs) {
  const p = gl.createProgram();
  for (const [t, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); gl.attachShader(p, s); }
  gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}

export function createCore(canvas, { labels = {}, onPeel, controlled = false } = {}) {
  let gl = null;
  try { gl = canvas.getContext('webgl', { antialias: false, alpha: true, premultipliedAlpha: false, powerPreference: 'low-power' }); } catch (e) { gl = null; }
  const state = { temp: 56, moist: 54, weight: 40, hover: 0, yaw: -0.5, pitch: 0.18, ty: -0.5, tp: 0.18, dist: 6.6, td: 6.6, ang: 0, speed: 0.25, peels: [], running: true, visible: true, fill: 1 };
  const R = 1.0, L = 2.6;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const soils = ['#3A2616', '#5B3A22', '#8A5A35', '#6E4A2C', '#2A1B10', '#9C6B42'].map(hex);
  const pts = [];
  const N = matchMedia('(max-width:700px)').matches ? 1100 : 2300;
  for (let i = 0; i < N; i++) {
    const r = Math.sqrt(Math.random()) * 0.92, fresh = Math.random() < 0.07, c = fresh ? hex(Math.random() < .5 ? '#7CFF6B' : '#FF9F43') : soils[i % soils.length];
    pts.push([r, rnd(0, Math.PI * 2), rnd(-L / 2 + .08, L / 2 - .08), 1, c[0], c[1], c[2], 1]);
  }
  const AUG = 1300;
  for (let i = 0; i < AUG; i++) { const u = i / AUG; pts.push([u, 0.5, 0, 1, 0.83, 1, 0.35, 2]); if (i % 3 === 0) pts.push([u, 0.07, 0, 1, 0.62, 0.7, 0.55, 2]); }
  const AUGN = pts.length - N;
  const steamN = 70, dropN = 50;
  for (let i = 0; i < steamN; i++) pts.push([1, Math.random(), Math.random(), 1, 1, 1, 1, 3]);
  for (let i = 0; i < dropN; i++) pts.push([-1, Math.random(), Math.random(), 1, 0.31, 0.76, 0.97, 3]);
  const base = new Float32Array(pts.length * 8);
  pts.forEach((p, i) => base.set(p, i * 8));
  // shell + frame lines
  const L2 = [], lc = [];
  const line = (a, b, col) => { L2.push(...a, ...b); lc.push(...col, ...col); };
  const shell = [0.49, 1, 0.42, 0.34], rim = [0.49, 1, 0.42, 0.7], legC = [0.54, 0.35, 0.21, 0.9];
  for (let k = 0; k <= 10; k++) {
    const x = -L / 2 + k * L / 10, seg = 56;
    for (let s = 0; s < seg; s++) { const a0 = s / seg * Math.PI * 2, a1 = (s + 1) / seg * Math.PI * 2; if (k > 0 && k < 10 && Math.cos(a0) > 0.35) continue; line([x, Math.sin(a0) * R, Math.cos(a0) * R], [x, Math.sin(a1) * R, Math.cos(a1) * R], k === 0 || k === 10 ? rim : shell); }
  }
  for (let s = 0; s < 28; s++) { const a = s / 28 * Math.PI * 2; if (Math.cos(a) > 0.35) continue; line([-L / 2, Math.sin(a) * R, Math.cos(a) * R], [L / 2, Math.sin(a) * R, Math.cos(a) * R], shell); }
  const cutA = Math.acos(0.35), edge = [0.83, 1, 0.35, 0.85];          // the cut-away window edges, so the open front reads clearly
  for (const a of [cutA, -cutA]) line([-L / 2, Math.sin(a) * R, Math.cos(a) * R], [L / 2, Math.sin(a) * R, Math.cos(a) * R], edge);
  line([-L / 2 - .22, 0, 0], [L / 2 + .22, 0, 0], [0.83, 1, 0.35, 0.8]);
  // cradle: two A-frames from the drum's underside to a base plate standing on four load cells
  const BY = -1.55, BX = 1.45, BZ = .55;
  for (const x of [-1.0, 1.0]) { line([x, -R * .82, -.55], [x - .1, BY, -BZ], legC); line([x, -R * .82, .55], [x - .1, BY, BZ], legC); line([x, -R * .82, -.55], [x, -R * .82, .55], legC); }
  for (const [a, b] of [[[-BX, BY, -BZ], [BX, BY, -BZ]], [[-BX, BY, BZ], [BX, BY, BZ]], [[-BX, BY, -BZ], [-BX, BY, BZ]], [[BX, BY, -BZ], [BX, BY, BZ]]]) line(a, b, legC);
  for (const x of [-BX + .15, BX - .15]) for (const z of [-BZ + .12, BZ - .12]) { const c = [1, .71, .28, .95], h = .07; line([x - h, BY - .08, z], [x + h, BY - .08, z], c); line([x, BY, z], [x, BY - .08, z], c); }
  line([-BX, BY - .1, BZ], [BX, BY - .1, BZ], [1, .71, .28, .55]);
  line([0.35, 1.45, 0.05], [0.35, -0.35, 0.05], [1, .71, .28, 1]);            // DS18B20 probe through the top hatch
  line([-0.45, 1.25, 0.1], [-0.45, -0.25, 0.1], [0.31, .76, .97, 1]);        // capacitive moisture probe
  const anchors = { temp: [0.35, 0.15, 0.05], moist: [-0.45, 1.05, 0.1], weight: [0.9, -1.63, 0.55], auger: [-1.18, 0, 0] };

  let draw = null, M = null;
  if (gl) {
    try {
      const P = prog(gl, VS, FS), PL = prog(gl, LVS, LFS);
      const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, base, gl.DYNAMIC_DRAW);
      const lb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, lb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(L2), gl.STATIC_DRAW);
      const lcb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, lcb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(lc), gl.STATIC_DRAW);
      const pb = gl.createBuffer();
      const LOC = { a: gl.getAttribLocation(P, 'a'), c: gl.getAttribLocation(P, 'c') }, loc = n => LOC[n], u = n => gl.getUniformLocation(P, n);
      const uM = u('M'), uT = u('T'), uA = u('ang'), uPx = u('px'), uH = u('heat'), uVs = u('vs');
      const lA = gl.getAttribLocation(PL, 'a'), lC = gl.getAttribLocation(PL, 'c'), lM = gl.getUniformLocation(PL, 'M');
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.clearColor(0, 0, 0, 0);
      draw = (t) => {
        gl.viewport(0, 0, canvas.width, canvas.height); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(PL); gl.uniformMatrix4fv(lM, false, M);
        gl.bindBuffer(gl.ARRAY_BUFFER, lb); gl.enableVertexAttribArray(lA); gl.vertexAttribPointer(lA, 3, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, lcb); gl.enableVertexAttribArray(lC); gl.vertexAttribPointer(lC, 4, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.LINES, 0, L2.length / 3);
        gl.disableVertexAttribArray(lC);
        gl.useProgram(P); gl.uniformMatrix4fv(uM, false, M); gl.uniform1f(uT, t); gl.uniform1f(uA, state.ang);
        gl.uniform1f(uPx, 1); gl.uniform1f(uVs, canvas.height / 760); gl.uniform1f(uH, Math.max(0, Math.min(1, (state.temp - 38) / 26)));
        const tc = tempColor(state.temp);
        gl.bindBuffer(gl.ARRAY_BUFFER, vb);
        gl.enableVertexAttribArray(loc('a')); gl.vertexAttribPointer(loc('a'), 4, gl.FLOAT, false, 32, 0);
        gl.enableVertexAttribArray(loc('c')); gl.vertexAttribPointer(loc('c'), 4, gl.FLOAT, false, 32, 16);
        gl.drawArrays(gl.POINTS, 0, Math.round(N * state.fill) + 0); gl.drawArrays(gl.POINTS, N, AUGN);
        // steam tinted by heat, droplets by moisture (only when moisture matters)
        gl.disableVertexAttribArray(loc('c')); gl.vertexAttrib4f(loc('c'), tc[0], tc[1], tc[2], 3);
        if (state.temp > 44) gl.drawArrays(gl.POINTS, N + AUGN, steamN);
        gl.enableVertexAttribArray(loc('c'));
        if (state.moist > 58 || state.spraying) gl.drawArrays(gl.POINTS, N + AUGN + steamN, dropN);
        if (state.peels.length) {
          const arr = new Float32Array(state.peels.length * 8);
          state.peels.forEach((p, i) => arr.set([p.x, p.y, p.z, 1, p.c[0], p.c[1], p.c[2], 4], i * 8));
          gl.bindBuffer(gl.ARRAY_BUFFER, pb); gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STREAM_DRAW);
          gl.vertexAttribPointer(loc('a'), 4, gl.FLOAT, false, 32, 0); gl.vertexAttribPointer(loc('c'), 4, gl.FLOAT, false, 32, 16);
          gl.drawArrays(gl.POINTS, 0, state.peels.length);
        }
      };
    } catch (e) { console.warn('[core3d] WebGL failed, using 2D', e); draw = null; }
  }
  const g2 = draw ? null : canvas.getContext('2d');
  const draw2d = () => {      // fallback: a flat cut-away drum that still reacts to the data
    const w = canvas.width, h = canvas.height, cx = w / 2, cy = h * .46, r = Math.min(w, h) * .3;
    g2.clearRect(0, 0, w, h);
    const tc = tempColor(state.temp).map(v => Math.round(v * 255));
    const grd = g2.createRadialGradient(cx, cy + r * .3, 4, cx, cy + r * .3, r);
    grd.addColorStop(0, `rgba(${tc},.55)`); grd.addColorStop(1, 'rgba(58,38,22,.9)');
    g2.fillStyle = grd; g2.beginPath(); g2.ellipse(cx, cy, r * 1.4, r, 0, 0, Math.PI * 2); g2.fill();
    g2.strokeStyle = 'rgba(124,255,107,.6)'; g2.lineWidth = 2; g2.stroke();
    for (let i = 0; i < 260; i++) { const a = (i * 2.39996 + state.ang * .4) % (Math.PI * 2), rr = (i % 17) / 17 * r * .9; g2.fillStyle = i % 9 ? '#6E4A2C' : '#7CFF6B'; g2.fillRect(cx + Math.cos(a) * rr * 1.4, cy + Math.abs(Math.sin(a)) * rr, 3, 3); }
  };
  // camera + interaction
  const box = canvas.parentElement;
  const size = () => { const r = box.getBoundingClientRect(); const dpr = Math.min(devicePixelRatio || 1, 1.5); canvas.width = Math.max(2, r.width * dpr); canvas.height = Math.max(2, r.height * dpr); };
  size(); addEventListener('resize', size);
  if (!controlled) box.addEventListener('pointermove', e => { const r = box.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5; state.ty = -0.5 + x * 1.1; state.tp = 0.18 + y * 0.5; state.hover = 1; }, { passive: true });
  if (!controlled) { box.addEventListener('pointerleave', () => { state.hover = 0; state.ty = -0.5; state.tp = 0.18; }); box.addEventListener('click', () => peel(14)); }
  function peel(n) { for (let i = 0; i < n; i++) state.peels.push({ x: rnd(-1, 1), y: rnd(1.8, 2.8), z: rnd(-.3, .3), v: 0, c: hex(['#FF9F43', '#7CFF6B', '#D4FF5A', '#C98B5B'][i % 4]) }); onPeel && onPeel(); }
  const lab = Object.fromEntries(Object.entries(labels).filter(([, v]) => v));
  let last = performance.now(), raf = 0;
  function frame(now) {
    const dt = Math.min(.05, (now - last) / 1000); last = now;
    state.yaw += (state.ty - state.yaw) * (1 - Math.exp(-dt * 4)); state.pitch += (state.tp - state.pitch) * (1 - Math.exp(-dt * 4)); state.dist += (state.td - state.dist) * (1 - Math.exp(-dt * 4));
    const target = 0.25 + state.hover * 1.6 + (state.stirring ? 2.5 : 0);
    state.speed += (target - state.speed) * (1 - Math.exp(-dt * 2.5)); state.ang += state.speed * dt * (RM ? 0 : 1);
    state.peels.forEach(p => { p.v += dt * 4.5; p.y -= p.v * dt; }); state.peels = state.peels.filter(p => p.y > -0.4);
    const asp = canvas.width / canvas.height;
    const P = persp(asp < 1 ? 0.95 : 0.72, asp, 0.1, 50), V = mul(trans(0, 0.1, -state.dist), mul(rotX(state.pitch), rotY(state.yaw)));
    M = mul(P, V);
    if (draw) draw(now / 1000); else draw2d();
    for (const [k, node] of Object.entries(lab)) {
      const a = anchors[k]; if (!a) continue; const s = xf(M, a);
      const bw = box.clientWidth, bh = box.clientHeight, lw = node.offsetWidth || 150, lh = node.offsetHeight || 44;   // keep every label inside the frame
      const lx = Math.max(22, Math.min(bw - lw - 6, (s[0] * .5 + .5) * bw)), ly = Math.max(lh / 2 + 4, Math.min(bh - lh / 2 - 4, (-s[1] * .5 + .5) * bh));
      node.style.transform = `translate3d(${lx.toFixed(1)}px,${(ly - lh / 2).toFixed(1)}px,0)`;
    }
    raf = state.running && state.visible && !state.paused ? requestAnimationFrame(frame) : 0;
  }
  const io = new IntersectionObserver(es => { state.visible = es[0].isIntersecting; if (state.visible && !raf && state.running && !state.paused) { last = performance.now(); raf = requestAnimationFrame(frame); } }, { threshold: 0.01 });
  io.observe(box);
  document.addEventListener('visibilitychange', () => { state.running = !document.hidden; if (state.running && !raf && state.visible && !state.paused) { last = performance.now(); raf = requestAnimationFrame(frame); } });
  raf = requestAnimationFrame(frame);
  return {
    kind: draw ? 'webgl' : '2d',
    set(d) { if (d.temp != null) state.temp = d.temp; if (d.moist != null) state.moist = d.moist; if (d.weight != null) state.weight = d.weight; },
    stir(ms = 2500) { state.stirring = true; setTimeout(() => { state.stirring = false; }, ms); },
    spray(ms = 2200) { state.spraying = true; setTimeout(() => { state.spraying = false; }, ms); },
    pause(p) { state.paused = !!p; if (!p && !raf && state.running && state.visible) { last = performance.now(); raf = requestAnimationFrame(frame); } },
    view(v) { if (v.yaw != null) state.ty = v.yaw; if (v.pitch != null) state.tp = v.pitch; if (v.dist != null) state.td = v.dist; if (v.fill != null) state.fill = Math.max(.05, Math.min(1, v.fill)); if (v.speed != null) state.hover = v.speed; },
    peel, state, stop() { state.running = false; cancelAnimationFrame(raf); io.disconnect(); },
  };
}
