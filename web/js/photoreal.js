// THE AD, PHOTOREAL: real Mumbai in 3D (Google Photorealistic 3D Tiles: every street, building, tree and water tank as
// photographed from the air), flown with the film clock. At each stop the camera dives to the spot where the real photo was
// TAKEN (its Commons camera position) and drops low over the street, where 3D cars, kaali-peeli taxis, autos, BEST buses and
// people move along the real road the routing engine returns for that spot (they keep left).
//
// The API key never reaches the browser: tiles load through /v1/3dtiles/* on our server, which adds it.
// CesiumJS (Apache-2.0) renders the tiles; it loads from jsDelivr only when the ad plays.
// Anything missing (no key, no WebGL2, slow network) -> this returns null and the free satellite map plays instead.
import { el } from './core.js';
import { loadInto, resolvePhoto } from './photos.js';

const VER = '1.124.0', BASE = `https://cdn.jsdelivr.net/npm/cesium@${VER}/Build/Cesium/`;
const D2R = Math.PI / 180, lerp = (a, b, u) => a + (b - a) * u;
const ease = u => u < .5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
const ang = (a, b, u) => a + ((((b - a + 540) % 360) + 360) % 360 - 180) * u;
const GROUND = -56;                                  // Mumbai ground as an ellipsoid height (geoid ~ -65 m + ~9 m), refined per stop
const ORBIT = { lon: 72.872, lat: 19.055, h: GROUND, heading: -24, pitch: -36, range: 31000 };   // Colaba to Borivali
const FINAL = { lon: 72.86, lat: 19.03, h: GROUND, heading: -30, pitch: -40, range: 17000 };

let cesiumP = null;
function loadCesium(ms) {
  if (window.Cesium) return Promise.resolve(window.Cesium);
  if (!cesiumP) cesiumP = new Promise((ok, no) => {
    window.CESIUM_BASE_URL = BASE;
    document.head.append(el('link', { rel: 'stylesheet', href: BASE + 'Widgets/widgets.css' }));
    const s = el('script', { src: BASE + 'Cesium.js', async: '' });
    s.onload = () => window.Cesium ? ok(window.Cesium) : no(new Error('no Cesium')); s.onerror = () => no(new Error('Cesium blocked'));
    document.head.append(s);
  });
  return Promise.race([cesiumP, new Promise((_, no) => setTimeout(() => no(new Error('Cesium slow')), ms))]);
}

