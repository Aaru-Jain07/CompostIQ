// THE AD AT STREET LEVEL: a digital twin of the exact street where each photo was taken, built live from real data.
// Same approach as SuRaksha's Powai twin: OpenStreetMap buildings on their real footprints at their real heights (floors x 3.2 m),
// the real road network with lane paint, footpaths and black-and-yellow kerbs, satellite imagery on the ground, trees, rooftop
// water tanks, BEST bus shelters at the real bus stops - and the street alive: cars, kaali-peeli taxis, autos and BEST buses
// keeping left with a car-following model (they queue and show brake lights), people walking the footpaths.
//
// Raw WebGL2, no libraries: one program per material, instanced vehicles/people/trees, a few draw calls per frame.
// Data per stop: /data/streets/<slug>.json (baked with tools/bake_streets.py) or live from Overpass at the photo's position.
import { el } from './core.js';
import { loadInto, resolvePhoto } from './photos.js';

const D2R = Math.PI / 180, lerp = (a, b, u) => a + (b - a) * u, clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const ease = u => u < .5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
const sstep = u => u * u * (3 - 2 * u);
const hash = n => { const x = Math.sin(n * 12.9898 + 4.1414) * 43758.5453; return x - Math.floor(x); };
const RADIUS = 480;                                    // metres of city built around each spot
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const ROADW = { motorway: 22, trunk: 18, primary: 15, secondary: 12, tertiary: 9.5, unclassified: 7.5, residential: 6.5, service: 4.2, footway: 2.2, pedestrian: 4, path: 1.8 };
const DRIVE = { motorway: 1, trunk: 1, primary: 1, secondary: 1, tertiary: 1, unclassified: .6, residential: .45 };
const WALLS = ['#ece7dc', '#e4d8c0', '#d3d3cd', '#e9d2bc', '#cfc6b4', '#f1efe8', '#d9cdb9', '#c9ccc9', '#e8dcc8', '#d8d0c4'];
const hex = h => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];

