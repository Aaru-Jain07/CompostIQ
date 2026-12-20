// SCROLL 3D STORY over REAL Mumbai (satellite imagery + every OSM building extruded to its real height).
// One pinned map; scroll progress is the timeline. Each chapter is an ABSOLUTE scene (camera + layer weights) with a dwell,
// so the scene holds while its text is read. Data = the live demo world (societies, buyers, orders), refreshed every 20 s.
// Performance: capped pixel ratio, no terrain, layers hidden when unused, quantised paint updates, render loop stops when scrolling settles.
import { el, $, $$, api, RM } from './core.js';
import { makeMap, lerpCam, satelliteCityStyle, warmMumbai } from './geo3d.js';
import { attachLive } from './livemap.js';

const DUMPS = [{ name: 'Kanjurmarg landfill', lon: 72.9465, lat: 19.1315, tpd: 5900 }, { name: 'Deonar dumping ground', lon: 72.929, lat: 19.0665, tpd: 600 }];
const CH = [
  { cam: { center: [72.9, 19.08], zoom: 11.0, pitch: 40, bearing: -14 }, w: { dumps: 1, heat: 1 } },                 // 0 the problem
  { cam: { center: [72.905, 19.1197], zoom: 15.4, pitch: 62, bearing: -28 }, w: { socs: 1, ring: 1 } },                // 1 the pilot society
  { cam: { center: [72.905, 19.1197], zoom: 16.6, pitch: 66, bearing: 18 }, w: { wings: 1, links: 1, unit: .4 } },     // 2 sorted at the bin
  { cam: { center: [72.9052, 19.1195], zoom: 17.2, pitch: 68, bearing: 62 }, w: { unit: 1, wings: .3 } },              // 3 sensed + stirred
  { cam: { center: [72.9055, 19.1199], zoom: 16.9, pitch: 64, bearing: 110 }, w: { unit: .7, ready: 1 } },             // 4 ripened + approved
  { cam: { center: [72.91, 19.122], zoom: 13.6, pitch: 55, bearing: -40 }, w: { arcs: 1, buyers: 1, socs: .5 } },      // 5 sold nearby
  { cam: { center: [72.88, 19.1], zoom: 11.2, pitch: 46, bearing: -8 }, w: { cols: 1, socs: 1, buyers: .5, dumps: .4, heat: .35 } },   // 6 every society
];
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const q10 = v => Math.round(v * 10) / 10;
const sq = (lon, lat, m = 60) => { const dLat = m / 111320, dLon = m / (111320 * Math.cos(lat * Math.PI / 180)); return [[[lon - dLon, lat - dLat], [lon + dLon, lat - dLat], [lon + dLon, lat + dLat], [lon - dLon, lat + dLat], [lon - dLon, lat - dLat]]]; };
const fc = feats => ({ type: 'FeatureCollection', features: feats });
const pt = (lon, lat, props = {}) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: props });
const arc = (a, b, n = 24) => { const out = []; for (let i = 0; i <= n; i++) { const t = i / n; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t + Math.sin(Math.PI * t) * 0.004]); } return out; };

