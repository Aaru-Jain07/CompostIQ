// THE INTRO: the CompostIQ process, happening, in 3D - inside a Powai housing society, where PS02 says it happens.
// The camera walks through every step (waste leaves the flats -> segregated at the wing -> weighed at the smart bin ->
// the drum heats, is watered and turned -> sensors stream every minute -> cures -> sold to a nursery) and each step
// explains itself with its real number (from the engine's rules and the BMC rule). Then it hands over to the landing page.
// Raw WebGL2 (same small engine as the street twin), one rAF loop, no downloads beyond our own 13 small models.
import { el } from './core.js';
import { t } from './i18n.js';
import { Sound, scheduleAdScore, BEAT } from './audio.js';
import { M, program, loadGlb, treeMesh } from './twin.js';

const lerp = (a, b, u) => a + (b - a) * u, clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const ease = u => u < .5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2, sstep = u => u * u * (3 - 2 * u);
const hex = h => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const BPC = 12;                                     // beats per chapter (~6.4 s at 112 BPM): long enough to read the number

// ---------- the chapters: what happens, where, and its number ----------
const CH = [
  { k: 'pr_k0', h: 'pr_h0', n: 6300, u: 't / day', s: 'pr_s0', tag: 'pr_t0', at: [-12, 30, -10], cam: [[-170, 150, 190], [0, 6, -10], [-120, 110, 150], [0, 6, -6]] },
  { k: 'pr_k1', h: 'pr_h1', n: 100, u: 'kg / day', s: 'pr_s1', tag: 'pr_t1', at: [-30, 48, -20], cam: [[-95, 46, 70], [-14, 22, -18], [-70, 36, 58], [-6, 18, -14]] },
  { k: 'pr_k2', h: 'pr_h2', n: 2, u: 'bins / wing', s: 'pr_s2', tag: 'pr_t2', at: [-26, 2.4, -6.5], cam: [[-44, 7, 12], [-26, 1.4, -6], [-18, 5, 16], [-2, 1.2, 6]] },
  { k: 'pr_k3', h: 'pr_h3', n: 2.4, u: 'kg', dec: 1, s: 'pr_s3', tag: 'pr_t3', at: [21, 2.2, 15], cam: [[13, 3.6, 24], [21, 1.1, 15], [16, 2.6, 21], [21, 1.2, 15]] },
  { k: 'pr_k4', h: 'pr_h4', n: 55, u: '°C · 3 days', s: 'pr_s4', tag: 'pr_t4', at: [32, 4.2, 10], cam: [[24, 4.2, 20], [32, 2.2, 10], [40, 4.8, 21], [32, 2.2, 10]], heat: 1 },
  { k: 'pr_k5', h: 'pr_h5', n: 52, u: '% moisture', s: 'pr_s5', tag: 'pr_t5', at: [32, 4.4, 10], cam: [[41, 3.4, 17], [32, 2.4, 10], [36, 2.8, 16], [32, 2.2, 10]], spray: 1, spin: 1 },
  { k: 'pr_k6', h: 'pr_h6', n: 1, u: 'reading / min', s: 'pr_s6', tag: 'pr_t6', at: [50, 7, 7.2], cam: [[57, 3.2, 23], [40, 3.8, 9], [60, 4.2, 27], [44, 6, 9]], data: 1 },
  { k: 'pr_k7', h: 'pr_h7', n: 35, u: 'days', s: 'pr_s7', tag: 'pr_t7', at: [42, 2, 18], cam: [[50, 6, 30], [42, 1, 18], [46, 4, 27], [42, 1, 17]] },
  { k: 'pr_k8', h: 'pr_h8', n: 16, u: '₹ / kg', pre: '₹', s: 'pr_s8', tag: 'pr_t8', at: [50, 2.6, 26], cam: [[38, 7, 42], [52, 1.5, 28], [44, 9, 52], [62, 1.5, 34]], van: 1 },
];
const EN = {
  pr_k0: 'Mumbai, every day', pr_h0: 'The city throws away 6,300 tonnes of waste a day', pr_s0: '~72% is food and kitchen waste. Most of it is trucked to Kanjurmarg and Deonar to rot and release methane.', pr_t0: 'Neelkanth Heights · Powai (our pilot)',
  pr_k1: 'The rule', pr_h1: 'Societies making over 100 kg a day must compost on site', pr_s1: 'BMC bulk-generator rule. Only 784 of 2,609 bulk generators comply; doing it earns up to a 15% property-tax rebate.', pr_t1: '2 wings · one compost corner',
  pr_k2: '01 · Segregate', pr_h2: 'Wet waste leaves every wing in a green bin', pr_s2: 'Green = wet, goes to compost. Blue = dry, goes to the recycler. Housekeeping wheels the wet bins to the unit.', pr_t2: 'Wing A gate · wet + dry',
  pr_k3: '02 · Weigh & check', pr_h3: 'Every tip into the smart bin is weighed', pr_s3: 'A load cell logs each deposit and credits the wing on the leaderboard. Plastic is flagged before it goes in.', pr_t3: 'Load cell · plastic check',
  pr_k4: '03 · Heat', pr_h4: 'The drum holds above 55 °C for 3 days', pr_s4: 'Thermophilic microbes do the work and kill pathogens (the US EPA in-vessel benchmark). Alert above 68 °C, stop at 75 °C.', pr_t4: 'Temperature probe · 55–65 °C',
  pr_k5: '04 · Water & turn', pr_h5: 'Kept at 45–60% moisture and turned automatically', pr_s5: 'It sprays only below 55% and never blind. Stirs up to 8 times a day with a 20-minute cooldown, only if the lid is shut and the motor is healthy.', pr_t5: 'Spray nozzle · stir motor · interlocks',
  pr_k6: '05 · Sense', pr_h6: 'A reading every minute, every one kept', pr_s6: 'Temperature, moisture and weight stream to the command centre. Each event is hash-chained into an audit trail and the batch passport.', pr_t6: 'ESP32 → cloud',
  pr_k7: '06 · Cure', pr_h7: '14 days in the drum, 21 days curing', pr_s7: 'A maturity estimate that cannot be rushed (minimum curing gate), then a human inspection grades it A, B or C.', pr_t7: 'Curing trays',
  pr_k8: '07 · Sell', pr_h8: 'Bagged and sold to nurseries and terrace gardens', pr_s8: 'Grade A ₹16/kg, B ₹11, C ₹7 (indicative). Matched to the nearest buyer and delivered by e-cart. Every bag has a QR passport.', pr_t8: 'E-cart to Powai nursery',
  pr_end: 'Peel to soil. Proven.', pr_skip: 'Skip', pr_sound: 'Tap for sound',
};
const tt = k => { const v = t(k); return v === k ? EN[k] : v; };

