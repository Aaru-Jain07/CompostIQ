// GOD'S-EYE-VIEW over MUMBAI for the ad + hero. The camera starts above the city, dives onto each photo's real spot
// (sharp satellite imagery + real buildings standing at their real heights), the photo stands up there, a slow orbit
// while it's read, then a low arc to the next spot. Same film clock as the score, so every landing hits the beat.
//
// Built to not lag:
//  - every hop is inside Mumbai (1-10 km), so the camera never climbs to country scale and loads few tiles
//  - no terrain, no labels, pixel ratio 1, raster fade off, buildings only from zoom 14
//  - only the current + previous photo card exist in the compositor; earlier cards shrink to a 12 px pin
//  - jumpTo is skipped when the camera didn't move; frame-time watchdog drops quality if a device struggles
import { el } from './core.js';
import { makeMap, flight, lerpCam, ease, satelliteCityStyle, warmMumbai } from './geo3d.js';
import { attachLive } from './livemap.js';
import { photorealStage } from './photoreal.js';
import { twinStage } from './twin.js';
import { loadInto } from './photos.js';

const ORBIT = { center: [72.87, 19.07], zoom: 10.45, pitch: 48, bearing: -24 };     // the whole city: Colaba to Borivali, the harbour and the creek
const FINAL = { center: [72.86, 19.02], zoom: 11.4, pitch: 52, bearing: -30 };
const SAT = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
function tileXY(lon, lat, z) { const n = 2 ** z, x = Math.floor((lon + 180) / 360 * n), r = lat * Math.PI / 180, y = Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n); return [x, y]; }
const warmed = new Set();
function prefetch(p) {     // warm the HTTP cache with the satellite tiles around the next landing, so the dive is sharp
  if (!p || p.lat == null || warmed.has(p.slug)) return; warmed.add(p.slug);
  for (const z of [13, 14, 15]) { const [x, y] = tileXY(p.lon, p.lat, z); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) new Image().src = SAT(z, x + i, y + j); }
}

// is the real photoreal 3D city configured on this server (GOOGLE_MAPS_API_KEY)? then the ad flies through it
async function photorealOn() {
  try { const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 1500);
    const c = await (await fetch('/api/config', { signal: ctl.signal })).json(); clearTimeout(to); return !!c.photoreal3d; } catch (e) { return false; }
}