// ---------------- data: baked file, else live Overpass (cached in the browser's Cache Storage) ----------------
const mPerLat = 110574, mPerLon = lat => 111320 * Math.cos(lat * D2R);
function compact(osm, lat0, lon0) {           // Overpass JSON -> local metres (x east, z south), same shape as the bake tool
  const kx = mPerLon(lat0), P = (la, lo) => [Math.round((lo - lon0) * kx * 10) / 10, Math.round(-(la - lat0) * mPerLat * 10) / 10];
  const out = { origin: { lat: lat0, lon: lon0 }, roads: [], buildings: [], points: [] };
  for (const e of osm.elements || []) {
    const t = e.tags || {};
    if (e.type === 'way' && e.geometry) {
      const p = e.geometry.map(g => P(g.lat, g.lon));
      if (t.building) { const lv = parseFloat(t['building:levels']), hh = parseFloat(t.height);
        out.buildings.push({ id: e.id, h: isFinite(hh) ? hh : isFinite(lv) ? lv * 3.2 : 6 + Math.floor(hash(e.id) * 7) * 3.2, p }); }
      else if (t.highway) out.roads.push({ id: e.id, k: t.highway, l: t.lanes ? parseInt(t.lanes, 10) : 0, o: t.oneway === 'yes' ? 1 : 0, p });
    } else if (e.type === 'node') out.points.push({ k: t.highway || t.natural || t.amenity, p: P(e.lat, e.lon) });
  }
  return out;
}
// ---- OpenFreeMap vector tiles (OpenStreetMap, served from a fast CDN with CORS): the primary live source ----
function readPbf(buf) {           // a minimal protobuf reader for Mapbox Vector Tiles
  const u8 = new Uint8Array(buf); let pos = 0;
  const varint = () => { let r = 0, s = 0, b; do { b = u8[pos++]; r += (b & 0x7f) * 2 ** s; s += 7; } while (b & 0x80); return r; };
  const skip = w => { if (w === 0) varint(); else if (w === 1) pos += 8; else if (w === 2) pos += varint(); else if (w === 5) pos += 4; };
  const msg = (end, fn) => { while (pos < end) { const t = varint(), f = Math.floor(t / 8), w = t & 7; fn(f, w); } };
  const str = () => { const l = varint(), v = new TextDecoder().decode(u8.subarray(pos, pos + l)); pos += l; return v; };
  const packed = () => { const l = varint(), e = pos + l, o = []; while (pos < e) o.push(varint()); return o; };
  const layers = {};
  msg(u8.length, (f, w) => {
    if (f !== 3) return skip(w);
    const end = pos + varint() ; const L = { name: '', keys: [], vals: [], feats: [], extent: 4096 };
    // read twice-safe: features reference keys/values that may come after them, so collect raw then resolve
    msg(end, (g, w2) => {
      if (g === 1) L.name = str();
      else if (g === 3) L.keys.push(str());
      else if (g === 4) { const e2 = pos + varint(); let v = null; msg(e2, (h, w3) => { if (h === 1) v = str(); else if (h === 2) { v = new DataView(buf, pos, 4).getFloat32(0, true); pos += 4; } else if (h === 3) { v = new DataView(buf, pos, 8).getFloat64(0, true); pos += 8; } else if (h === 4 || h === 5) v = varint(); else if (h === 6) { const z = varint(); v = z % 2 ? -(z + 1) / 2 : z / 2; } else if (h === 7) v = !!varint(); else skip(w3); }); L.vals.push(v); }
      else if (g === 5) L.extent = varint();
      else if (g === 2) { const e2 = pos + varint(); const F = { tags: [], type: 0, geom: [] }; msg(e2, (h, w3) => { if (h === 2) F.tags = packed(); else if (h === 3) F.type = varint(); else if (h === 4) F.geom = packed(); else skip(w3); }); L.feats.push(F); }
      else skip(w2);
    });
    layers[L.name] = L;
  });
  return layers;
}
function rings(geom) {           // decode MVT geometry commands into rings / lines in tile units
  const out = []; let x = 0, y = 0, cur = null;
  for (let i = 0; i < geom.length;) {
    const c = geom[i++], id = c & 7, n = c >> 3;
    if (id === 7) { if (cur && cur.length) cur.push(cur[0]); continue; }
    for (let k = 0; k < n; k++) { const dx = geom[i++], dy = geom[i++]; x += dx % 2 ? -(dx + 1) / 2 : dx / 2; y += dy % 2 ? -(dy + 1) / 2 : dy / 2;
      if (id === 1) { cur = [[x, y]]; out.push(cur); } else cur.push([x, y]); }
  }
  return out;
}
let tileUrl = null;
const OMT_ROAD = { motorway: 'motorway', trunk: 'trunk', primary: 'primary', secondary: 'secondary', tertiary: 'tertiary', minor: 'residential', service: 'service', path: 'footway' };
async function vectorTiles(lat, lon, ms = 6000) {
  const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), ms);
  try {
    if (!tileUrl) tileUrl = (await (await fetch('https://tiles.openfreemap.org/planet', { signal: ctl.signal })).json()).tiles[0];
    const z = 14, n = 2 ** z, kx = mPerLon(lat), R = RADIUS + 120;
    const tx = lo => (lo + 180) / 360 * n, ty = la => (1 - Math.log(Math.tan(la * D2R) + 1 / Math.cos(la * D2R)) / Math.PI) / 2 * n;
    const dLon = R / kx, dLat = R / mPerLat, xs = [Math.floor(tx(lon - dLon)), Math.floor(tx(lon + dLon))], ys = [Math.floor(ty(lat + dLat)), Math.floor(ty(lat - dLat))];
    const out = { origin: { lat, lon }, roads: [], buildings: [], points: [] };
    const toLocal = (X, Y) => { const lo = X / n * 360 - 180, la = Math.atan(Math.sinh(Math.PI * (1 - 2 * Y / n))) / D2R; return [Math.round((lo - lon) * kx * 10) / 10, Math.round(-(la - lat) * mPerLat * 10) / 10]; };
    const jobs = [];
    for (let X = xs[0]; X <= xs[1]; X++) for (let Y = ys[0]; Y <= ys[1]; Y++) jobs.push((async () => {
      const buf = await (await fetch(tileUrl.replace('{z}', z).replace('{x}', X).replace('{y}', Y), { signal: ctl.signal })).arrayBuffer();
      const L = readPbf(buf);
      const props = (lay, f) => { const o = {}; for (let i = 0; i < f.tags.length; i += 2) o[lay.keys[f.tags[i]]] = lay.vals[f.tags[i + 1]]; return o; };
      const b = L.building; if (b) b.feats.forEach((f, k) => { if (f.type !== 3) return; const pr = props(b, f);
        for (const r of rings(f.geom)) {
          let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]);
          if (a <= 0 || r.length < 4) continue;                                   // outer rings only (MVT: exterior = positive area; holes skipped)
          let cx = 0, cy = 0; r.forEach(q => { cx += q[0]; cy += q[1]; }); cx /= r.length; cy /= r.length;
          if (cx < 0 || cy < 0 || cx > b.extent || cy > b.extent) continue;       // each building once, from the tile that owns it
          const p = r.map(q => toLocal(X + q[0] / b.extent, Y + q[1] / b.extent)), id = X * 1e6 + Y * 1e3 + k + cx;
          const h = pr.render_height > 5.5 ? pr.render_height : 6 + Math.floor(hash(id) * 7) * 3.2;   // 5 m = height unknown in OSM
          out.buildings.push({ id, h, p });
        } });
      const t = L.transportation; if (t) t.feats.forEach(f => { if (f.type !== 2) return; const pr = props(t, f), k = OMT_ROAD[pr.class];
        if (!k || pr.brunnel === 'tunnel') return;
        for (const r of rings(f.geom)) { const keep = r.filter(q => q[0] > -64 && q[1] > -64 && q[0] < t.extent + 64 && q[1] < t.extent + 64); if (keep.length > 1) out.roads.push({ k, l: 0, o: pr.oneway === 1 ? 1 : 0, p: keep.map(q => toLocal(X + q[0] / t.extent, Y + q[1] / t.extent)) }); } });
      const poi = L.poi; if (poi) poi.feats.forEach(f => { const pr = props(poi, f); if (pr.subclass === 'bus_stop' && f.type === 1) for (const r of rings(f.geom)) out.points.push({ k: 'bus_stop', p: toLocal(X + r[0][0] / poi.extent, Y + r[0][1] / poi.extent) }); });
    })());
    await Promise.all(jobs);
    return out.buildings.length + out.roads.length > 10 ? out : null;
  } catch (e) { return null; } finally { clearTimeout(to); }
}
// ---- Overture Maps buildings (OpenStreetMap + Microsoft and Google ML footprints traced from satellite imagery):
// fills in the blocks OpenStreetMap hasn't mapped yet. Read straight from Overture's public PMTiles archive (HTTP range requests).
const PMT = 'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/2026-12-16.0/buildings.pmtiles';
const pmRange = async (o, l) => new Uint8Array(await (await fetch(PMT, { headers: { Range: `bytes=${o}-${o + l - 1}` } })).arrayBuffer());
const gunzip = async u => new Uint8Array(await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
let pmHead = null; const pmDirs = new Map();
function pmDir(u8) {
  let pos = 0; const v = () => { let r = 0, s = 0, b; do { b = u8[pos++]; r += (b & 0x7f) * 2 ** s; s += 7; } while (b & 0x80); return r; };
  const n = v(), E = []; let id = 0; for (let i = 0; i < n; i++) { id += v(); E.push({ id }); }
  for (const e of E) e.run = v(); for (const e of E) e.len = v();
  for (let i = 0; i < n; i++) { const x = v(); E[i].off = x === 0 && i > 0 ? E[i - 1].off + E[i - 1].len : x - 1; }
  return E;
}
function zxyId(z, x, y) {
  let acc = (4 ** z - 1) / 3, d = 0, s = 2 ** (z - 1); const xy = [x, y];
  while (s >= 1) { const rx = (xy[0] & s) > 0 ? 1 : 0, ry = (xy[1] & s) > 0 ? 1 : 0; d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) { if (rx === 1) { xy[0] = s - 1 - xy[0]; xy[1] = s - 1 - xy[1]; } const t = xy[0]; xy[0] = xy[1]; xy[1] = t; }
    if (s === 1) break; s /= 2; }
  return acc + d;
}
async function pmTile(z, x, y) {
  if (!pmHead) pmHead = (async () => { const h = await pmRange(0, 127), dv = new DataView(h.buffer), U = o => Number(dv.getBigUint64(o, true));
    return { root: [U(8), U(16)], leaf: U(40), data: U(56) }; })();
  const H = await pmHead, id = zxyId(z, x, y);
  const dirAt = (o, l) => { const k = o + ':' + l; if (!pmDirs.has(k)) pmDirs.set(k, pmRange(o, l).then(gunzip).then(pmDir)); return pmDirs.get(k); };
  let o = H.root[0], l = H.root[1];
  for (let depth = 0; depth < 4; depth++) {
    const E = await dirAt(o, l); let lo = 0, hi = E.length - 1, e = null;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (E[m].id <= id) { e = E[m]; lo = m + 1; } else hi = m - 1; }
    if (!e) return null;
    if (e.run === 0) { o = H.leaf + e.off; l = e.len; continue; }
    if (id - e.id >= e.run) return null;
    return gunzip(await pmRange(H.data + e.off, e.len));
  }
  return null;
}
async function overtureBuildings(lat, lon, ms = 20000) {
  const work = (async () => {
    const z = 14, n = 2 ** z, kx = mPerLon(lat), R = RADIUS + 60;
    const tx = lo => (lo + 180) / 360 * n, ty = la => (1 - Math.log(Math.tan(la * D2R) + 1 / Math.cos(la * D2R)) / Math.PI) / 2 * n;
    const dLon = R / kx, dLat = R / mPerLat, xs = [Math.floor(tx(lon - dLon)), Math.floor(tx(lon + dLon))], ys = [Math.floor(ty(lat + dLat)), Math.floor(ty(lat - dLat))];
    const toLocal = (X, Y) => { const lo = X / n * 360 - 180, la = Math.atan(Math.sinh(Math.PI * (1 - 2 * Y / n))) / D2R; return [Math.round((lo - lon) * kx * 10) / 10, Math.round(-(la - lat) * mPerLat * 10) / 10]; };
    const out = [], jobs = [];
    for (let X = xs[0]; X <= xs[1]; X++) for (let Y = ys[0]; Y <= ys[1]; Y++) jobs.push((async () => {
      // through our server (CDN-cached), which reads Overture's PMTiles archive; direct range reads from India are too slow
      const r = await fetch(`/api/public/ovtile/${z}/${X}/${Y}`); if (!r.ok) return; const buf = await r.arrayBuffer(); if (!buf.byteLength) return;
      const L = readPbf(buf).building; if (!L) return;
      L.feats.forEach((f, k) => { if (f.type !== 3) return; const pr = {}; for (let i = 0; i < f.tags.length; i += 2) pr[L.keys[f.tags[i]]] = L.vals[f.tags[i + 1]];
        if (/openstreetmap/i.test(pr['@geometry_source'] || '') || pr.is_underground) return;      // OSM ones are already drawn
        for (const r of rings(f.geom)) {
          let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]);
          if (a <= 0 || r.length < 4) continue;
          let cx = 0, cy = 0; r.forEach(q => { cx += q[0]; cy += q[1]; }); cx /= r.length; cy /= r.length;
          if (cx < 0 || cy < 0 || cx > L.extent || cy > L.extent) continue;
          const p = r.map(q => toLocal(X + q[0] / L.extent, Y + q[1] / L.extent)); if (Math.hypot(p[0][0], p[0][1]) > RADIUS + 40) continue;
          const id = X * 7e5 + Y * 3e3 + k + cx * .01;
          // ML footprints carry no height: Mumbai's mix of 1-3 storey chawls/slum roofs and mid-rise blocks, by footprint size
          let area = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) area += (p[j][0] - p[i][0]) * (p[j][1] + p[i][1]); area = Math.abs(area / 2);
          const fl = pr.num_floors || (area < 60 ? 1 + Math.floor(hash(id) * 2) : area < 250 ? 2 + Math.floor(hash(id) * 3) : 4 + Math.floor(hash(id) * 6));
          out.push({ id, h: pr.height || fl * 3.2, p, ml: 1 });
        }
      });
    })().catch(() => {}));
    await Promise.all(jobs);
    return out;
  })();
  return Promise.race([work, new Promise(r => setTimeout(() => r(null), ms))]);
}
async function overpass(lat, lon, ms = 9000) {
  const a = `(around:${RADIUS + 120},${lat.toFixed(5)},${lon.toFixed(5)})`;
  const q = `[out:json][timeout:25];(way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|service|footway|pedestrian)$"]${a};way["building"]${a};node["highway"~"^(crossing|traffic_signals|bus_stop)$"]${a};node["natural"="tree"]${a};);out body geom;`;
  const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), ms);
  try {
    for (const base of OVERPASS) {
      const url = base + '?data=' + encodeURIComponent(q);
      try {
        const cache = window.caches ? await caches.open('ciq-streets-v1') : null, hit = cache && await cache.match(url);
        if (hit) return await hit.json();
        const r = await fetch(url, { signal: ctl.signal });
        if (!r.ok) continue;
        if (cache) cache.put(url, r.clone()).catch(() => {});
        return await r.json();
      } catch (e) { if (ctl.signal.aborted) return null; }
    }
    return null;
  } finally { clearTimeout(to); }
}
const dist = (a, b) => Math.hypot((a.lon - b.lon) * mPerLon(a.lat), (a.lat - b.lat) * mPerLat);
function reorigin(d, lat, lon) {             // shift baked data so (lat, lon) is the origin
  const dx = (lon - d.origin.lon) * mPerLon(d.origin.lat), dz = -(lat - d.origin.lat) * mPerLat, mv = q => [q[0] - dx, q[1] - dz];
  return { origin: { lat, lon }, roads: d.roads.map(r => ({ ...r, p: r.p.map(mv) })), buildings: d.buildings.map(b => ({ ...b, p: b.p.map(mv) })), points: d.points.map(q => ({ ...q, p: mv(q.p) })) };
}
async function streetData(slug, spot, place) {
  let baked = null;
  try { const r = await fetch(`/data/streets/${slug}.json`); if (r.ok) baked = await r.json(); } catch (e) {}
  if (baked && dist(baked.origin, spot) < 260) return reorigin(baked, spot.lat, spot.lon);
  const vt = await vectorTiles(spot.lat, spot.lon);
  if (vt) return vt;
  const live = await overpass(spot.lat, spot.lon, 6000);
  if (live && live.elements && live.elements.length > 20) return compact(live, spot.lat, spot.lon);
  if (baked) return { ...reorigin(baked, baked.origin.lat, baked.origin.lon), moved: true };   // couldn't reach live data: the baked place
  return null;
}