// ---------- shaders: lit mesh with model matrix, emissive + heat glow, facade windows, ground patterns ----------
const COMMON = `
uniform vec3 uCam, uSun, uHaze; uniform float uFog;
vec3 haze(vec3 c, vec3 w) { float d = length(w - uCam); float k = uFog * exp(-max(w.y, 0.0) * 0.01); return mix(c, uHaze, clamp(1.0 - exp(-d * k), 0.0, 1.0)); }
vec3 light(vec3 base, vec3 n) { float ndl = max(dot(n, uSun), 0.0); vec3 amb = mix(vec3(.32, .30, .27), vec3(.6, .66, .74), n.y * .5 + .5); return base * (amb * .7 + ndl * vec3(1.0, .93, .82) * .8); }
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }`;
const VS = `#version 300 es
in vec3 aP; in vec3 aN; in vec3 aC; in float aS; in float aE; uniform mat4 uVP, uModel;
out vec3 vW; out vec3 vN; out vec3 vC; out float vS; out float vE; out vec3 vL;
void main() { vec4 w = uModel * vec4(aP, 1.0); vW = w.xyz; vL = aP; vN = mat3(uModel) * aN; vC = aC; vS = aS; vE = aE; gl_Position = uVP * w; }`;
const FS = `#version 300 es
precision highp float; ${COMMON}
uniform float uHeat, uTime, uWet; in vec3 vW; in vec3 vN; in vec3 vC; in float vS; in float vE; in vec3 vL; out vec4 o;
void main() {
  vec3 n = normalize(vN), c = vC; float glass = 0.0;
  if (vS > 0.0 && abs(n.y) < .5) {                       // tower facade: floors, bays, balconies, glazing, a darker podium
    float along = abs(n.x) > abs(n.z) ? vW.z : vW.x, fy = vW.y / 3.1, bay = along / 3.4; vec2 cell = vec2(floor(bay), floor(fy));
    float y = fract(fy), x = fract(bay), gnd = step(vW.y, 4.0);
    glass = step(.28, y) * step(y, .82) * step(.14, x) * step(x, .86) * (1.0 - gnd);
    c *= .9 + .12 * vnoise(vW.xy * .3 + vS * 7.) - .08 * smoothstep(8., 0., vW.y);
    c = mix(c, c * .72, step(.86, y) * (1. - gnd));                                 // balcony slab line
    vec3 pane = mix(vec3(.15, .19, .23), vec3(.4, .47, .54), h21(cell + vS)); c = mix(c, pane, glass);
  } else if (vS < -0.5 && vS > -1.5) {                    // pavers
    vec2 g = fract(vW.xz / vec2(.9, .45)); c = mix(vec3(.62, .58, .52), vec3(.5, .47, .42), step(.93, max(g.x, g.y))) * (.88 + .2 * vnoise(vW.xz * 1.3));
  } else if (vS < -1.5 && vS > -2.5) {                    // lawn
    c = vec3(.25, .42, .18) * (.8 + .35 * vnoise(vW.xz * .9)) ;
  } else if (vS < -2.5 && vS > -3.5) {                    // society road
    c = vec3(.27) * (.85 + .25 * vnoise(vW.xz * 2.0)); c = mix(c, vec3(.86), step(abs(fract(vW.x / 8.0) - .5), .18) * step(abs(vW.z - 40.0), .12));
  } else if (vS < -3.5) {                                 // compost: dark crumbly
    c = vC * (.7 + .5 * vnoise(vW.xz * 6.0 + vW.y * 3.0));
  }
  vec3 col = light(c, n);
  if (glass > 0.0) { vec3 v = normalize(uCam - vW); col = mix(col, vec3(.66, .75, .85), pow(1.0 - max(dot(v, n), 0.0), 3.0) * .55 * glass); }
  if (vE > .5 && vE < 1.5) col = vC * 1.6;                                           // LEDs / screens
  if (vE > 1.5) col = mix(col, vec3(1.0, .42, .08) * (1.2 + .3 * sin(uTime * 3.0 + vL.x * 2.0)), uHeat * .75);   // drum heat glow
  if (vE > 2.5) col = mix(col, col * .55 + vec3(0, .02, .05), uWet);                  // wet sheen on the drum
  o = vec4(haze(col, vW), 1.0);
}`;
const VS_PT = `#version 300 es
in vec3 aP; in vec4 aC; in float aZ; uniform mat4 uVP; uniform float uScale; out vec4 vC;
void main() { vec4 p = uVP * vec4(aP, 1.0); gl_Position = p; gl_PointSize = clamp(aZ * uScale / p.w, 1.0, 64.0); vC = aC; }`;
const FS_PT = `#version 300 es
precision highp float; in vec4 vC; out vec4 o;
void main() { vec2 d = gl_PointCoord - .5; float a = smoothstep(.5, .1, length(d)); o = vec4(vC.rgb, vC.a * a); }`;
const VS_SKY = `#version 300 es
in vec2 aP; out vec2 vP; void main() { vP = aP; gl_Position = vec4(aP, .9999, 1.0); }`;
const FS_SKY = `#version 300 es
precision highp float; uniform mat4 uInv; uniform vec3 uSun, uHaze; in vec2 vP; out vec4 o;
void main() { vec4 a = uInv * vec4(vP, -1, 1), b = uInv * vec4(vP, 1, 1); vec3 d = normalize(b.xyz / b.w - a.xyz / a.w);
  vec3 sky = mix(uHaze, vec3(.36, .55, .8), pow(max(d.y, 0.0), .5)); sky += vec3(1.0, .85, .6) * pow(max(dot(d, uSun), 0.0), 80.0) * .6; o = vec4(sky, 1.0); }`;