export async function geoStage(root, shots, budget = 4000) {
  if (!shots.length || !shots.some(p => p.lat != null)) return null;
  const lowEnd = (navigator.hardwareConcurrency || 4) <= 4 || matchMedia('(max-width:700px)').matches;
  if (await photorealOn()) {
    try { const pr = await photorealStage(root, shots, budget + 2500, { lowEnd }); if (pr) return pr; } catch (e) { /* fall back below */ }
  }
  // the street-level twin (SuRaksha-style): real OSM streets + buildings, satellite ground, traffic and people
  try { const tw = await twinStage(root, shots, budget + 2000, { lowEnd }); if (tw) return tw; } catch (e) { console.warn('[twin]', e); }
  const box = el('div', { class: 'geo', 'aria-hidden': 'true' });
  root.prepend(box);
  warmMumbai(); shots.slice(0, 4).forEach(prefetch);
  const map = await Promise.race([
    makeMap(box, { ...ORBIT, style: satelliteCityStyle({ dim: false, labels: true, roads: false }), terrain: false, loadTimeout: budget, maxDpr: 1 }),
    new Promise(r => setTimeout(() => r(null), budget + 600))]);
  if (!map) { box.remove(); return null; }
  const ML = window.maplibregl;
  // the city is live during the ad too: every unit's real reading, deposits as ripples, rain radar, weather and the IST clock
  const hudBox = el('div', { class: 'lv-adhud' }); box.appendChild(hudBox);
  const live = attachLive(map, { hud: hudBox, compact: true, labels: true });
  // the focus point sits at ~68% of the screen height so each photo stands up into the sky above its pin
  const pad = () => { try { map.setPadding({ top: Math.round((box.clientHeight || innerHeight) * .36), bottom: 0, left: 0, right: 0 }); } catch (e) {} };
  pad();
  // a stop per shot: shots without a location (e.g. close-ups) hold the city view and show their photo centred
  const stops = shots.map((p, i) => p.lat == null ? { ...ORBIT, bearing: ORBIT.bearing + i * 4 }
    : { center: [p.lon, p.lat], zoom: p.zoom || 15.6, pitch: p.pitch || 60, bearing: p.bearing ?? (i * 37 % 360) - 60 });
  const hold = (i, u) => ({ ...stops[i], zoom: stops[i].zoom + .25 * u, bearing: stops[i].bearing + 14 * u });

  const cards = shots.map((p, i) => {
    const img = el('img', { alt: p.caption, decoding: 'async', draggable: 'false' });
    const node = el('div', { class: 'gcard' }, el('div', { class: 'gframe' }, img,
      p.place ? el('span', { class: 'gplace' }, '📍 ' + p.place, el('small', { text: p.lat != null ? `${p.lat.toFixed(4)}°N ${p.lon.toFixed(4)}°E` : '' })) : null,
      el('span', { class: 'gcap' }, el('b', { text: String(i + 1).padStart(2, '0') }), ' ' + p.caption)), el('i', { class: 'gstem' }), el('i', { class: 'gpin' }));
    node.style.display = 'none';
    let mk = null;
    if (p.lat != null) mk = new ML.Marker({ element: node, anchor: 'bottom', pitchAlignment: 'viewport', rotationAlignment: 'viewport' }).setLngLat([p.lon, p.lat]).addTo(map);
    else { node.classList.add('free'); box.appendChild(node); }
    return { node, img, mk, p, state: null, loading: null };
  });
  const loadImg = k => { const c = cards[k]; if (c && !c.loading) c.loading = loadInto(c.img, c.p, null).then(r => { if (!r) c.node.classList.add('noimg'); return r; }); return c && c.loading; };
  loadImg(0); loadImg(1);
  // states: '' hidden, 'up' incoming (not yet landed), 'on' standing, 'seen' = just a small yellow pin on the ground
  const setCard = (k, st) => { const c = cards[k]; if (c.state === st) return; c.state = st;
    c.node.style.display = st === '' || (st === 'seen' && !c.mk) ? 'none' : '';
    c.node.className = 'gcard' + (c.mk ? '' : ' free') + (st ? ' ' + st : ''); };
  let last = '';
  const jump = cam => { const key = cam.center[0].toFixed(6) + cam.center[1].toFixed(6) + cam.zoom.toFixed(3) + cam.pitch.toFixed(2) + cam.bearing.toFixed(2); if (key === last) return; last = key; map.jumpTo(cam); };

  // frame-time watchdog: if this device can't hold ~40 fps, drop the 3D buildings first, then render at lower resolution
  let slow = 0, level = 0;
  const watch = dt => {
    if (dt > 34) slow++; else slow = Math.max(0, slow - .5);
    if (slow > 24 && level < 2) { level++; slow = 0;
      try { if (level === 1) map.setLayoutProperty('bld', 'visibility', 'none'); else map.setPixelRatio(.75); } catch (e) {} }
  };
  return {
    kind: 'geo',
    map,
    first: loadImg(0),
    destroy() { live.stop(); try { map.remove(); } catch (e) {} box.remove(); cards.forEach(c => c.node.remove()); },
    watch,
    layout() { map.resize(); pad(); },
    sample(i, local, glide, loop) {
      const n = shots.length, prevI = i ? i - 1 : loop ? n - 1 : -1;
      const from = prevI >= 0 ? hold(prevI, 1) : ORBIT;
      jump(local < glide ? flight(from, hold(i, 0), local / glide) : hold(i, ease((local - glide) / (1 - glide))));
      loadImg(i); loadImg((i + 1) % n);
      const landed = local >= glide * .86;
      cards.forEach((c, k) => setCard(k, k === i ? (landed ? 'on' : 'up') : (loop ? (k === prevI && !landed ? 'seen' : '') : k < i ? 'seen' : '')));
      if (local > glide * .5) prefetch(shots[(i + 1) % n]);
    },
    overview(u) {
      jump(lerpCam(hold(shots.length - 1, 1), FINAL, ease(Math.min(1, u))));
      cards.forEach((c, k) => setCard(k, 'seen'));
    },
  };
}