// ---------------- tiny math ----------------
const M = {
  persp(f, a, n, fa) { const t = 1 / Math.tan(f / 2), o = new Float32Array(16); o[0] = t / a; o[5] = t; o[10] = (fa + n) / (n - fa); o[11] = -1; o[14] = 2 * fa * n / (n - fa); return o; },
  look(e, c, u = [0, 1, 0]) {
    let zx = e[0] - c[0], zy = e[1] - c[1], zz = e[2] - c[2], l = Math.hypot(zx, zy, zz) || 1; zx /= l; zy /= l; zz /= l;
    let xx = u[1] * zz - u[2] * zy, xy = u[2] * zx - u[0] * zz, xz = u[0] * zy - u[1] * zx; l = Math.hypot(xx, xy, xz) || 1; xx /= l; xy /= l; xz /= l;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    return new Float32Array([xx, yx, zx, 0, xy, yy, zy, 0, xz, yz, zz, 0, -(xx * e[0] + xy * e[1] + xz * e[2]), -(yx * e[0] + yy * e[1] + yz * e[2]), -(zx * e[0] + zy * e[1] + zz * e[2]), 1]);
  },
  mul(a, b) { const o = new Float32Array(16); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + j] * b[i * 4 + k]; o[i * 4 + j] = s; } return o; },
  inv(m) { const o = new Float32Array(16), [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m;
    const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12,
      b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
    const d = 1 / (b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06);
    o[0] = (a11 * b11 - a12 * b10 + a13 * b09) * d; o[1] = (a02 * b10 - a01 * b11 - a03 * b09) * d; o[2] = (a31 * b05 - a32 * b04 + a33 * b03) * d; o[3] = (a22 * b04 - a21 * b05 - a23 * b03) * d;
    o[4] = (a12 * b08 - a10 * b11 - a13 * b07) * d; o[5] = (a00 * b11 - a02 * b08 + a03 * b07) * d; o[6] = (a32 * b02 - a30 * b05 - a33 * b01) * d; o[7] = (a20 * b05 - a22 * b02 + a23 * b01) * d;
    o[8] = (a10 * b10 - a11 * b08 + a13 * b06) * d; o[9] = (a01 * b08 - a00 * b10 - a03 * b06) * d; o[10] = (a30 * b04 - a31 * b02 + a33 * b00) * d; o[11] = (a21 * b02 - a20 * b04 - a23 * b00) * d;
    o[12] = (a11 * b07 - a10 * b09 - a12 * b06) * d; o[13] = (a00 * b09 - a01 * b07 + a02 * b06) * d; o[14] = (a31 * b01 - a30 * b03 - a32 * b00) * d; o[15] = (a20 * b03 - a21 * b01 + a22 * b00) * d; return o; },
};

// ---------------- shaders ----------------
const COMMON = `
uniform vec3 uCam, uSun, uHaze; uniform float uFog;
vec3 haze(vec3 c, vec3 w) { float d = length(w - uCam); float k = uFog * exp(-max(w.y, 0.0) * 0.006); return mix(c, uHaze, clamp(1.0 - exp(-d * k), 0.0, 1.0)); }
vec3 light(vec3 base, vec3 n) { float ndl = max(dot(n, uSun), 0.0); vec3 amb = mix(vec3(.30, .28, .25), vec3(.58, .64, .72), n.y * .5 + .5); return base * (amb * .72 + ndl * vec3(1.0, .93, .82) * .78); }
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }`;
const VS_MESH = `#version 300 es
in vec3 aP; in vec3 aN; in vec3 aC; in float aS; uniform mat4 uVP; uniform float uGrow;
out vec3 vW; out vec3 vN; out vec3 vC; out float vS;
void main() { vec3 p = aP; if (aS > 0.0) p.y *= uGrow; vW = p; vN = aN; vC = aC; vS = aS; gl_Position = uVP * vec4(p, 1.0); }`;
const FS_MESH = `#version 300 es
precision highp float; ${COMMON}
in vec3 vW; in vec3 vN; in vec3 vC; in float vS; out vec4 o;
void main() {
  vec3 n = normalize(vN), c = vC; float glass = 0.0;
  if (vS > 0.0 && abs(n.y) < .5) {                      // facade: floors, window bays, glazing, a darker ground floor (shops)
    float along = abs(n.x) > abs(n.z) ? vW.z : vW.x;
    float fy = vW.y / 3.2, bay = along / (2.6 + vS * 1.4); vec2 cell = vec2(floor(bay), floor(fy));
    float y = fract(fy), x = fract(bay), gnd = step(vW.y, 3.2);
    glass = step(.3, y) * step(y, .84) * step(.16, x) * step(x, .84) * (1.0 - gnd);
    c *= mix(.86, 1.0, smoothstep(0., .07, y) * (1. - smoothstep(.93, 1., y)));
    c *= .92 + .14 * vnoise(vW.xy * .35 + vS * 9.) - .1 * smoothstep(6., 0., vW.y);       // monsoon staining + grime near the ground
    c = mix(c, c * .5, gnd * .7);
    vec3 pane = mix(vec3(.15, .19, .22), vec3(.38, .44, .5), h21(cell + vS)); pane = mix(pane, vec3(.12, .1, .09), step(.78, h21(cell * 3.1 + vS)));   // open windows
    c = mix(c, pane, glass);
  } else if (vS > 0.0) c *= .74 + .12 * h21(floor(vW.xz / 2.5));
  vec3 col = light(c, n);
  if (glass > 0.0) { vec3 v = normalize(uCam - vW); float fr = pow(1.0 - max(dot(v, n), 0.0), 3.0); col = mix(col, vec3(.62, .72, .82), fr * .55 * glass); }
  o = vec4(haze(col, vW), 1.0);
}`;
const VS_ROAD = `#version 300 es
in vec3 aP; in vec2 aU; in float aK; uniform mat4 uVP; out vec3 vW; out vec2 vU; out float vK;
void main() { vW = aP; vU = aU; vK = aK; gl_Position = uVP * vec4(aP, 1.0); }`;
const FS_ROAD = `#version 300 es
precision highp float; ${COMMON}
in vec3 vW; in vec2 vU; in float vK; out vec4 o;
void main() {
  float k = floor(vK + .5), n = vnoise(vW.xz * 1.7) * .5 + vnoise(vW.xz * .13) * .5;
  vec3 c = vec3(.27, .27, .28) * (.84 + .3 * n);
  if (k < 1.5) {                                           // asphalt with lane paint
    float edge = (step(vU.x, .045) - step(vU.x, .02)) + (step(.955, vU.x) - step(.98, vU.x));
    float dash = step(abs(vU.x - .5), .012) * step(fract(vU.y / 9.0), .5) * (k < .5 ? 1.0 : .55);
    c = mix(c, vec3(.86, .85, .8) * (.85 + .15 * n), clamp(edge * (k < .5 ? 1.0 : 0.0) + dash, 0., 1.) * .85);
    c *= 1.0 - .25 * smoothstep(.12, 0., min(vU.x, 1. - vU.x));
  } else if (k < 2.5) c *= .92;
  else if (k < 4.5) { vec2 t = fract(vW.xz / vec2(.6, .3)); c = mix(vec3(.6, .56, .5), vec3(.5, .47, .42), step(.92, max(t.x, t.y))) * (.86 + .25 * n); if (k > 3.5) c *= .9; }
  else { c = mix(vec3(.08), vec3(.95, .78, .1), step(.5, fract(vU.y / 1.2))); }   // kerb: black and yellow
  o = vec4(haze(light(c, vec3(0, 1, 0)), vW), 1.0);
}`;
const VS_GROUND = `#version 300 es
in vec3 aP; in vec2 aU; uniform mat4 uVP; out vec3 vW; out vec2 vU;
void main() { vW = aP; vU = aU; gl_Position = uVP * vec4(aP, 1.0); }`;
const FS_GROUND = `#version 300 es
precision highp float; ${COMMON}
uniform sampler2D uTex; uniform float uHas; in vec3 vW; in vec2 vU; out vec4 o;
void main() {
  vec3 base = vec3(.36, .37, .3) * (.8 + .3 * vnoise(vW.xz * .02)) ;
  vec3 s = texture(uTex, vU).rgb; s = mix(vec3(dot(s, vec3(.3, .59, .11))), s, .85) * 1.05;
  float inside = uHas * step(0., vU.x) * step(vU.x, 1.) * step(0., vU.y) * step(vU.y, 1.);
  o = vec4(haze(light(mix(base, s, inside), vec3(0, 1, 0)) * 1.18, vW), 1.0);
}`;
const VS_INST = `#version 300 es
in vec3 aP; in vec3 aN; in vec3 aC; in float aE; in vec4 iA; in vec4 iB; uniform mat4 uVP; uniform float uWalk;
out vec3 vW; out vec3 vN; out vec3 vC; out float vE;
void main() {
  vec3 p = aP * iB.x, n = aN;
  if (uWalk > .5) {                          // a walk cycle in the vertex shader: legs swing from the hip, arms from the shoulder
    float s = sin(iB.y);
    if (aP.y < .86 && abs(aP.x) < .2) { float a = s * .45 * sign(aP.x) * iB.z; float dy = .84 - aP.y; p.z += sin(a) * dy * iB.x; p.y += (dy - cos(a) * dy) * iB.x; }
    if (abs(aP.x) > .22 && aP.y > .8) { float a = -s * .4 * sign(aP.x) * iB.z; float dy = 1.38 - aP.y; p.z += sin(a) * dy * iB.x; }
  }
  float cy = cos(iA.w), sy = sin(iA.w);
  vec3 w = vec3(cy * p.x + sy * p.z, p.y, -sy * p.x + cy * p.z) + iA.xyz;
  vN = vec3(cy * n.x + sy * n.z, n.y, -sy * n.x + cy * n.z); vW = w;
  vC = aC * (uWalk > 1.5 ? (.8 + .4 * iB.w) : 1.0); vE = aE;
  if (aE > 1.5) vE = 2.0 + iB.z;            // tail light: brighter when braking
  gl_Position = uVP * vec4(w, 1.0);
}`;
const FS_INST = `#version 300 es
precision highp float; ${COMMON}
in vec3 vW; in vec3 vN; in vec3 vC; in float vE; out vec4 o;
void main() {
  vec3 col = light(vC, normalize(vN));
  if (vE > .5 && vE < 1.5) col = vec3(1.0, .97, .85);
  if (vE > 1.5) col = vec3(.55, .02, .02) + vec3(.9, .1, .05) * (vE - 2.0);
  o = vec4(haze(col, vW), 1.0);
}`;
const VS_SKY = `#version 300 es
in vec2 aP; out vec2 vP; void main() { vP = aP; gl_Position = vec4(aP, .9999, 1.0); }`;
const FS_SKY = `#version 300 es
precision highp float; uniform mat4 uInv; uniform vec3 uSun, uHaze; uniform float uFog; in vec2 vP; out vec4 o;
void main() {
  vec4 a = uInv * vec4(vP, -1, 1), b = uInv * vec4(vP, 1, 1); vec3 d = normalize(b.xyz / b.w - a.xyz / a.w);
  float h = clamp(d.y, -.2, 1.0);
  vec3 sky = mix(uHaze, vec3(.36, .55, .78), pow(max(h, 0.0), .55));
  sky += vec3(1.0, .85, .6) * pow(max(dot(d, uSun), 0.0), 64.0) * .5 + vec3(1.0, .9, .7) * pow(max(dot(d, uSun), 0.0), 6.0) * .12;
  sky = mix(sky, uHaze, clamp(uFog * 60.0, 0.0, 1.0) * .8);
  o = vec4(sky, 1.0);
}`;