// ---------- geometry builder (11 floats / vertex) ----------
function Builder() {
  const V = [];
  const push = (x, y, z, nx, ny, nz, c, s, e) => V.push(x, y, z, nx, ny, nz, c[0], c[1], c[2], s, e);
  const tri = (a, b, cc, n, c, s, e) => { push(...a, ...n, c, s, e); push(...b, ...n, c, s, e); push(...cc, ...n, c, s, e); };
  const quad = (a, b, cc, d, n, c, s = 0, e = 0) => { tri(a, b, cc, n, c, s, e); tri(a, cc, d, n, c, s, e); };
  const B = {
    V,
    box(x, y, z, w, h, d, c, s = 0, e = 0) { const x0 = x - w / 2, x1 = x + w / 2, z0 = z - d / 2, z1 = z + d / 2, y0 = y, y1 = y + h;
      quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], [0, 1, 0], c, s, e);
      quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], c, s, e); quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], c, s, e);
      quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], c, s, e); quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], c, s, e);
      quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], c, s, e); return B; },
    cyl(x, y, z, r, len, c, axis = 'y', seg = 20, e = 0, rEnd = null) {     // axis 'y' = upright, 'x' = lying along x
      const r2 = rEnd ?? r;
      for (let i = 0; i < seg; i++) { const a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2, c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
        const P = (a, rr, h) => axis === 'y' ? [x + Math.cos(a) * rr, y + h, z + Math.sin(a) * rr] : [x + h - len / 2, y + Math.sin(a) * rr, z + Math.cos(a) * rr];
        const N = a => axis === 'y' ? [Math.cos(a), 0, Math.sin(a)] : [0, Math.sin(a), Math.cos(a)];
        const ee = e === 2 && i % 5 === 0 ? 3 : e;                                // a band of wet sheen panels on the drum
        push(...P(a0, r, 0), ...N(a0), c, 0, ee); push(...P(a1, r, 0), ...N(a1), c, 0, ee); push(...P(a1, r2, len), ...N(a1), c, 0, ee);
        push(...P(a0, r, 0), ...N(a0), c, 0, ee); push(...P(a1, r2, len), ...N(a1), c, 0, ee); push(...P(a0, r2, len), ...N(a0), c, 0, ee);
        const capN0 = axis === 'y' ? [0, -1, 0] : [-1, 0, 0], capN1 = axis === 'y' ? [0, 1, 0] : [1, 0, 0], C0 = axis === 'y' ? [x, y, z] : [x - len / 2, y, z], C1 = axis === 'y' ? [x, y + len, z] : [x + len / 2, y, z];
        const cap = c.map(v => v * .85);
        push(...C0, ...capN0, cap, 0, e); push(...P(a1, r, 0), ...capN0, cap, 0, e); push(...P(a0, r, 0), ...capN0, cap, 0, e);
        push(...C1, ...capN1, cap, 0, e); push(...P(a0, r2, len), ...capN1, cap, 0, e); push(...P(a1, r2, len), ...capN1, cap, 0, e);
      } return B; },
    mound(x, z, r, h, c) {                                  // a compost heap (dome)
      const seg = 18, rings = 6;
      for (let k = 0; k < rings; k++) for (let i = 0; i < seg; i++) {
        const q = (kk, ii) => { const th = kk / rings * Math.PI / 2, ph = ii / seg * Math.PI * 2, j = 1 + .08 * Math.sin(ii * 2.3 + kk * 1.7);
          return [[x + Math.cos(ph) * Math.cos(th) * r * j, .58 + Math.sin(th) * h, z + Math.sin(ph) * Math.cos(th) * r * j], [Math.cos(ph) * Math.cos(th), Math.sin(th), Math.sin(ph) * Math.cos(th)]]; };
        const [a, na] = q(k, i), [b, nb] = q(k, i + 1), [cc, nc] = q(k + 1, i + 1), [d, nd] = q(k + 1, i);
        push(...a, ...na, c, -4, 0); push(...b, ...nb, c, -4, 0); push(...cc, ...nc, c, -4, 0); push(...a, ...na, c, -4, 0); push(...cc, ...nc, c, -4, 0); push(...d, ...nd, c, -4, 0);
      } return B; },
    plane(x0, z0, x1, z1, y, s, c = [.5, .5, .5]) { quad([x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0], [0, 1, 0], c, s, 0); return B; },
    merge(m, dx = 0, dy = 0, dz = 0, sc = 1, yaw = 0) {      // add a loaded model (10-float layout) into this builder
      const cy = Math.cos(yaw), sy = Math.sin(yaw);
      for (let i = 0; i < m.I.length; i++) { const k = m.I[i] * 10, px = m.V[k] * sc, py = m.V[k + 1] * sc, pz = m.V[k + 2] * sc, nx = m.V[k + 3], nz = m.V[k + 5];
        push(cy * px + sy * pz + dx, py + dy, -sy * px + cy * pz + dz, cy * nx + sy * nz, m.V[k + 4], -sy * nx + cy * nz, [m.V[k + 6], m.V[k + 7], m.V[k + 8]], 0, m.V[k + 9] === 1 ? 1 : 0); }
      return B; },
  };
  return B;
}