export async function initStory() {
  const sec = $('#story'); if (!sec) return;
  const stage = $('#storyMap'), steps = $$('#story .sch'), N = steps.length, hud = $('#storyHud');
  let data = await api('public/story').catch(() => null);
  let live = await api('public/live').catch(() => null);
  const map = RM ? null : await makeMap(stage, { ...CH[0].cam, style: satelliteCityStyle(), terrain: false, loadTimeout: 8000, maxDpr: 1 });
  if (!map) return fallback(stage, steps, data);
  sec.classList.add('gl');
  // live layer: real unit readings, deposits as ripples, rain radar, weather, simulated e-carts on real roads
  { const h = el('div', { class: 'lv-storyhud' }); stage.parentElement.appendChild(h); attachLive(map, { hud: h, labels: true }); }
  const pilot = () => (data && data.societies || []).find(s => s.pilot) || { lon: 72.905, lat: 19.1197, name: 'Pilot society' };
  const build = () => {
    const P = pilot(), socs = (data && data.societies) || [], buyers = (data && data.buyers) || [], orders = (data && data.orders) || [];
    const wings = ['A', 'B', 'C', 'D'].map((w, i) => ({ w, lon: P.lon + [-.0011, .0012, .0010, -.0012][i], lat: P.lat + [.0009, .0010, -.0010, -.0008][i] }));
    const t = live && live.latest ? live.latest.temp_c : 55;
    return {
      dumps: fc(DUMPS.map(d => pt(d.lon, d.lat, { n: d.name, tpd: d.tpd }))),
      socs: fc(socs.map(s => pt(s.lon, s.lat, { n: s.name, p: s.pilot ? 1 : 0 }))),
      cols: fc(socs.map(s => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates: sq(s.lon, s.lat, 130) }, properties: { kg: s.processed_kg || 0, p: s.pilot ? 1 : 0 } }))),
      wings: fc(wings.map(w => pt(w.lon, w.lat, { w: w.w }))),
      links: fc(wings.map(w => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: arc([w.lon, w.lat], [P.lon, P.lat], 10) }, properties: {} }))),
      unit: fc([{ type: 'Feature', geometry: { type: 'Polygon', coordinates: sq(P.lon, P.lat, 16) }, properties: { t } }]),
      ring: fc([pt(P.lon, P.lat)]),
      buyers: fc(buyers.map(b => pt(b.lon, b.lat, { n: b.name }))),
      arcs: fc(orders.filter(o => o.lat).map(o => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: arc([P.lon, P.lat], [o.lon, o.lat], 30) }, properties: { kg: o.kg } }))),
    };
  };
  let src = build();
  for (const k of Object.keys(src)) map.addSource(k, { type: 'geojson', data: src[k] });
  const hidden = { visibility: 'none' };
  map.addLayer({ id: 'heat', type: 'heatmap', source: 'dumps', layout: hidden, paint: { 'heatmap-weight': ['interpolate', ['linear'], ['get', 'tpd'], 0, .2, 6000, 1],
    'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 9, 40, 13, 120], 'heatmap-intensity': 1.4,
    'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(0,0,0,0)', .3, 'rgba(255,159,67,.35)', .7, 'rgba(255,90,60,.7)', 1, '#FF3B3B'], 'heatmap-opacity': 0 } });
  map.addLayer({ id: 'dumps', type: 'circle', source: 'dumps', layout: hidden, paint: { 'circle-radius': 10, 'circle-color': '#FF5A5F', 'circle-stroke-width': 5, 'circle-stroke-color': 'rgba(255,90,95,.3)', 'circle-opacity': 0, 'circle-stroke-opacity': 0 } });
  map.addLayer({ id: 'cols', type: 'fill-extrusion', source: 'cols', layout: hidden, paint: { 'fill-extrusion-color': ['case', ['==', ['get', 'p'], 1], '#D4FF5A', '#7CFF6B'], 'fill-extrusion-height': 0, 'fill-extrusion-opacity': 0 } });
  map.addLayer({ id: 'links', type: 'line', source: 'links', layout: { ...hidden, 'line-cap': 'round' }, paint: { 'line-color': '#FFB547', 'line-width': 3, 'line-dasharray': [1, 1.6], 'line-opacity': 0 } });
  map.addLayer({ id: 'arcs', type: 'line', source: 'arcs', layout: { ...hidden, 'line-cap': 'round' }, paint: { 'line-color': '#D4FF5A', 'line-width': ['interpolate', ['linear'], ['get', 'kg'], 0, 1.5, 30, 5], 'line-opacity': 0 } });
  map.addLayer({ id: 'unit', type: 'fill-extrusion', source: 'unit', layout: hidden, paint: { 'fill-extrusion-color': ['interpolate', ['linear'], ['get', 't'], 25, '#4FC3F7', 40, '#7CFF6B', 55, '#FFB547', 70, '#FF3B3B'],
    'fill-extrusion-height': 0, 'fill-extrusion-opacity': 0 } });
  map.addLayer({ id: 'ring', type: 'circle', source: 'ring', layout: hidden, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 14, 17, 60], 'circle-color': 'rgba(124,255,107,.08)', 'circle-stroke-color': '#7CFF6B', 'circle-stroke-width': 2.5, 'circle-opacity': 0, 'circle-stroke-opacity': 0 } });
  map.addLayer({ id: 'socs', type: 'circle', source: 'socs', layout: hidden, paint: { 'circle-radius': ['case', ['==', ['get', 'p'], 1], 9, 6], 'circle-color': '#7CFF6B', 'circle-stroke-width': 3, 'circle-stroke-color': 'rgba(124,255,107,.3)', 'circle-opacity': 0, 'circle-stroke-opacity': 0 } });
  map.addLayer({ id: 'wings', type: 'circle', source: 'wings', layout: hidden, paint: { 'circle-radius': 9, 'circle-color': '#FFB547', 'circle-stroke-width': 3, 'circle-stroke-color': '#040604', 'circle-opacity': 0, 'circle-stroke-opacity': 0 } });
  map.addLayer({ id: 'buyers', type: 'circle', source: 'buyers', layout: hidden, paint: { 'circle-radius': 8, 'circle-color': '#D4FF5A', 'circle-stroke-width': 4, 'circle-stroke-color': 'rgba(212,255,90,.3)', 'circle-opacity': 0, 'circle-stroke-opacity': 0 } });
  map.addLayer({ id: 'ready', type: 'circle', source: 'ring', layout: hidden, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 15, 30, 18, 110], 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#D4FF5A', 'circle-stroke-width': 4, 'circle-stroke-opacity': 0 } });

  const cache = {};
  const vis = (id, on) => { const k = id + ':v'; if (cache[k] === on) return; cache[k] = on; map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); };
  const paint = (id, prop, v) => { const k = id + prop; if (cache[k] === v) return; cache[k] = v; map.setPaintProperty(id, prop, v); };
  const imp = () => (data && data.impact) || { measured: {}, estimates: {} };
  const HUD = [
    () => 'Mumbai · ~6,500 t of waste a day · 72.6% of it wet · Kanjurmarg + Deonar',
    () => `${pilot().name} · ${pilot().area || 'Powai'} · the pilot CompostIQ unit`,
    () => 'Wing bins A–D · every deposit weighed by the load cell · plastic removed at the bin',
    () => live && live.latest ? `LIVE · core ${live.latest.temp_c} °C · moisture ${live.latest.moisture_pct}% · ${live.latest.weight_kg ?? '–'} kg in the drum` : 'Live drum readings',
    () => 'Inspected · approved by a second person · SHA-256 fingerprint on the passport',
    () => `${((data && data.orders) || []).length} recent orders · buyers within ~1–25 km · paid only when the gateway confirms`,
    () => `${(data && data.societies || []).length} societies · ${imp().measured.waste_processed_kg || 0} kg processed · ≈${imp().estimates.co2e_avoided_kg || 0} kg CO₂e avoided (estimate)`,
  ];
  let target = 0, cur = 0, active = -1, onScreen = false, raf = 0, last = 0;
  const readScroll = () => { const r = sec.getBoundingClientRect(), span = r.height - innerHeight; target = Math.min(1, Math.max(0, -r.top / Math.max(1, span))); };
  function frame(dt) {
    cur += (target - cur) * (1 - Math.exp(-Math.max(0, dt) * 8));
    if (Math.abs(target - cur) < .0004) cur = target;
    cur = Math.min(1, Math.max(0, cur));
    const x = cur * (N - 1), i = Math.max(0, Math.min(N - 2, Math.floor(x))), f = smooth(.3, .75, x - i);
    const A = CH[i], B = CH[i + 1];
    map.jumpTo(lerpCam(A.cam, B.cam, f));
    const w = k => q10((A.w[k] || 0) * (1 - f) + (B.w[k] || 0) * f);
    const fadeC = (id, k, extra = []) => { const v = w(k); vis(id, v > 0); paint(id, 'circle-opacity', v); paint(id, 'circle-stroke-opacity', v); extra.forEach(([p, m]) => paint(id, p, q10(v * m))); };
    const wh = w('heat'); vis('heat', wh > 0); paint('heat', 'heatmap-opacity', q10(wh * .9));
    fadeC('dumps', 'dumps'); fadeC('socs', 'socs'); fadeC('wings', 'wings'); fadeC('buyers', 'buyers');
    const wr = w('ring'); vis('ring', wr > 0); paint('ring', 'circle-opacity', wr); paint('ring', 'circle-stroke-opacity', wr);
    const wy = w('ready'); vis('ready', wy > 0); paint('ready', 'circle-stroke-opacity', wy);
    const wl = w('links'); vis('links', wl > 0); paint('links', 'line-opacity', wl);
    const wa = w('arcs'); vis('arcs', wa > 0); paint('arcs', 'line-opacity', q10(wa * .9));
    const wu = w('unit'); vis('unit', wu > 0); paint('unit', 'fill-extrusion-opacity', q10(wu * .95));
    if (cache.uH !== wu) { cache.uH = wu; map.setPaintProperty('unit', 'fill-extrusion-height', 22 * wu); }
    const wc = w('cols'); vis('cols', wc > 0); paint('cols', 'fill-extrusion-opacity', q10(wc * .85));
    if (cache.cH !== wc) { cache.cH = wc; map.setPaintProperty('cols', 'fill-extrusion-height', ['*', ['get', 'kg'], 1.4 * wc]); }
    const ch = Math.round(x);
    if (ch !== active) { active = ch; steps.forEach((s, k) => s.classList.toggle('on', k === ch)); $$('#storyDots i').forEach((d, k) => d.classList.toggle('on', k === ch)); hud.textContent = HUD[ch] ? HUD[ch]() : ''; }
    return cur !== target;
  }
  function loop(now) {
    raf = 0;
    if (!onScreen || document.hidden) return;
    const dt = Math.min(.05, Math.max(.001, (now - last) / 1000 || .016)); last = now;
    let more = false; try { more = frame(dt); } catch (e) { console.warn('[story]', e); }
    if (more) raf = requestAnimationFrame(loop);
  }
  const kick = () => { readScroll(); if (onScreen && !raf) { last = performance.now(); raf = requestAnimationFrame(loop); } };
  addEventListener('scroll', kick, { passive: true });
  addEventListener('resize', () => { map.resize(); kick(); });
  new IntersectionObserver(es => { onScreen = es[0].isIntersecting; kick(); }, { threshold: 0 }).observe(sec);
  $('#storyDots').replaceChildren(...steps.map(s => el('i', { title: s.querySelector('h3').textContent, onclick: () => s.scrollIntoView({ behavior: 'smooth', block: 'center' }) })));
  setInterval(async () => {
    if (!onScreen || document.hidden) return;
    const [d, l] = await Promise.all([api('public/story').catch(() => null), api('public/live').catch(() => null)]);
    if (d) data = d; if (l) live = l;
    src = build(); for (const k of Object.keys(src)) map.getSource(k).setData(src[k]);
    active = -1; kick(); if (!raf) raf = requestAnimationFrame(loop);
  }, 20000);
  readScroll(); frame(1);
}