function program(gl, vs, fs) {
  const mk = (t, s) => { const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh); if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh)); return sh; };
  const p = gl.createProgram(); gl.attachShader(p, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); for (let i = 0; i < n; i++) { const nm = gl.getActiveUniform(p, i).name; u[nm] = gl.getUniformLocation(p, nm); }
  return { p, u, a: nm => gl.getAttribLocation(p, nm) };
}
function vao(gl, prog, data, layout, index) {      // layout: [[name, size], ...] interleaved floats
  const v = gl.createVertexArray(); gl.bindVertexArray(v);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  const stride = layout.reduce((s, l) => s + l[1], 0) * 4; let off = 0;
  for (const [nm, sz] of layout) { const loc = prog.a(nm); if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, sz, gl.FLOAT, false, stride, off); } off += sz * 4; }
  let ib = null; if (index) { ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW); }
  gl.bindVertexArray(null);
  return { v, b, ib, n: index ? index.length : data.length / (stride / 4), del() { gl.deleteVertexArray(v); gl.deleteBuffer(b); ib && gl.deleteBuffer(ib); } };
}

// ---------------- geometry ----------------
function earcut(pts) {                 // simple ear clipping for building footprints (no holes)
  const n = pts.length; if (n < 3) return [];
  let area = 0; for (let i = 0, j = n - 1; i < n; j = i++) area += (pts[j][0] - pts[i][0]) * (pts[j][1] + pts[i][1]);
  const idx = []; for (let i = 0; i < n; i++) idx.push(area < 0 ? i : n - 1 - i);   // make it counter-clockwise
  const tri = [], cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inside = (p, a, b, c) => cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;
  let guard = 0;
  while (idx.length > 3 && guard++ < 4000) {
    let cut = false;
    for (let i = 0; i < idx.length; i++) {
      const i0 = idx[(i + idx.length - 1) % idx.length], i1 = idx[i], i2 = idx[(i + 1) % idx.length], a = pts[i0], b = pts[i1], c = pts[i2];
      if (cross(a, b, c) <= 0) continue;
      let ok = true; for (const j of idx) if (j !== i0 && j !== i1 && j !== i2 && inside(pts[j], a, b, c)) { ok = false; break; }
      if (!ok) continue; tri.push(i0, i1, i2); idx.splice(i, 1); cut = true; break;
    }
    if (!cut) break;
  }
  if (idx.length === 3) tri.push(idx[0], idx[1], idx[2]);
  return tri;
}
function buildStatic(d, low) {          // buildings + roofs + rooftop tanks + bus shelters -> one mesh (10 floats / vertex)
  const V = [];
  const push = (x, y, z, nx, ny, nz, c, s) => V.push(x, y, z, nx, ny, nz, c[0], c[1], c[2], s);
  let ox = 0, oz = 0;                   // centre of the current solid: wall normals always point away from it
  const quad = (a, b, h0, h1, c, s) => { const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1; let nx = dz / l, nz = -dx / l;
    if (((a[0] + b[0]) / 2 - ox) * nx + ((a[1] + b[1]) / 2 - oz) * nz < 0) { nx = -nx; nz = -nz; }
    push(a[0], h0, a[1], nx, 0, nz, c, s); push(b[0], h0, b[1], nx, 0, nz, c, s); push(b[0], h1, b[1], nx, 0, nz, c, s);
    push(a[0], h0, a[1], nx, 0, nz, c, s); push(b[0], h1, b[1], nx, 0, nz, c, s); push(a[0], h1, a[1], nx, 0, nz, c, s); };
  const box = (x, z, w, dpt, h0, h1, c, s = 0) => { ox = x; oz = z; const p = [[x - w / 2, z - dpt / 2], [x + w / 2, z - dpt / 2], [x + w / 2, z + dpt / 2], [x - w / 2, z + dpt / 2]];
    for (let i = 0; i < 4; i++) quad(p[i], p[(i + 1) % 4], h0, h1, c, s);
    push(p[0][0], h1, p[0][1], 0, 1, 0, c, s); push(p[2][0], h1, p[2][1], 0, 1, 0, c, s); push(p[1][0], h1, p[1][1], 0, 1, 0, c, s);
    push(p[0][0], h1, p[0][1], 0, 1, 0, c, s); push(p[3][0], h1, p[3][1], 0, 1, 0, c, s); push(p[2][0], h1, p[2][1], 0, 1, 0, c, s); };
  const cyl = (x, z, r, h0, h1, c, seg = 10) => { ox = x; oz = z; for (let i = 0; i < seg; i++) { const a0 = i / seg * 6.283, a1 = (i + 1) / seg * 6.283;
    quad([x + Math.cos(a1) * r, z + Math.sin(a1) * r], [x + Math.cos(a0) * r, z + Math.sin(a0) * r], h0, h1, c, 0);
    push(x, h1, z, 0, 1, 0, c, 0); push(x + Math.cos(a0) * r, h1, z + Math.sin(a0) * r, 0, 1, 0, c, 0); push(x + Math.cos(a1) * r, h1, z + Math.sin(a1) * r, 0, 1, 0, c, 0); } };
  const tank = [.07, .07, .08], ac = [.78, .78, .76], red = hex('#b3261e'), steel = [.55, .56, .58];
  for (const b of d.buildings) {
    let p = b.p; if (p.length > 2 && p[0][0] === p[p.length - 1][0] && p[0][1] === p[p.length - 1][1]) p = p.slice(0, -1);
    if (p.length < 3) continue;
    let cx = 0, cz = 0; p.forEach(q => { cx += q[0]; cz += q[1]; }); cx /= p.length; cz /= p.length;
    if (Math.hypot(cx, cz) > RADIUS) continue;
    const h = Math.max(3.2, Math.min(b.h || 9, 160)), c = hex(WALLS[Math.floor(hash(b.id || cx * 7 + cz) * WALLS.length)]), s = .05 + hash((b.id || cx) + 7) * .95;
    let area = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) area += (p[j][0] - p[i][0]) * (p[j][1] + p[i][1]);
    ox = cx; oz = cz; for (let i = 0; i < p.length; i++) quad(p[i], p[(i + 1) % p.length], 0, h, c, s);
    const roofC = c.map(v => v * .8); for (const t of earcut(p)) push(p[t][0], h, p[t][1], 0, 1, 0, roofC, s);
    // rooftops: black Sintex water tanks, AC units, a stair room on taller blocks
    if (!low && h > 8 && Math.abs(area) > 120) {
      const r = hash((b.id || cx) + 3); if (r < .65) cyl(cx + (r - .3) * 4, cz + (hash((b.id || 0) + 5) - .5) * 4, .75, h * 1, h + 1.6, tank);
      if (r > .4) box(cx - 2.5, cz + 1.5, 1, .7, h, h + .7, ac);
      if (h > 18) box(cx + 1.5, cz - 1.5, 3, 3, h, h + 2.8, c.map(v => v * .9));
    }
  }
  // the Powai/Mumbai street furniture we have data for: BEST shelters at real bus stops
  for (const q of d.points || []) if (q.k === 'bus_stop' && Math.hypot(q.p[0], q.p[1]) < RADIUS) { box(q.p[0], q.p[1], 4.5, .15, 0, 2.6, steel); box(q.p[0], q.p[1] + .9, 4.8, 2, 2.6, 2.75, red); box(q.p[0] + 2.6, q.p[1], .15, .15, 0, 3.4, red); }
  return new Float32Array(V);
}
function ribbon(pts, w, y, kind, V, off = 0, tile = 1) {
  const hw = w / 2; let along = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1], len = Math.hypot(bx - ax, bz - az) || 1, tx = (bx - ax) / len, tz = (bz - az) / len, nx = -tz, nz = tx;
    const ex = tx * Math.min(hw * .5, 1), ez = tz * Math.min(hw * .5, 1), ox = nx * off, oz = nz * off;
    const A1 = [ax - ex + nx * hw + ox, y, az - ez + nz * hw + oz], A2 = [ax - ex - nx * hw + ox, y, az - ez - nz * hw + oz];
    const B1 = [bx + ex + nx * hw + ox, y, bz + ez + nz * hw + oz], B2 = [bx + ex - nx * hw + ox, y, bz + ez - nz * hw + oz];
    const v0 = along * tile, v1 = (along + len) * tile;
    V.push(...A1, 1, v0, kind, ...B1, 1, v1, kind, ...A2, 0, v0, kind, ...B2, 0, v1, kind, ...A2, 0, v0, kind, ...B1, 1, v1, kind);
    along += len;
  }
}
function buildRoads(d) {
  const V = [];
  const rs = d.roads.filter(r => ROADW[r.k] && r.p.some(q => Math.hypot(q[0], q[1]) < RADIUS + 60));
  const order = r => ({ footway: 0, path: 0, pedestrian: 1, service: 2, residential: 3, unclassified: 3 }[r.k] ?? 4);
  rs.sort((a, b) => order(a) - order(b));
  for (const r of rs) {
    const w = ROADW[r.k] * (r.l > 2 ? Math.min(1.6, r.l / 2) : 1), major = ['motorway', 'trunk', 'primary', 'secondary'].includes(r.k);
    const kind = r.k === 'footway' || r.k === 'path' ? 3 : r.k === 'pedestrian' ? 4 : r.k === 'service' ? 2 : major || r.k === 'tertiary' ? 0 : 1, y = .04 + order(r) * .012;
    if (major || r.k === 'tertiary') { ribbon(r.p, 2.6, y - .01, 4, V, w / 2 + 1.3); ribbon(r.p, 2.6, y - .01, 4, V, -w / 2 - 1.3);       // footpaths
      ribbon(r.p, .28, y + .02, 5, V, w / 2 + .14); ribbon(r.p, .28, y + .02, 5, V, -w / 2 - .14); }                                    // kerbs
    ribbon(r.p, w, y, kind, V);
  }
  return new Float32Array(V);
}
// ---------------- street kit models (our own glTF: body colours + head/tail light materials) ----------------
async function loadGlb(url) {
  const b = await (await fetch(url)).arrayBuffer(), dv = new DataView(b), jl = dv.getUint32(12, true);
  const g = JSON.parse(new TextDecoder().decode(new Uint8Array(b, 20, jl))), bin = 20 + jl + 8;
  const V = [], I = [];
  for (const pr of g.meshes[0].primitives) {
    const acc = k => { const a = g.accessors[k], bv = g.bufferViews[a.bufferView]; return a.componentType === 5126 ? new Float32Array(b, bin + bv.byteOffset, a.count * (a.type === 'VEC3' ? 3 : 1)) : new Uint16Array(b, bin + bv.byteOffset, a.count); };
    const P = acc(pr.attributes.POSITION), N = acc(pr.attributes.NORMAL), X = acc(pr.indices), m = g.materials[pr.material], c = m.pbrMetallicRoughness.baseColorFactor;
    const e = m.emissiveFactor ? (m.emissiveFactor[0] > .95 && m.emissiveFactor[1] > .8 ? 1 : 2) : 0, base = V.length / 10;
    for (let i = 0; i < P.length / 3; i++) V.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2], N[i * 3], N[i * 3 + 1], N[i * 3 + 2], c[0], c[1], c[2], e);
    for (const x of X) I.push(base + x);
  }
  return { V: new Float32Array(V), I: new Uint32Array(I) };
}
function treeMesh() {                  // trunk + a lumpy layered crown (rain tree / gulmohar silhouette)
  const V = [], I = [];
  const add = (cx, cy, cz, rx, ry, rz, col, seg = 8, rings = 5, lump = .18) => {
    const base = V.length / 10;
    for (let r = 0; r <= rings; r++) for (let s = 0; s <= seg; s++) {
      const th = r / rings * Math.PI, ph = s / seg * Math.PI * 2, nx = Math.sin(th) * Math.cos(ph), ny = Math.cos(th), nz = Math.sin(th) * Math.sin(ph);
      const k = 1 + lump * (hash(r * 31 + s * 7 + cx * 13) - .5) * 2;
      const sh = .82 + .3 * (ny * .5 + .5);
      V.push(cx + nx * rx * k, cy + ny * ry * k, cz + nz * rz * k, nx, ny, nz, col[0] * sh, col[1] * sh, col[2] * sh, 0);
    }
    for (let r = 0; r < rings; r++) for (let s = 0; s < seg; s++) { const a = base + r * (seg + 1) + s, b2 = a + seg + 1; I.push(a, b2, a + 1, a + 1, b2, b2 + 1); }
  };
  const bark = [.28, .22, .17];
  add(0, 2.2, 0, .22, 2.4, .22, bark, 6, 2, 0);
  add(0, 5.2, 0, 3.1, 1.6, 3.0, [.2, .38, .16]); add(1.4, 5.9, .6, 2.1, 1.3, 2.0, [.24, .43, .18]); add(-1.3, 5.7, -.7, 2.2, 1.4, 2.1, [.18, .34, .14]); add(.2, 6.6, -.2, 1.8, 1.1, 1.8, [.27, .46, .2]);
  return { V: new Float32Array(V), I: new Uint32Array(I) };
}