export async function playProcess({ onDone, facts = [] } = {}) {
  const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canvas = el('canvas', { class: 'proc-c' });
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' });
  if (!gl) { onDone && onDone(); return null; }
  const kicker = el('div', { class: 'pk' }), head = el('h2', { class: 'ph' }), big = el('div', { class: 'pn' }), sub = el('p', { class: 'ps' });
  const dots = el('div', { class: 'pd' }, ...CH.map(() => el('i')));
  const panel = el('div', { class: 'pp' }, kicker, head, big, sub, dots);
  const tag = el('div', { class: 'ptag' }, el('span'));
  const skip = el('button', { class: 'pskip', type: 'button', text: tt('pr_skip') + ' →' });
  const chip = el('button', { class: 'psound', type: 'button', text: '♪ ' + tt('pr_sound') });
  const endc = el('div', { class: 'pend' }, el('div', { class: 'pe-l' }, el('img', { src: '/icons/logo.svg', alt: '' }), el('b', { text: 'Compost' }), el('b', { class: 'g', text: 'IQ' })), el('p', { text: tt('pr_end') }), el('div', { class: 'pe-f' }));
  const live = el('div', { class: 'plive' });
  const root = el('div', { class: 'proc', role: 'dialog', 'aria-label': 'How CompostIQ works' }, canvas, tag, live, panel, endc, skip, chip);
  document.body.append(root); document.body.classList.add('proc-on');

  let P;
  try { P = { mesh: program(gl, VS, FS), pt: program(gl, VS_PT, FS_PT), sky: program(gl, VS_SKY, FS_SKY) }; } catch (e) { console.warn('[process]', e); root.remove(); document.body.classList.remove('proc-on'); onDone && onDone(); return null; }
  const mkVao = (prog, data, layout) => { const v = gl.createVertexArray(); gl.bindVertexArray(v); const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const st = layout.reduce((s, l) => s + l[1], 0) * 4; let off = 0; for (const [nm, sz] of layout) { const loc = prog.a(nm); if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, sz, gl.FLOAT, false, st, off); } off += sz * 4; }
    gl.bindVertexArray(null); return { v, b, n: data.length / (st / 4) }; };
  const ML = [['aP', 3], ['aN', 3], ['aC', 3], ['aS', 1], ['aE', 1]];

  // ----- the world -----
  const kit = {}; await Promise.all(['person-a', 'person-b', 'person-c', 'person-d', 'auto', 'car-white', 'car-silver'].map(async n => { try { kit[n] = await loadGlb(`/models/${n}.glb`); } catch (e) {} }));
  const tree = treeMesh();
  const W = Builder();
  W.plane(-260, -220, 260, 240, -.12, -2).plane(-70, -45, 70, 38, 0, -1).plane(-260, 38.8, 260, 46, .04, -3);                     // lawns, society pavers, the road outside
  W.box(-27, 0, -22, 24, 46, 17, hex('#e9e2d4'), .3).box(-27, 46, -22, 25, .6, 18, hex('#cfc7b8'));                               // Wing A, 15 floors
  W.box(6, 0, -27, 21, 40, 16, hex('#e2d6c0'), .7).box(6, 40, -27, 22, .6, 17, hex('#c9bfae'));                                   // Wing B
  for (const [x, z, h] of [[-27, -22, 46], [6, -27, 40]]) { W.cyl(x - 6, h + .6, z, 1.1, 1.6, hex('#111214'), 'y', 14); W.cyl(x + 5, h + .6, z + 3, 1.1, 1.6, hex('#111214'), 'y', 14); W.box(x, h + .6, z - 4, 4, 2.8, 3, hex('#d8d0c1')); }
  for (let k = 0; k < 9; k++) W.box(-150 + k * 34 + (k % 2) * 6, 0, -120 - (k % 3) * 22, 22, 30 + (k * 37 % 5) * 9, 18, hex(['#ddd5c6', '#d2cbbd', '#e4dccc'][k % 3]), .2 + k * .08);   // the neighbourhood
  for (let k = 0; k < 7; k++) W.box(-120 + k * 40, 0, 90 + (k % 2) * 30, 24, 20 + (k * 13 % 4) * 10, 20, hex(['#e0d8c8', '#cfc8ba'][k % 2]), .5 + k * .05);
  W.box(0, 0, 38.5, 140, 1.6, .35, hex('#d9d2c4')).box(0, 1.6, 38.5, 140, .25, .45, hex('#b8b0a2'));                              // compound wall
  W.box(58, 0, 38.5, 9, 1.65, .5, hex('#2b2f33'));                                                                                 // gate
  // wing gates with wet (green) + dry (blue) bins
  for (const [x, z] of [[-26, -12.5], [6, -18.5]]) { W.cyl(x - .7, 0, z + 1.2, .42, 1.05, hex('#1f8a3a'), 'y', 16).cyl(x + .7, 0, z + 1.2, .42, 1.05, hex('#1f5fb8'), 'y', 16); W.box(x, 0, z, 4.5, 3.2, .3, hex('#bfb7a8')); }
  // the compost corner: slab, posts, sloped roof (open sides), the smart bin, the drum, curing trays, bags
  W.box(34, 0, 13, 30, .25, 16, hex('#9a958c'));
  for (const [x, z] of [[20, 6], [48, 6], [20, 20], [48, 20]]) W.box(x, .25, z, .3, 4.6, .3, hex('#4a4f55'));
  W.box(34, 4.85, 13, 31, .18, 17, hex('#2f6b3a'));
  W.box(21, .25, 15, 1.6, .18, 1.6, hex('#2a2d31')).cyl(21, .43, 15, .55, 1.15, hex('#1f8a3a'), 'y', 20).box(21, 1.6, 15.55, .5, .5, .18, hex('#1b1f22'));   // load-cell plate, green bin, sensor head
  W.box(21, 1.75, 15.66, .3, .2, .02, hex('#7CFF6B'), 0, 1).box(22.4, .25, 15, .12, 1.7, .12, hex('#555a60')).box(22.4, 1.95, 15, .7, .45, .08, hex('#0b1a12'), 0, 1);   // LED + screen post
  for (const x of [30.7, 33.3]) { W.box(x, .25, 10, .2, 1.4, 2.4, hex('#5d636a')).box(x, .25, 9, .2, .2, .2, hex('#5d636a')); }  // A-frame stands
  W.box(35.7, .25, 11.6, 1.1, 1.2, .9, hex('#3d4247')).box(35.7, 1.45, 11.6, .9, .3, .7, hex('#2a2e32'));                         // motor + gearbox
  W.box(28.4, .25, 9, .5, 3.5, .5, hex('#7a7f86')).box(29.6, 3.6, 9.4, 2.4, .12, .12, hex('#7a7f86'));                              // water riser + spray arm
  W.box(36.5, .25, 7.4, .9, 1.4, .5, hex('#e8e6e0')).box(36.5, 1.3, 7.14, .5, .22, .02, hex('#22d3ee'), 0, 1);                      // controller box with display
  for (let k = 0; k < 3; k++) { W.box(40 + k * 3.2, .25, 18, 2.8, .35, 2.2, hex('#6b4a2e')); W.mound(40 + k * 3.2, 18.0, 1.25, .9 + k * .15, hex('#3d2a1a')); }   // curing trays
  for (let k = 0; k < 12; k++) W.box(43 + (k % 4) * .75, .25 + Math.floor(k / 4) * .42, 8.5 + (k % 2) * .1, .7, .4, .5, hex(k % 3 ? '#8a6a3d' : '#6e8f3a'));    // compost bags
  for (const [x, z, s] of [[-50, 10, 1.1], [-40, 25, .9], [-8, 22, 1.2], [12, 30, 1], [-58, -32, 1.1], [30, -32, 1], [56, -20, 1.2], [62, 0, .9], [-62, 30, 1], [24, 32, .9], [66, 22, 1]]) W.merge(tree, x, 0, z, s);
  for (const [n, x, z, yaw] of [['car-white', -48, 2, 0], ['car-silver', -44.5, 2, 0], ['car-white', -55, 2, 0]]) if (kit[n]) W.merge(kit[n], x, 0, z, 1, yaw);
  const world = mkVao(P.mesh, new Float32Array(W.V), ML);

  // moving parts, each drawn with its own model matrix
  const D = Builder(); D.cyl(0, 0, 0, 1.15, 3.4, hex('#9aa4ad'), 'x', 28, 2).cyl(0, 0, 0, 1.18, .25, hex('#7CFF6B'), 'x', 28).box(-.9, 1.05, -.45, .9, .22, .9, hex('#5d636a')).box(.9, -1.3, -.4, .8, .18, .8, hex('#5d636a'));
  const drum = mkVao(P.mesh, new Float32Array(D.V), ML);
  const Cb = Builder(); Cb.box(0, .35, 0, 1.3, .12, .8, hex('#3d4247')).cyl(-.3, .47, 0, .36, .85, hex('#1f8a3a'), 'y', 14).cyl(.35, .47, 0, .36, .85, hex('#1f8a3a'), 'y', 14).box(-.85, .4, 0, .06, .8, .7, hex('#3d4247'));
  for (const [x, z] of [[-.5, .4], [.5, .4], [-.5, -.4], [.5, -.4]]) Cb.cyl(x, .1, z, .1, .06, hex('#111111'), 'y', 8);
  if (kit['person-b']) Cb.merge(kit['person-b'], -1.4, 0, 0, 1, Math.PI / 2);
  const cart = mkVao(P.mesh, new Float32Array(Cb.V), ML);
  const Vb = Builder(); if (kit.auto) Vb.merge(kit.auto, 0, 0, 0, 1.25); for (let k = 0; k < 4; k++) Vb.box(-.3 + (k % 2) * .5, .95 + Math.floor(k / 2) * .35, -.75, .45, .33, .4, hex('#8a6a3d'));
  const van = mkVao(P.mesh, new Float32Array(Vb.V), ML);
  const walkers = ['person-a', 'person-c', 'person-d'].filter(n => kit[n]).map((n, k) => { const b = Builder(); b.merge(kit[n]); return { v: mkVao(P.mesh, new Float32Array(b.V), ML), ph: k * 2.1 }; });
  const skyV = (() => { const v = gl.createVertexArray(); gl.bindVertexArray(v); const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = P.sky.a('aP'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0); gl.bindVertexArray(null); return v; })();

  // particles: peels falling into the bin, steam, spray, data packets (8 floats: xyz rgba size)
  const NP = 900, PT = new Float32Array(NP * 8), pts = [];
  const ptV = gl.createVertexArray(), ptB = gl.createBuffer(); gl.bindVertexArray(ptV); gl.bindBuffer(gl.ARRAY_BUFFER, ptB); gl.bufferData(gl.ARRAY_BUFFER, PT.byteLength, gl.DYNAMIC_DRAW);
  for (const [nm, sz, off] of [['aP', 3, 0], ['aC', 4, 12], ['aZ', 1, 28]]) { const loc = P.pt.a(nm); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, sz, gl.FLOAT, false, 32, off); } gl.bindVertexArray(null);
  const emit = (n, f) => { for (let i = 0; i < n && pts.length < NP; i++) pts.push(f()); };

  // ----- camera, overlay, clock -----
  const SUN = (() => { const v = [-.5, .7, -.25], l = Math.hypot(...v); return v.map(x => x / l); })(), HAZE = [.78, .8, .78];
  const size = () => { const d = Math.min(devicePixelRatio || 1, 1.5); canvas.width = Math.round(innerWidth * d); canvas.height = Math.round(innerHeight * d); };
  size(); addEventListener('resize', size);
  const TOTAL = CH.length * BPC * BEAT, END = TOTAL + 3.2;
  let t0 = performance.now(), audioT0 = null, stopScore = null, cur = -1, done = false, raf = 0, last = t0;
  const clock = now => { if (audioT0 != null) { const v = Sound.now() - audioT0 - (Sound.latency() || 0); if (isFinite(v)) return Math.max(0, v); } return Math.max(0, (now - t0) / 1000); };
  const startSound = () => { if (stopScore || done || !Sound.on) return; stopScore = scheduleAdScore({ shots: CH.length, beatsPerShot: BPC, arriveBeats: 3, statBeats: 0 }, clock(performance.now())); if (stopScore && stopScore.t0 != null) audioT0 = stopScore.t0; chip.classList.add('off'); };
  root.addEventListener('pointerdown', e => { if (e.target === skip) return; if (!Sound.on) Sound.set(true); startSound(); });
  if (navigator.userActivation && navigator.userActivation.hasBeenActive && Sound.on) startSound();
  const finish = () => { if (done) return; done = true; if (stopScore) stopScore(); cancelAnimationFrame(raf); root.classList.add('out'); document.body.classList.remove('proc-on');
    removeEventListener('resize', size); removeEventListener('keydown', onKey);
    setTimeout(() => { const lose = gl.getExtension('WEBGL_lose_context'); lose && lose.loseContext(); root.remove(); }, 900); onDone && onDone(); };
  const onKey = e => { if (e.key === 'Escape') finish(); };
  skip.addEventListener('click', finish); addEventListener('keydown', onKey);
  addEventListener('wheel', function w(e) { if (e.deltaY > 20 && !done) { removeEventListener('wheel', w); finish(); } }, { passive: true });

  const show = i => {
    if (i === cur) return; cur = i; const c = CH[i];
    panel.classList.remove('in'); void panel.offsetWidth;
    kicker.textContent = tt(c.k); head.textContent = tt(c.h); sub.textContent = tt(c.s);
    big.replaceChildren(el('b', { text: (c.pre || '') + '0' }), el('small', { text: c.u.replace(/^₹ \/ /, '/ ') }));
    big.dataset.n = c.n; big.dataset.dec = c.dec || 0; big.dataset.t = performance.now(); big.dataset.pre = c.pre || '';
    tag.querySelector('span').textContent = tt(c.tag);
    [...dots.children].forEach((d, k) => d.className = k < i ? 'seen' : k === i ? 'on' : '');
    panel.classList.add('in');
  };
  const camAt = (i, u) => { const c = CH[i].cam, e = [0, 1, 2].map(k => lerp(c[0][k], c[2][k], u)), tg = [0, 1, 2].map(k => lerp(c[1][k], c[3][k], u)); return { e, t: tg }; };
  const cartPath = [[-26, -10], [-26, 2], [-6, 4], [10, 10], [19, 14.2]];
  const along = (pts, u) => { const L = []; let tot = 0; for (let i = 1; i < pts.length; i++) { const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); L.push(d); tot += d; }
    let s = clamp(u, 0, 1) * tot; for (let i = 0; i < L.length; i++) { if (s <= L[i]) { const k = s / L[i]; return [lerp(pts[i][0], pts[i + 1][0], k), lerp(pts[i][1], pts[i + 1][1], k), Math.atan2(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1])]; } s -= L[i]; }
    const n = pts.length - 1; return [pts[n][0], pts[n][1], Math.atan2(pts[n][0] - pts[n - 1][0], pts[n][1] - pts[n - 1][1])]; };
  const model = (x, y, z, yaw = 0, roll = 0) => { const cy = Math.cos(yaw), sy = Math.sin(yaw), cr = Math.cos(roll), sr = Math.sin(roll);
    // R = Ry(yaw) * Rx(roll)
    return new Float32Array([cy, 0, -sy, 0, sy * sr, cr, cy * sr, 0, sy * cr, -sr, cy * cr, 0, x, y, z, 1]); };
  const proj = (VP, p) => { const x = VP[0] * p[0] + VP[4] * p[1] + VP[8] * p[2] + VP[12], y = VP[1] * p[0] + VP[5] * p[1] + VP[9] * p[2] + VP[13], w = VP[3] * p[0] + VP[7] * p[1] + VP[11] * p[2] + VP[15];
    return w > 0 ? [(x / w * .5 + .5) * innerWidth, (1 - (y / w * .5 + .5)) * innerHeight] : null; };
  let heat = 0, wet = 0, spin = 0, drumA = 0, camNow = camAt(0, 0);

  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(.05, (now - last) / 1000); last = now;
    const s = RM ? Math.floor(clock(now) / (BPC * BEAT)) * BPC * BEAT + BPC * BEAT * .6 : clock(now);
    if (s >= END) { finish(); return; }
    const chap = clamp(Math.floor(s / (BPC * BEAT)) || 0, 0, CH.length - 1), lu = clamp(s / (BPC * BEAT) - chap, 0, 1), C = CH[chap];
    // camera: ease from the previous shot's end into this one in the first quarter, then a slow drift
    const prevEnd = chap ? camAt(chap - 1, 1) : camAt(0, 0), into = sstep(clamp(lu / .22, 0, 1)), drift = ease(clamp((lu - .1) / .9, 0, 1));
    const target = camAt(chap, drift);
    camNow = { e: target.e.map((v, k) => lerp(prevEnd.e[k], v, into)), t: target.t.map((v, k) => lerp(prevEnd.t[k], v, into)) };
    if (s < TOTAL) show(chap);
    if (s >= TOTAL && !endc.classList.contains('on')) { endc.classList.add('on'); panel.classList.remove('in'); tag.classList.add('off');
      const f = endc.querySelector('.pe-f'); f.replaceChildren(...facts.slice(0, 3).map(([n, l]) => el('span', {}, el('b', { text: n }), ' ' + l))); }
    // number count-up
    if (big.dataset.t) { const k = clamp((now - +big.dataset.t) / 1100, 0, 1), v = +big.dataset.n * sstep(k), dec = +big.dataset.dec;
      big.firstChild.textContent = big.dataset.pre + (dec ? v.toFixed(dec) : Math.round(v).toLocaleString('en-IN')); }
    // process state
    heat = lerp(heat, C.heat || C.spray || C.data ? (C.heat ? 1 : .55) : chap >= 7 ? 0 : .15, .04); wet = lerp(wet, C.spray ? 1 : 0, .05);
    spin = lerp(spin, C.spin ? 1 : .08, .05); drumA += spin * dt * 2.2;
    if (chap === 3 || (chap === 2 && lu > .8)) emit(3, () => ({ p: [21 + (Math.random() - .5) * .5, 2.6 + Math.random() * .4, 15 + (Math.random() - .5) * .5], v: [0, -.4, 0], c: Math.random() < .5 ? [.95, .55, .15, 1] : [.45, .75, .25, 1], z: 1.2, life: 1.4 }));
    if (heat > .3) emit(2, () => ({ p: [32 + (Math.random() - .5) * 3, 3.2, 10 + (Math.random() - .5) * 1.6], v: [(Math.random() - .5) * .2, .7 + Math.random() * .4, 0], c: [1, 1, 1, .32 * heat], z: 30, life: 2.6, grow: 1 }));
    if (wet > .5) emit(5, () => ({ p: [29.6 + Math.random() * 2.4, 3.55, 9.4], v: [(Math.random() - .5) * .3, -1.8, (Math.random() - .5) * .3], c: [.55, .8, 1, .8], z: 4, life: .9 }));
    if (C.data && Math.random() < .22) emit(1, () => ({ p: [36.5, 1.5, 7.2], v: [0, 2.4, 0], c: [.13, .83, .93, 1], z: 2.6, life: 6, data: 1 }));
    for (let i = pts.length - 1; i >= 0; i--) { const q = pts[i]; q.life -= dt; if (q.life <= 0) { pts.splice(i, 1); continue; }
      if (q.data) { if (q.p[1] > 4.3 && q.p[0] < 49.5) { q.v[0] = 4; q.v[1] = 0; } else if (q.p[0] >= 49.5) { q.v[0] = .6; q.v[1] = 3; } }
      q.p[0] += q.v[0] * dt; q.p[1] += q.v[1] * dt; q.p[2] += q.v[2] * dt; if (q.grow) q.z += dt * 18; if (q.p[1] < .3) q.life = 0; }
    pts.forEach((q, i) => PT.set([q.p[0], q.p[1], q.p[2], q.c[0], q.c[1], q.c[2], q.c[3] * Math.min(1, q.life * 1.5), q.z], i * 8));

    // ----- draw -----
    const Wd = canvas.width, Hd = canvas.height; gl.viewport(0, 0, Wd, Hd);
    const VP = M.mul(M.persp(46 * Math.PI / 180, Wd / Hd, .6, 2500), M.look(camNow.e, camNow.t));
    gl.clearColor(...HAZE, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
    gl.depthMask(false); gl.useProgram(P.sky.p); gl.uniformMatrix4fv(P.sky.u.uInv, false, M.inv(VP)); gl.uniform3fv(P.sky.u.uSun, SUN); gl.uniform3fv(P.sky.u.uHaze, HAZE); gl.bindVertexArray(skyV); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.depthMask(true);
    const u = P.mesh.u; gl.useProgram(P.mesh.p); gl.uniformMatrix4fv(u.uVP, false, VP); gl.uniform3fv(u.uCam, camNow.e); gl.uniform3fv(u.uSun, SUN); gl.uniform3fv(u.uHaze, HAZE);
    gl.uniform1f(u.uFog, chap === 0 ? .0022 : .0012); gl.uniform1f(u.uTime, now / 1000); gl.uniform1f(u.uHeat, heat); gl.uniform1f(u.uWet, wet);
    const draw = (o, mm) => { gl.uniformMatrix4fv(u.uModel, false, mm); gl.bindVertexArray(o.v); gl.drawArrays(gl.TRIANGLES, 0, o.n); };
    draw(world, model(0, 0, 0)); gl.uniform1f(u.uHeat, 0);
    // cart: leaves Wing A during "segregate", arrives at the smart bin for "weigh"
    const cu = chap < 2 ? 0 : chap === 2 ? sstep(clamp((lu - .15) / .85, 0, 1)) * .97 : 1, [cx, cz, cyaw] = along(cartPath, cu);
    draw(cart, model(cx, 0, cz, cyaw - Math.PI / 2));
    gl.uniform1f(u.uHeat, heat); draw(drum, model(32, 2.05, 10, 0, drumA)); gl.uniform1f(u.uHeat, 0);
    // e-cart: loaded at the bags, then out of the gate to the nursery
    const vu = chap < 8 ? 0 : sstep(clamp((lu - .2) / .8, 0, 1)), vanP = along([[46, 9], [50, 26], [58, 34], [58, 42], [100, 42]], vu); draw(van, model(vanP[0], 0, vanP[1], vanP[2]));
    walkers.forEach((w2, k) => { const a = now / 1000 * .12 + w2.ph, r = 16 + k * 5; draw(w2.v, model(-10 + Math.cos(a) * r, Math.abs(Math.sin(now / 1000 * 6 + k)) * .04, 8 + Math.sin(a) * r * .5, a + Math.PI)); });
    // particles
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
    gl.useProgram(P.pt.p); gl.uniformMatrix4fv(P.pt.u.uVP, false, VP); gl.uniform1f(P.pt.u.uScale, Hd * .5);
    gl.bindVertexArray(ptV); gl.bindBuffer(gl.ARRAY_BUFFER, ptB); gl.bufferSubData(gl.ARRAY_BUFFER, 0, PT, 0, pts.length * 8); gl.drawArrays(gl.POINTS, 0, pts.length);
    gl.depthMask(true); gl.bindVertexArray(null);
    // the 3D tag on this step's object
    const sp = s < TOTAL ? proj(VP, C.at) : null;
    if (sp) { tag.style.transform = `translate3d(${sp[0].toFixed(1)}px,${sp[1].toFixed(1)}px,0)`; tag.classList.remove('off'); } else tag.classList.add('off');
    // live sensor strip during heat / water / sense
    live.classList.toggle('on', !!(C.heat || C.spray || C.data) && s < TOTAL);
    if (live.classList.contains('on')) { const tC = (lerp(41, 61, heat) + Math.sin(now / 900) * .4).toFixed(1), m = (lerp(47, 53, wet) + Math.sin(now / 1300) * .3).toFixed(1);
      live.innerHTML = `<span>TEMP <b>${tC} °C</b></span><span>MOISTURE <b>${m} %</b></span><span>WEIGHT <b>${(186.4 + heat * 2).toFixed(1)} kg</b></span><span>LID <b>CLOSED</b></span>`; }
  }
  raf = requestAnimationFrame(frame);
  const api = { finish, seek(sec) { audioT0 = null; t0 = performance.now() - sec * 1000; } };
  window.__proc = api;
  return api;
}