// No WebGL / tiles blocked: a drawn journey diagram so the story still reads.
function fallback(stage, steps, data) {
  stage.classList.add('fallback');
  const names = ['Landfill', 'Society', 'Wing bins', 'Drum', 'Approved', 'Buyers', 'Every society'];
  stage.innerHTML = `<svg viewBox="0 0 700 420" style="width:100%;height:100%"><defs><linearGradient id="fj" x1="0" x2="1"><stop offset="0" stop-color="#FF5A5F"/><stop offset=".35" stop-color="#FFB547"/><stop offset="1" stop-color="#7CFF6B"/></linearGradient></defs>
    <path d="M60 330 C160 120 260 360 350 200 S560 80 640 120" fill="none" stroke="url(#fj)" stroke-width="5" stroke-dasharray="10 10"/>
    ${names.map((n, i) => { const x = 60 + i * 96, y = [330, 250, 290, 200, 160, 110, 120][i]; return `<g class="fj" data-i="${i}"><circle cx="${x}" cy="${y}" r="14" fill="#0f170d" stroke="#7CFF6B" stroke-width="3"/><text x="${x}" y="${y + 36}" fill="#EEF7E8" font-size="13" text-anchor="middle" font-family="Inter">${n}</text></g>`; }).join('')}</svg>`;
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { const i = +e.target.dataset.c; steps.forEach((s, k) => s.classList.toggle('on', k === i)); stage.querySelectorAll('.fj circle').forEach((c, k) => c.setAttribute('fill', k <= i ? '#7CFF6B' : '#0f170d')); } }), { threshold: .6 });
  steps.forEach(s => io.observe(s));
}