// ---------- the street kit: vehicles + people on real roads ----------
const KIT = { car: ['car-white', 'car-silver', 'car-grey', 'car-red', 'car-blue', 'car-white'], taxi: ['taxi'], auto: ['auto'], bus: ['bus'], person: ['person-a', 'person-b', 'person-c', 'person-d'] };
const SPEED = { car: [8, 11.5], taxi: [7.5, 10], auto: [6, 8.5], bus: [6, 7.5], person: [1.1, 1.5] };
const LANE = { car: 1.9, taxi: 1.9, auto: 2.4, bus: 2.2 };
const pickKind = r => r < .42 ? 'car' : r < .62 ? 'taxi' : r < .88 ? 'auto' : 'bus';
const routeCache = (() => { try { return JSON.parse(localStorage.getItem('ciq_streets') || '{}'); } catch (e) { return {}; } })();
async function osrm(a, b) {
  const k = `${a[0].toFixed(4)},${a[1].toFixed(4)};${b[0].toFixed(4)},${b[1].toFixed(4)}`;
  if (routeCache[k]) return routeCache[k];
  const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 5000);
  try {
    const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${k}?overview=full&geometries=geojson`, { signal: ctl.signal });
    const c = (await r.json()).routes?.[0]?.geometry?.coordinates;
    if (c && c.length > 1) { routeCache[k] = c; try { localStorage.setItem('ciq_streets', JSON.stringify(routeCache)); } catch (e) {} }
    return c || null;
  } catch (e) { return null; } finally { clearTimeout(to); }
}
// lon/lat polyline -> metres in the stop's east-north frame, resampled every 6 m, kept within `keep` m of the spot
function toLocal(coords, lon0, lat0, keep = 950) {
  const kx = Math.cos(lat0 * D2R) * 111320, ky = 110540;
  const raw = coords.map(([x, y]) => [(x - lon0) * kx, (y - lat0) * ky]);
  const pts = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const [ax, ay] = pts[pts.length - 1], [bx, by] = raw[i], d = Math.hypot(bx - ax, by - ay);
    for (let s = 6; s < d; s += 6) pts.push([ax + (bx - ax) * s / d, ay + (by - ay) * s / d]);
    pts.push([bx, by]);
  }
  let a = pts.findIndex(p => Math.hypot(p[0], p[1]) < keep), b = pts.length - 1;
  while (b > a && Math.hypot(pts[b][0], pts[b][1]) > keep) b--;
  const out = a < 0 ? [] : pts.slice(a, b + 1);
  if (out.length < 12) return null;
  const cum = [0]; for (let i = 1; i < out.length; i++) cum.push(cum[i - 1] + Math.hypot(out[i][0] - out[i - 1][0], out[i][1] - out[i - 1][1]));
  return { pts: out, cum, len: cum[cum.length - 1], z: new Float32Array(out.length) };
}
function along(route, s) {          // position + heading at distance s (wraps)
  const L = route.len; s = ((s % L) + L) % L;
  let lo = 0, hi = route.cum.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (route.cum[m] <= s) lo = m; else hi = m; }
  const u = (s - route.cum[lo]) / Math.max(1e-6, route.cum[hi] - route.cum[lo]), A = route.pts[lo], B = route.pts[hi];
  const dx = B[0] - A[0], dy = B[1] - A[1], d = Math.hypot(dx, dy) || 1;
  return { x: lerp(A[0], B[0], u), y: lerp(A[1], B[1], u), z: lerp(route.z[lo], route.z[hi], u), tx: dx / d, ty: dy / d };
}

export async function photorealStage(root, shots, budget = 6000, { lowEnd = false } = {}) {
  if (!shots.length) return null;
  const C = await loadCesium(budget);
  const box = el('div', { class: 'geo pr', 'aria-hidden': 'true' }), credits = el('div', { class: 'pr-credits' });
  root.prepend(box); box.append(credits);
  let w;
  try {
    w = new C.CesiumWidget(box, {
      baseLayer: false, skyBox: false, creditContainer: credits, requestRenderMode: false, msaaSamples: lowEnd ? 1 : 4,
      useBrowserRecommendedResolution: true, contextOptions: { webgl: { powerPreference: 'high-performance', preserveDrawingBuffer: false } } });
  } catch (e) { box.remove(); return null; }
  const S = w.scene, cam = S.camera;
  S.globe.show = false;                                  // the photoreal tiles carry their own ground
  S.backgroundColor = C.Color.fromCssColorString('#0b1410');
  S.skyAtmosphere.show = true; S.fog.enabled = true; S.fog.density = 2.2e-4;
  if (S.postProcessStages && S.postProcessStages.fxaa) S.postProcessStages.fxaa.enabled = !lowEnd;
  S.screenSpaceCameraController.enableInputs = false;    // the film drives the camera
  w.resolutionScale = Math.min(1, 1.5 / (devicePixelRatio || 1));
  const fail = () => { try { w.destroy(); } catch (e) {} box.remove(); return null; };

  let tiles;
  try {
    tiles = await Promise.race([C.Cesium3DTileset.fromUrl(location.origin + '/v1/3dtiles/root.json', {
      showCreditsOnScreen: true, maximumScreenSpaceError: lowEnd ? 24 : 14, cacheBytes: 768 * 2 ** 20, maximumCacheOverflowBytes: 512 * 2 ** 20,
      dynamicScreenSpaceError: true, foveatedScreenSpaceError: true, preloadFlightDestinations: true }),
      new Promise((_, no) => setTimeout(() => no(new Error('tiles slow')), budget))]);
  } catch (e) { return fail(); }
  S.primitives.add(tiles);

  // camera: always looks AT a ground point from (heading, pitch, range) - every state is absolute, so seek/scrub never drifts
  const hpr = new C.HeadingPitchRange(), tgt = new C.Cartesian3();
  let lastKey = '';
  const apply = v => {
    const key = v.lon.toFixed(7) + v.lat.toFixed(7) + v.range.toFixed(2) + v.heading.toFixed(3) + v.pitch.toFixed(3);
    if (key === lastKey) return; lastKey = key;
    C.Cartesian3.fromDegrees(v.lon, v.lat, v.h, C.Ellipsoid.WGS84, tgt);
    hpr.heading = v.heading * D2R; hpr.pitch = v.pitch * D2R; hpr.range = v.range;
    cam.lookAt(tgt, hpr); cam.lookAtTransform(C.Matrix4.IDENTITY);
  };
  apply(ORBIT);
  // first sharp frame: wait (within the budget) for the city view to finish loading
  await Promise.race([new Promise(r => tiles.initialTilesLoaded.addEventListener(r)), new Promise(r => setTimeout(r, Math.min(3500, budget)))]);

  // ---------- stops: where each photo was TAKEN (geotagged on Commons), else the shot's place ----------
  const stops = shots.map((p, i) => ({ lon: p.lon, lat: p.lat, h: GROUND, heading: p.bearing ?? (i * 47 % 360) - 70, geo: false, locked: false, sampled: false, routes: null, routing: null }));
  const resolved = shots.map((p, i) => resolvePhoto(p).then(r => {
    const st = stops[i];
    if (r && r.geo && !st.locked) { st.lon = r.lon; st.lat = r.lat; st.geo = true; }
    return r;
  }));
  const ground = st => st.groundP || (st.groundP = (async () => {     // refine the ground height under a stop from the real mesh
    if (st.lon == null) return;
    try { const [c] = await S.sampleHeightMostDetailed([C.Cartographic.fromDegrees(st.lon, st.lat)]); if (c && isFinite(c.height) && Math.abs(c.height - GROUND) < 60) st.h = c.height; } catch (e) {}
  })());
  const view = (i, u) => {              // the hold: arrive high (~430 m), sink to street level (~165 m) while turning
    const st = stops[i];
    return { lon: st.lon, lat: st.lat, h: st.h, heading: st.heading + 24 * u, pitch: lerp(-34, -19, ease(u)), range: lerp(430, 165, ease(u)) };
  };
  const flight = (A, B, u) => {        // one smooth arc: climbs with the distance between the two spots, never to country scale
    const e = ease(u), kx = Math.cos(A.lat * D2R) * 111.3, dist = Math.hypot((B.lon - A.lon) * kx, (B.lat - A.lat) * 111) * 1000;
    const apex = Math.max(A.range, B.range, Math.min(16000, dist * .9)), base = lerp(Math.log(A.range), Math.log(B.range), e);
    const lift = Math.max(0, Math.log(apex) - Math.max(Math.log(A.range), Math.log(B.range))) * 4 * e * (1 - e);
    return { lon: lerp(A.lon, B.lon, e), lat: lerp(A.lat, B.lat, e), h: lerp(A.h, B.h, e), heading: ang(A.heading, B.heading, e),
      pitch: lerp(A.pitch, B.pitch, e) - 14 * 4 * e * (1 - e) * Math.min(1, lift), range: Math.exp(base + lift) };
  };

  // ---------- streets: real roads through each spot (OSRM over OpenStreetMap), heights from the photoreal mesh ----------
  const streets = st => st.routing || (st.routing = (async () => {
    await ground(st);
    const d = .0085, c = [st.lon, st.lat];
    const pairs = [[[c[0], c[1] + d], [c[0], c[1] - d]], [[c[0] - d, c[1]], [c[0] + d, c[1]]], [[c[0] - d * .7, c[1] + d * .7], [c[0] + d * .7, c[1] - d * .7]]];
    const lines = (await Promise.all(pairs.map(([a, b]) => osrm(a, b)))).filter(Boolean).map(g => toLocal(g, st.lon, st.lat)).filter(Boolean);
    // road heights: sample the mesh every ~24 m near the spot, reject roof/tree hits, smooth
    for (const R of lines) {
      const idx = []; R.pts.forEach((p, k) => { if (k % 4 === 0 && Math.hypot(p[0], p[1]) < 650) idx.push(k); });
      R.z.fill(0);
      try {
        const kx = Math.cos(st.lat * D2R) * 111320;
        const cs = await S.sampleHeightMostDetailed(idx.map(k => C.Cartographic.fromDegrees(st.lon + R.pts[k][0] / kx, st.lat + R.pts[k][1] / 110540)));
        const hs = cs.map(c => c && isFinite(c.height) ? c.height - st.h : null), ok = hs.filter(h => h != null).sort((a, b) => a - b);
        const med = ok.length ? ok[ok.length >> 1] : 0;
        const val = hs.map(h => h == null || Math.abs(h - med) > 5 ? med : h);
        for (let j = 0; j < idx.length; j++) { const k0 = idx[j], k1 = idx[j + 1] ?? R.pts.length; for (let k = k0; k < k1; k++) R.z[k] = lerp(val[j], val[j + 1] ?? val[j], (k - k0) / Math.max(1, k1 - k0)); }
        for (let k = 0; k < idx[0]; k++) R.z[k] = val[0] ?? med;
      } catch (e) {}
    }
    st.routes = lines; return lines;
  })());

  const glb = n => `/models/${n}.glb`;
  const scale = 1.15;                  // a touch over life size so they read from the drone height
  class Crowd {
    constructor(st) { this.st = st; this.agents = []; this.alive = true; this.build(); }
    async build() {
      const lines = await streets(this.st); if (!this.alive || !lines.length) return;
      this.frame = C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(this.st.lon, this.st.lat, this.st.h));
      const nV = lowEnd ? 10 : 18, nP = lowEnd ? 12 : 24;
      const add = async (kind, R, s, dir, off, speed) => {
        const list = KIT[kind], name = list[(Math.random() * list.length) | 0];
        try {
          const m = await C.Model.fromGltfAsync({ url: glb(name), scale, shadows: C.ShadowMode.DISABLED, minimumPixelSize: 0, show: false });
          if (!this.alive) { m.destroy(); return; }
          S.primitives.add(m); this.agents.push({ m, mm: new C.Matrix4(), kind, R, s, dir, off, speed, ph: Math.random() * 6 });
        } catch (e) {}
      };
      const jobs = [];
      for (let k = 0; k < nV; k++) {
        const R = lines[k % lines.length], kind = pickKind(Math.random()), [a, b] = SPEED[kind];
        // bunch traffic near the spot so it's in frame: start positions within ±300 m of the closest point
        const mid = R.cum[R.pts.reduce((bi, p, j) => Math.hypot(p[0], p[1]) < Math.hypot(R.pts[bi][0], R.pts[bi][1]) ? j : bi, 0)];
        jobs.push(add(kind, R, mid + (Math.random() - .5) * 600, k % 2 ? 1 : -1, LANE[kind] * (k % 4 < 2 ? 1 : 1.9), lerp(a, b, Math.random())));
      }
      for (let k = 0; k < nP; k++) {
        const R = lines[k % lines.length];
        const mid = R.cum[R.pts.reduce((bi, p, j) => Math.hypot(p[0], p[1]) < Math.hypot(R.pts[bi][0], R.pts[bi][1]) ? j : bi, 0)];
        jobs.push(add('person', R, mid + (Math.random() - .5) * 360, Math.random() < .5 ? 1 : -1, 6.5 + Math.random() * 1.5, lerp(1.1, 1.5, Math.random())));
      }
      await Promise.all(jobs);
    }
    tick(dt) {
      if (!this.frame) return;
      const M3 = C.Matrix3, M4 = C.Matrix4, rot = new M3(), loc = new M4(), t = new C.Cartesian3();
      for (const a of this.agents) {
        a.s += a.dir * a.speed * dt;
        const p = along(a.R, a.s), tx = p.tx * a.dir, ty = p.ty * a.dir;
        // keep LEFT: the lane (or the footpath) is on the left of the direction of travel
        const x = p.x - ty * a.off, y = p.y + tx * a.off;
        const bob = a.kind === 'person' ? Math.abs(Math.sin((a.ph += dt * 7.5))) * .05 : 0;
        M3.fromRotationZ(Math.atan2(ty, tx), rot); t.x = x; t.y = y; t.z = p.z + bob;
        M4.fromRotationTranslation(rot, t, loc);
        a.m.modelMatrix = M4.multiply(this.frame, loc, a.mm);
        a.m.show = true;
      }
    }
    destroy() { this.alive = false; this.agents.forEach(a => { S.primitives.remove(a.m); }); this.agents = []; }
  }
  const crowds = new Map();
  const crowdFor = i => { const st = stops[i]; if (st.lon == null) return null; if (!crowds.has(i)) crowds.set(i, new Crowd(st)); return crowds.get(i); };
  const prune = keep => { for (const [k, c] of crowds) if (!keep.includes(k)) { c.destroy(); crowds.delete(k); } };

  // ---------- photo cards: stand up out of the street at the photo's exact spot ----------
  const layer = el('div', { class: 'pr-cards' }); box.append(layer);
  const cards = shots.map((p, i) => {
    const img = el('img', { alt: p.caption, decoding: 'async', draggable: 'false' });
    const where = el('small');
    const node = el('div', { class: 'gcard' }, el('div', { class: 'gframe' }, img,
      el('span', { class: 'gplace' }, '📍 ' + (p.place || 'Mumbai'), where),
      el('span', { class: 'gcap' }, el('b', { text: String(i + 1).padStart(2, '0') }), ' ' + p.caption)), el('i', { class: 'gstem' }), el('i', { class: 'gpin' }));
    const pin = el('div', { class: 'pr-pin' }, node); pin.style.display = 'none'; layer.append(pin);
    resolved[i].then(r => { const st = stops[i]; where.textContent = r && r.geo ? `📷 photo taken here · ${r.lat.toFixed(4)}°N ${r.lon.toFixed(4)}°E` : `${st.lat.toFixed(4)}°N ${st.lon.toFixed(4)}°E`; });
    return { pin, node, img, p, state: null, loading: null };
  });
  const loadImg = k => { const c = cards[k]; if (c && !c.loading) c.loading = loadInto(c.img, c.p, null).then(r => { if (!r) c.node.classList.add('noimg'); return r; }); return c && c.loading; };
  loadImg(0); loadImg(1);
  const setCard = (k, st) => { const c = cards[k]; if (c.state === st) return; c.state = st; c.pin.style.display = st ? '' : 'none'; c.node.className = 'gcard' + (st ? ' ' + st : ''); };
  const scratch = new C.Cartesian3(), win = new C.Cartesian2();
  const toWin = (C.SceneTransforms.worldToWindowCoordinates || C.SceneTransforms.wgs84ToWindowCoordinates).bind(C.SceneTransforms);
  const placeCards = () => cards.forEach((c, k) => {
    if (!c.state) return; const st = stops[k];
    C.Cartesian3.fromDegrees(st.lon, st.lat, st.h + 2, C.Ellipsoid.WGS84, scratch);
    const r = toWin(S, scratch, win);
    if (!r) { c.pin.style.visibility = 'hidden'; return; }
    c.pin.style.visibility = ''; c.pin.style.transform = `translate3d(${r.x.toFixed(1)}px,${r.y.toFixed(1)}px,0)`;
  });

  // per-frame: move the crowds, keep the cards glued to their spots
  let lastT = performance.now();
  const onFrame = () => { const n = performance.now(), dt = Math.min(.1, (n - lastT) / 1000); lastT = n; crowds.forEach(c => c.tick(dt)); placeCards(); };
  S.preRender.addEventListener(onFrame);

  // frame-time watchdog: coarser tiles first, then lower resolution, then fewer people
  let slow = 0, level = 0;
  const watch = dt => {
    if (dt > 34) slow++; else slow = Math.max(0, slow - .5);
    if (slow > 24 && level < 3) { level++; slow = 0;
      if (level === 1) tiles.maximumScreenSpaceError = 28; else if (level === 2) w.resolutionScale = .7; else crowds.forEach(c => c.agents.filter(a => a.kind === 'person').forEach(a => { a.m.show = false; a.speed = 0; })); }
  };
  const holdEnd = i => view(i, 1);
  // prepare the first stops while the opening shot plays
  stops.slice(0, 2).forEach((st, i) => resolved[i].then(() => { ground(st); streets(st); }));
  return {
    kind: 'geo',
    first: loadImg(0),
    destroy() { S.preRender.removeEventListener(onFrame); prune([]); try { w.destroy(); } catch (e) {} box.remove(); },
    watch,
    layout() { try { w.resize(); } catch (e) {} },
    sample(i, local, glide, loop) {
      const n = shots.length, prevI = i ? i - 1 : loop ? n - 1 : -1, st = stops[i];
      if (st.lon == null) return;
      if (local < glide) { st.locked = true; apply(flight(prevI >= 0 ? holdEnd(prevI) : ORBIT, view(i, 0), local / glide)); }
      else apply(view(i, (local - glide) / (1 - glide)));
      loadImg(i); loadImg((i + 1) % n);
      // stage the next spot ahead of time (photo position, ground height, streets), keep crowds for this + next only
      const nx = stops[(i + 1) % n]; resolved[(i + 1) % n].then(() => { ground(nx); streets(nx); });
      crowdFor(i); if (local > glide) crowdFor((i + 1) % n); prune([i, (i + 1) % n]);
      const landed = local >= glide * .86;
      cards.forEach((c, k) => setCard(k, k === i ? (landed ? 'on' : 'up') : (loop ? (k === prevI && !landed ? 'seen' : '') : k < i ? 'seen' : '')));
    },
    overview(u) {
      apply(flight(holdEnd(shots.length - 1), FINAL, Math.min(1, u)));
      cards.forEach((c, k) => setCard(k, 'seen'));
      if (u > .5) prune([]);
    },
  };
}