// ---------------- traffic + people on the real network ----------------
function chains(d) {                    // join OSM ways that meet end to end into long drivable runs
  const ways = d.roads.filter(r => DRIVE[r.k] && r.p.length > 1).map(r => ({ ...r, used: false }));
  const key = q => Math.round(q[0] / 3) + ',' + Math.round(q[1] / 3), ends = new Map();
  ways.forEach(w => { for (const q of [w.p[0], w.p[w.p.length - 1]]) { const k = key(q); if (!ends.has(k)) ends.set(k, []); ends.get(k).push(w); } });
  const dir = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]), angd = (a, b) => Math.abs(((a - b + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
  const out = [];
  for (const w of ways.sort((a, b) => DRIVE[b.k] - DRIVE[a.k])) {
    if (w.used) continue; w.used = true; let pts = w.p.slice();
    for (let side = 0; side < 2; side++) {
      for (let guard = 0; guard < 40; guard++) {
        const tail = pts[pts.length - 1], hd = dir(pts[pts.length - 2], tail);
        const cand = (ends.get(key(tail)) || []).filter(x => !x.used && x.k === w.k || !x.used && DRIVE[x.k] >= DRIVE[w.k] * .8);
        let best = null, bd = .8;
        for (const c of cand) { const fwd = key(c.p[0]) === key(tail), seq = fwd ? c.p : c.p.slice().reverse(); const a = angd(hd, dir(seq[0], seq[1])); if (a < bd) { bd = a; best = { c, seq }; } }
        if (!best) break; best.c.used = true; pts = pts.concat(best.seq.slice(1));
      }
      pts.reverse();
    }
    const R = resample(pts, 4); if (R && R.len > 140) out.push({ ...R, k: w.k, w: ROADW[w.k] * (w.l > 2 ? Math.min(1.6, w.l / 2) : 1), oneway: w.o });
  }
  return out.sort((a, b) => DRIVE[b.k] * b.len - DRIVE[a.k] * a.len).slice(0, 14);
}
function resample(raw, step) {
  if (raw.length < 2) return null; const pts = [raw[0]];
  for (let i = 1; i < raw.length; i++) { const [ax, az] = pts[pts.length - 1], [bx, bz] = raw[i], d = Math.hypot(bx - ax, bz - az);
    for (let s = step; s < d; s += step) pts.push([ax + (bx - ax) * s / d, az + (bz - az) * s / d]); pts.push([bx, bz]); }
  const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { pts, cum, len: cum[cum.length - 1] };
}
function along(R, s) {
  const L = R.len; s = ((s % L) + L) % L; let lo = 0, hi = R.cum.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (R.cum[m] <= s) lo = m; else hi = m; }
  const u = (s - R.cum[lo]) / Math.max(1e-6, R.cum[hi] - R.cum[lo]), A = R.pts[lo], B = R.pts[hi], dx = B[0] - A[0], dz = B[1] - A[1], dd = Math.hypot(dx, dz) || 1;
  return { x: lerp(A[0], B[0], u), z: lerp(A[1], B[1], u), tx: dx / dd, tz: dz / dd };
}
const KIND_MODELS = { car: ['car-white', 'car-silver', 'car-grey', 'car-red', 'car-blue', 'car-white', 'car-silver'], taxi: ['taxi'], auto: ['auto'], bus: ['bus'] };
const V0 = { car: 11, taxi: 9.5, auto: 8, bus: 7.5 }, LEN = { car: 4.6, taxi: 4.4, auto: 3, bus: 12.5 };

// ---------------- the stage ----------------
export const _debug = { vectorTiles, overtureBuildings };
export async function twinStage(root, shots, budget = 6000, { lowEnd = false } = {}) {
  if (!shots.length) return null;
  const canvas = el('canvas', { class: 'twin-c' });
  const gl = canvas.getContext('webgl2', { antialias: !lowEnd, powerPreference: 'high-performance', alpha: false });
  if (!gl) return null;
  const box = el('div', { class: 'geo tw', 'aria-hidden': 'true' }, canvas); root.prepend(box);
  let P;
  try { P = { mesh: program(gl, VS_MESH, FS_MESH), road: program(gl, VS_ROAD, FS_ROAD), ground: program(gl, VS_GROUND, FS_GROUND), inst: program(gl, VS_INST, FS_INST), sky: program(gl, VS_SKY, FS_SKY) }; }
  catch (e) { console.warn('[twin]', e); box.remove(); return null; }
  const skyV = vao(gl, P.sky, new Float32Array([-1, -1, 3, -1, -1, 3]), [['aP', 2]]);
  const dpr = Math.min(devicePixelRatio || 1, lowEnd ? 1 : 1.5); let scale = 1;
  const size = () => { const w = box.clientWidth || innerWidth, h = box.clientHeight || innerHeight; canvas.width = Math.round(w * dpr * scale); canvas.height = Math.round(h * dpr * scale); canvas.style.width = w + 'px'; canvas.style.height = h + 'px'; };
  size();

  // instanced kit, shared by every stop
  const kitNames = ['car-white', 'car-silver', 'car-grey', 'car-red', 'car-blue', 'taxi', 'auto', 'bus', 'person-a', 'person-b', 'person-c', 'person-d'];
  const kit = {};
  const INST_L = [['aP', 3], ['aN', 3], ['aC', 3], ['aE', 1]];
  const makeKit = (name, m, max) => {
    const v = vao(gl, P.inst, m.V, INST_L, m.I); gl.bindVertexArray(v.v);
    const ib = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, ib); const data = new Float32Array(max * 8); gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
    for (const [nm, off] of [['iA', 0], ['iB', 16]]) { const loc = P.inst.a(nm); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 32, off); gl.vertexAttribDivisor(loc, 1); }
    gl.bindVertexArray(null); kit[name] = { v, ib, data, max, n: 0 };
  };
  await Promise.all(kitNames.map(async n => { try { makeKit(n, await loadGlb(`/models/${n}.glb`), n.startsWith('person') ? 80 : 90); } catch (e) {} }));
  makeKit('tree', treeMesh(), 700);
  if (!kit['car-white']) { box.remove(); return null; }

  // ---------- per-stop scenes ----------
  const stops = shots.map(p => ({ p, lat: p.lat, lon: p.lon, geo: false, scene: null, loading: null, locked: false }));
  const resolved = shots.map((p, i) => resolvePhoto(p).then(r => { const st = stops[i]; if (r && r.geo && !st.locked) { st.lat = r.lat; st.lon = r.lon; st.geo = true; } return r; }));
  class Scene {
    constructor(d) {
      this.d = d; this.grow = 0;
      this.mesh = vao(gl, P.mesh, buildStatic(d, lowEnd), [['aP', 3], ['aN', 3], ['aC', 3], ['aS', 1]]);
      this.roads = vao(gl, P.road, buildRoads(d), [['aP', 3], ['aU', 2], ['aK', 1]]);
      const E = 2600; this.far = vao(gl, P.ground, new Float32Array([-E, -.06, -E, -1, -1, E, -.06, -E, -1, -1, E, -.06, E, -1, -1, -E, -.06, -E, -1, -1, E, -.06, E, -1, -1, -E, -.06, E, -1, -1]), [['aP', 3], ['aU', 2]]);
      this.groundTex(); this.chains = chains(d); this.populate();
      this.extra = null; this.growX = 0;
      overtureBuildings(d.origin.lat, d.origin.lon).then(bs => { if (this.dead || !bs || !bs.length) return;
        // only footprints that don't overlap an OSM building (bbox test on a 20 m grid)
        const grid = new Map(), cell = q => Math.floor(q[0] / 20) + ',' + Math.floor(q[1] / 20);
        for (const b of d.buildings) { let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9; b.p.forEach(q => { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); z0 = Math.min(z0, q[1]); z1 = Math.max(z1, q[1]); });
          for (let gx = Math.floor(x0 / 20); gx <= Math.floor(x1 / 20); gx++) for (let gz = Math.floor(z0 / 20); gz <= Math.floor(z1 / 20); gz++) { const k = gx + ',' + gz; if (!grid.has(k)) grid.set(k, []); grid.get(k).push([x0, z0, x1, z1]); } }
        const fresh = bs.filter(b => { let cx = 0, cz = 0; b.p.forEach(q => { cx += q[0]; cz += q[1]; }); cx /= b.p.length; cz /= b.p.length;
          return !(grid.get(cell([cx, cz])) || []).some(r => cx > r[0] && cx < r[2] && cz > r[1] && cz < r[3]); });
        if (fresh.length) this.extra = vao(gl, P.mesh, buildStatic({ buildings: fresh, points: [] }, lowEnd), [['aP', 3], ['aN', 3], ['aC', 3], ['aS', 1]]);
      });
      // where to stand: the drivable run closest to the spot, and its direction there
      let best = null; for (const R of this.chains) for (let k = 0; k < R.pts.length; k += 2) { const dd = Math.hypot(R.pts[k][0], R.pts[k][1]); if (!best || dd < best.d) best = { d: dd, R, s: R.cum[k] }; }
      this.anchor = best && best.d < 160 ? best : null;
      if (this.anchor) {                 // keep the camera's path along the street clear of tree crowns
        const { R, s } = this.anchor, d0 = s > 80 ? 1 : -1, eyes = [];
        for (let k = 0; k <= 12; k++) { const q = along(R, s - d0 * (90 - 60 * k / 12)); eyes.push([q.x, q.z]); }
        this.trees = this.trees.filter(t => eyes.every(e => Math.hypot(t[0] - e[0], t[1] - e[1]) > 9 * t[2]));
      }
    }
    groundTex() {                       // Esri World Imagery z18 around the spot, stitched into one texture
      const { lat, lon } = this.d.origin, z = 18, n = 2 ** z, N = lowEnd ? 5 : 7;
      const fx = (lon + 180) / 360 * n, fy = (1 - Math.log(Math.tan(lat * D2R) + 1 / Math.cos(lat * D2R)) / Math.PI) / 2 * n;
      const x0 = Math.floor(fx) - (N >> 1), y0 = Math.floor(fy) - (N >> 1);
      const lonOf = x => x / n * 360 - 180, latOf = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) / D2R;
      const X = x => (lonOf(x) - lon) * mPerLon(lat), Z = y => -(latOf(y) - lat) * mPerLat;
      const xa = X(x0), xb = X(x0 + N), za = Z(y0), zb = Z(y0 + N);
      this.ground = vao(gl, P.ground, new Float32Array([xa, 0, za, 0, 0, xb, 0, za, 1, 0, xb, 0, zb, 1, 1, xa, 0, za, 0, 0, xb, 0, zb, 1, 1, xa, 0, zb, 0, 1]), [['aP', 3], ['aU', 2]]);
      this.tex = gl.createTexture(); this.hasTex = 0;
      const cv = document.createElement('canvas'); cv.width = cv.height = N * 256; const cx = cv.getContext('2d'); let left = N * N, got = 0;
      const done = () => { if (--left === 0 && got >= N * N * .6) this.upload(cv); };      // only show imagery if most tiles arrived
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        const im = new Image(); im.crossOrigin = 'anonymous';
        im.onload = () => { cx.drawImage(im, i * 256, j * 256); got++; done(); };
        im.onerror = done;
        im.src = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y0 + j}/${x0 + i}`;
      }
    }
    upload(cv) { if (this.dead) return; try { gl.bindTexture(gl.TEXTURE_2D, this.tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv); gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const af = gl.getExtension('EXT_texture_filter_anisotropic'); if (af) gl.texParameterf(gl.TEXTURE_2D, af.TEXTURE_MAX_ANISOTROPY_EXT, 8); this.hasTex = 1; } catch (e) { /* tiles without CORS: plain ground */ } }
    populate() {
      const cars = [], people = [], trees = [];
      const budgetV = lowEnd ? 70 : 140;
      for (const R of this.chains) {
        const per = DRIVE[R.k] > .9 ? 28 : 55, n = Math.min(Math.round(R.len / per), 40);
        for (let dirn of R.oneway ? [1] : [1, -1]) {
          const lane = []; for (let k = 0; k < n / (R.oneway ? 1 : 2); k++) {
            const r = hash(cars.length * 7.3 + R.len), kind = r < .42 ? 'car' : r < .6 ? 'taxi' : r < .88 ? 'auto' : 'bus';
            if (kind === 'bus' && R.w < 9) continue;
            const list = KIND_MODELS[kind], a = { kind, model: list[Math.floor(hash(cars.length + 3.1) * list.length)], R, dir: dirn, s: (k + hash(k * 2.7 + dirn)) * R.len / (n / 2 || 1), v: V0[kind] * .6, v0: V0[kind] * (.85 + .3 * hash(cars.length + .5)), brake: 0,
              off: R.oneway ? (hash(k) < .5 ? -1.8 : 1.8) : R.w / 4 + (kind === 'auto' ? R.w / 8 : 0), lane };
            lane.push(a); cars.push(a);
          }
        }
        // people on both footpaths of the bigger roads
        if (DRIVE[R.k] > .9 || R.k === 'tertiary') for (let k = 0; k < Math.min(R.len / 22, 26); k++) {
          const side = hash(k * 3.3 + R.len) < .5 ? 1 : -1;
          people.push({ model: 'person-' + 'abcd'[Math.floor(hash(k + R.len) * 4)], R, s: hash(k * 9.1 + R.len) * R.len, dir: hash(k * 4.4) < .5 ? 1 : -1, v: 1 + hash(k * 5.5) * .5, off: side * (R.w / 2 + 1.2 + hash(k) * .8), ph: hash(k) * 6, stop: hash(k * 7.7) < .12 });
        }
        // roadside trees, kept clear of junction spots
        for (let s = 10; s < R.len; s += 14 + 10 * hash(s)) for (const side of [1, -1]) if (hash(s * side + R.len) < .55) {
          const q = along(R, s), o = side * (R.w / 2 + 2.6); const x = q.x + q.tz * o, z = q.z - q.tx * o;
          if (Math.hypot(x, z) < RADIUS) trees.push([x, z, .75 + .55 * hash(s * 3 + side), hash(s + side) * 6.28, hash(s * 7)]);
        }
      }
      for (const q of this.d.points || []) if (q.k === 'tree' && trees.length < 650) trees.push([q.p[0], q.p[1], .8 + .5 * hash(q.p[0]), hash(q.p[1]) * 6.28, hash(q.p[0] + q.p[1])]);
      for (const q of this.d.points || []) if (q.k === 'bus_stop') for (let k = 0; k < 3; k++) people.push({ model: 'person-' + 'abcd'[k], fixed: [q.p[0] + (k - 1) * 1.2, q.p[1] + .6], yaw: hash(q.p[0] + k) * 6, ph: 0, v: 0 });
      this.cars = cars.slice(0, budgetV); this.people = people.slice(0, lowEnd ? 60 : 150); this.trees = trees.slice(0, lowEnd ? 260 : 650);
    }
    step(dt) {                         // car-following (IDM-lite): slow for the car ahead, queue, brake lights; keep left
      const lanes = new Set(this.cars.map(a => a.lane));
      for (const lane of lanes) {
        lane.sort((a, b) => a.s * a.dir - b.s * b.dir);
        for (let k = 0; k < lane.length; k++) {
          const a = lane[k], lead = lane[(k + 1) % lane.length];
          let gap = (lead.s - a.s) * a.dir; if (gap <= 0) gap += a.R.len; gap -= LEN[lead.kind];
          const sStar = 5 + a.v * 1.3, acc = 1.6 * (1 - Math.pow(a.v / a.v0, 4) - Math.pow(sStar / Math.max(gap, .5), 2));
          const v = clamp(a.v + acc * dt, 0, a.v0); a.brake = lerp(a.brake, acc < -.6 ? 1 : 0, .2); a.v = v; a.s += a.dir * v * dt;
        }
      }
      for (const p of this.people) if (!p.fixed && !p.stop) { p.s += p.dir * p.v * dt; p.ph += p.v / .83 * dt * 3.1416; }
    }
    pack() {
      for (const n in kit) kit[n].n = 0;
      const put = (name, x, y, z, yaw, sc, ph, br, tint) => { const k = kit[name]; if (!k || k.n >= k.max) return; const o = k.n++ * 8; k.data.set([x, y, z, yaw, sc, ph, br, tint], o); };
      for (const a of this.cars) { const q = along(a.R, a.s), tx = q.tx * a.dir, tz = q.tz * a.dir;
        // keep LEFT: the lane is to the left of the direction of travel (x east, z south => left = (tz, -tx))
        put(a.model, q.x + tz * a.off, 0, q.z - tx * a.off, Math.atan2(tx, tz), 1, 0, a.brake, 0); }
      for (const p of this.people) {
        if (p.fixed) { put(p.model, p.fixed[0], 0, p.fixed[1], p.yaw, 1, 0, 0, 0); continue; }
        const q = along(p.R, p.s), tx = q.tx * p.dir, tz = q.tz * p.dir; put(p.model, q.x + q.tz * p.off, 0, q.z - q.tx * p.off, Math.atan2(tx, tz), 1, p.ph, p.stop ? 0 : 1, 0);
      }
      for (const t of this.trees) put('tree', t[0], 0, t[1], t[3], t[2], 0, 0, t[4]);
      for (const n in kit) { const k = kit[n]; if (!k.n) continue; gl.bindBuffer(gl.ARRAY_BUFFER, k.ib); gl.bufferSubData(gl.ARRAY_BUFFER, 0, k.data, 0, k.n * 8); }
    }
    destroy() { this.dead = true; this.mesh.del(); this.extra && this.extra.del(); this.roads.del(); this.ground.del(); this.far.del(); gl.deleteTexture(this.tex); }
  }
  const sceneFor = i => {
    const st = stops[i];
    return st.loading || (st.loading = Promise.race([resolved[i], new Promise(r => setTimeout(r, 2500))]).then(() => { st.locked = true; }).then(() => streetData(st.p.slug, { lat: st.lat, lon: st.lon }, st.p.place)).then(d => {
      if (!d) return null; if (d.moved) { st.lat = d.origin.lat; st.lon = d.origin.lon; st.geo = false; }
      try { st.scene = new Scene(d); } catch (e) { console.warn('[twin] scene', e); st.scene = null; } return st.scene;
    }).catch(() => null));
  };
  // the first stop must be ready (within the budget) before the film starts
  const firstOk = await Promise.race([sceneFor(0), new Promise(r => setTimeout(() => r(null), budget))]);
  if (!firstOk) { box.remove(); return null; }
  sceneFor(1);

  // ---------- camera: aerial over the spot -> drop to the street -> slow dolly toward where the photo was taken ----------
  const SUN = (() => { const v = [-.45, .62, -.35], l = Math.hypot(...v); return v.map(x => x / l); })(), HAZE = [.74, .76, .74];
  const aerial = (S, i) => { const a = S && S.anchor ? along(S.anchor.R, S.anchor.s) : { tx: Math.cos(i), tz: Math.sin(i) };
    return { e: [-a.tx * 240 + a.tz * 60, 260, -a.tz * 240 - a.tx * 60], t: [0, 0, 0] }; };
  const street = (S, i, u) => {
    if (!S || !S.anchor) { const ang = i + u * .5; return { e: [Math.cos(ang) * 70, 22 - 6 * u, Math.sin(ang) * 70], t: [0, 6, 0] }; }
    const { R, s } = S.anchor, d0 = s > 80 ? 1 : -1, q = along(R, s - d0 * (85 - 50 * u)), dir = along(R, s);
    // eye just off the carriageway at first-floor-balcony height, looking down the street toward the spot
    const side = R.w / 2 + 2.5;
    return { e: [q.x + dir.tz * side * .25, lerp(14, 9, u), q.z - dir.tx * side * .25], t: [lerp(q.x + dir.tx * d0 * 60, 0, .55), 4, lerp(q.z + dir.tz * d0 * 60, 0, .55)] };
  };
  const mix = (A, B, u) => ({ e: A.e.map((v, k) => lerp(v, B.e[k], u)), t: A.t.map((v, k) => lerp(v, B.t[k], u)) });
  let cur = 0, fog = .0016, camNow = aerial(null, 0);
  const view = (i, u) => { const S = stops[i].scene; const A = aerial(S, i), B = street(S, i, 0);
    return u < .38 ? mix(A, B, sstep(u / .38)) : street(S, i, (u - .38) / .62); };

  // ---------- photo cards, glued to the exact spot ----------
  const layer = el('div', { class: 'pr-cards' }); box.append(layer);
  const cards = shots.map((p, i) => {
    const img = el('img', { alt: p.caption, decoding: 'async', draggable: 'false' }), where = el('small');
    const node = el('div', { class: 'gcard' }, el('div', { class: 'gframe' }, img, el('span', { class: 'gplace' }, '📍 ' + (p.place || 'Mumbai'), where),
      el('span', { class: 'gcap' }, el('b', { text: String(i + 1).padStart(2, '0') }), ' ' + p.caption)), el('i', { class: 'gstem' }), el('i', { class: 'gpin' }));
    const pin = el('div', { class: 'pr-pin' }, node); pin.style.display = 'none'; layer.append(pin);
    resolved[i].then(r => { const st = stops[i]; where.textContent = r && r.geo && st.geo ? `📷 photo taken here · ${st.lat.toFixed(4)}°N ${st.lon.toFixed(4)}°E` : `${(+st.lat).toFixed(4)}°N ${(+st.lon).toFixed(4)}°E`; });
    return { pin, node, img, p, state: null, loading: null };
  });
  const loadImg = k => { const c = cards[k]; if (c && !c.loading) c.loading = loadInto(c.img, c.p, null).then(r => { if (!r) c.node.classList.add('noimg'); return r; }); return c && c.loading; };
  loadImg(0); loadImg(1);
  const setCard = (k, st) => { const c = cards[k]; if (c.state === st) return; c.state = st; c.hh = c.ww = 0; c.pin.style.display = st ? '' : 'none'; c.node.className = 'gcard' + (st ? ' ' + st : ''); };

  // ---------- render loop (own rAF; the film only sets the camera target) ----------
  let VP = null, raf = 0, last = performance.now(), alive = true, shown = -1;
  const draw = () => {
    raf = requestAnimationFrame(draw);
    if (document.hidden) return;
    const now = performance.now(), dt = Math.min(.08, (now - last) / 1000); last = now;
    const S = stops[cur].scene; if (!S) return;
    S.grow = Math.min(1, S.grow + dt * 1.4);
    S.step(dt); S.pack();
    const W = canvas.width, H = canvas.height; gl.viewport(0, 0, W, H);
    const proj = M.persp(48 * D2R, W / H, 1.5, 6000), view_ = M.look(camNow.e, camNow.t); VP = M.mul(proj, view_);
    gl.clearColor(...HAZE, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST);
    const common = pr => { gl.useProgram(pr.p); const u = pr.u; u.uVP && gl.uniformMatrix4fv(u.uVP, false, VP); u.uCam && gl.uniform3fv(u.uCam, camNow.e); u.uSun && gl.uniform3fv(u.uSun, SUN); u.uHaze && gl.uniform3fv(u.uHaze, HAZE); u.uFog && gl.uniform1f(u.uFog, fog); };
    gl.depthMask(false); gl.disable(gl.CULL_FACE); common(P.sky); gl.uniformMatrix4fv(P.sky.u.uInv, false, M.inv(VP)); gl.bindVertexArray(skyV.v); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.depthMask(true);
    gl.disable(gl.DEPTH_TEST);           // ground + roads never hide anything: no depth fighting at any distance
    common(P.ground); gl.uniform1f(P.ground.u.uHas, 0); gl.bindVertexArray(S.far.v); gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.uniform1f(P.ground.u.uHas, S.hasTex); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, S.tex); gl.uniform1i(P.ground.u.uTex, 0); gl.bindVertexArray(S.ground.v); gl.drawArrays(gl.TRIANGLES, 0, 6);
    common(P.road); gl.bindVertexArray(S.roads.v); gl.drawArrays(gl.TRIANGLES, 0, S.roads.n);
    gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); common(P.mesh); gl.uniform1f(P.mesh.u.uGrow, sstep(S.grow)); gl.bindVertexArray(S.mesh.v); gl.drawArrays(gl.TRIANGLES, 0, S.mesh.n);
    if (S.extra) { S.growX = Math.min(1, S.growX + dt * .9); gl.uniform1f(P.mesh.u.uGrow, sstep(S.growX)); gl.bindVertexArray(S.extra.v); gl.drawArrays(gl.TRIANGLES, 0, S.extra.n); }
    common(P.inst);
    for (const n in kit) { const k = kit[n]; if (!k.n) continue; gl.uniform1f(P.inst.u.uWalk, n.startsWith('person') ? 1 : n === 'tree' ? 2 : 0); gl.bindVertexArray(k.v.v); gl.drawElementsInstanced(gl.TRIANGLES, k.v.n, gl.UNSIGNED_INT, 0, k.n); }
    gl.bindVertexArray(null);
    // cards: project the spot (8 m up) to the screen
    const cw = box.clientWidth, ch = box.clientHeight;
    cards.forEach(c => { if (!c.state) return; const x = VP[0] * 0 + VP[4] * 8 + VP[12], y = VP[5] * 8 + VP[13], w = VP[7] * 8 + VP[15];
      let px = w > 0 ? ((x / w) * .5 + .5) * cw : cw / 2, py = w > 0 ? (1 - ((y / w) * .5 + .5)) * ch : ch * .6;
      // keep the whole photo on screen: never above the top bar or past the sides (the stem still points at the spot)
      const hh = c.hh || (c.hh = c.node.offsetHeight || 0), ww = c.ww || (c.ww = c.node.offsetWidth || 0);
      py = clamp(py, hh + 70, ch - 40); px = clamp(px, ww / 2 + 16, cw - ww / 2 - 16);
      c.pin.style.visibility = ''; c.pin.style.transform = `translate3d(${px.toFixed(1)}px,${py.toFixed(1)}px,0)`; });
  };
  raf = requestAnimationFrame(draw);
  const onResize = () => size(); addEventListener('resize', onResize);

  // frame-time watchdog: lower resolution, then fewer cars/people
  let slow = 0, level = 0;
  const watch = ms => { if (ms > 34) slow++; else slow = Math.max(0, slow - .5);
    if (slow > 24 && level < 2) { level++; slow = 0; if (level === 1) { scale = .72; size(); } else stops.forEach(s => { if (s.scene) { s.scene.people.length = Math.min(s.scene.people.length, 40); s.scene.cars.length = Math.min(s.scene.cars.length, 50); } }); } };
  const setStop = i => { if (cur === i) return; const old = stops[cur]; cur = i; if (stops[i].scene) stops[i].scene.grow = Math.max(stops[i].scene.grow, .35);
    // keep only this stop + the next built
    stops.forEach((s, k) => { if (k !== i && k !== (i + 1) % stops.length && k !== (i + stops.length - 1) % stops.length && s.scene) { s.scene.destroy(); s.scene = null; s.loading = null; } }); };
  return {
    kind: 'geo',
    first: loadImg(0),
    destroy() { alive = false; cancelAnimationFrame(raf); removeEventListener('resize', onResize); stops.forEach(s => s.scene && s.scene.destroy()); const lose = gl.getExtension('WEBGL_lose_context'); lose && lose.loseContext(); box.remove(); },
    watch,
    layout() { size(); },
    sample(i, local, glide, loop) {
      const n = shots.length, prevI = i ? i - 1 : loop ? n - 1 : -1;
      sceneFor(i); sceneFor((i + 1) % n); loadImg(i); loadImg((i + 1) % n);
      if (local < glide && prevI >= 0) {
        // between streets: climb out into the haze, swap to the next street at the top, drop in
        const u = local / glide;
        if (u < .5 || !stops[i].scene) { if (stops[prevI].scene) setStop(prevI); const S = stops[prevI].scene, A = view(prevI, 1), up = sstep(Math.min(1, u * 2));
          camNow = { e: [A.e[0], lerp(A.e[1], 700, up), A.e[2]], t: [lerp(A.t[0], 0, up), lerp(A.t[1], 0, up), lerp(A.t[2], 0, up)] }; fog = lerp(.0016, .0075, up * up * up); }
        else { stops[i].locked = true; setStop(i); const S = stops[i].scene, A = aerial(S, i), dn = sstep((u - .5) * 2);
          camNow = { e: [A.e[0], lerp(700, A.e[1], dn), A.e[2]], t: A.t }; fog = lerp(.0075, .0016, 1 - (1 - dn) ** 3); }
      } else {
        stops[i].locked = true;
        if (!stops[i].scene) return;            // still loading: hold the last frame
        setStop(i); fog = .0016; camNow = view(i, prevI < 0 && local < glide ? 0 : (local - glide) / (1 - glide));
      }
      const landed = local >= glide * .86;
      cards.forEach((c, k) => setCard(k, k === i ? (landed ? 'on' : 'up') : ''));
      if (shown !== i) shown = i;
    },
    overview(u) {
      const S = stops[cur].scene, A = view(cur, 1); camNow = { e: [A.e[0], lerp(A.e[1], 520, sstep(u)), A.e[2]], t: A.t.map(v => lerp(v, 0, sstep(u))) }; fog = lerp(.0016, .006, u);
      cards.forEach((c, k) => setCard(k, ''));
    },
  };
}
