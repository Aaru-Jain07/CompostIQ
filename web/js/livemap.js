// LIVE MAP LAYER - attaches to any MapLibre map (the ad's God's-eye tour, the landing story map, the command-centre fleet map).
// REAL and live:   every CompostIQ unit's latest reading (polled from /api/public/network), deposits/stirs/sprays as ripples,
//                  RainViewer rain radar (real, timestamped), Open-Meteo weather + air quality for Mumbai, the IST clock.
// SIMULATED (labelled): e-cart positions for delivery runs, moved along REAL road routes (OSRM) between the society and the buyer.
// Cheap: ~12 DOM markers updated on poll, vehicles moved at ~30 fps with setLngLat, one line layer, one raster layer.
import { el } from './core.js';

const OSRM = 'https://router.project-osrm.org/route/v1/driving/';
const tempCol = t => t == null ? '#7f9f8a' : t >= 55 ? '#FF7A3D' : t >= 45 ? '#FFB547' : t >= 35 ? '#D4FF5A' : '#4FC3F7';
const ist = () => new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const AQI = a => a == null ? '' : a <= 50 ? 'good' : a <= 100 ? 'moderate' : a <= 150 ? 'unhealthy for some' : a <= 200 ? 'unhealthy' : 'very unhealthy';
const WMO = c => c == null ? '' : c === 0 ? 'clear' : c <= 3 ? 'partly cloudy' : c <= 48 ? 'haze/fog' : c <= 67 ? 'rain' : c <= 82 ? 'showers' : 'storm';

async function getJSON(url, ms = 7000) { const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms); try { const r = await fetch(url, { signal: ctl.signal }); if (!r.ok) throw new Error(r.status); return await r.json(); } finally { clearTimeout(t); } }
function routeCache() { try { return JSON.parse(localStorage.getItem('ciq_routes') || '{}'); } catch (e) { return {}; } }
async function road(a, b) {
  const key = a.map(x => x.toFixed(4)).join(',') + ';' + b.map(x => x.toFixed(4)).join(','), C = routeCache();
  if (C[key]) return C[key];
  try { const j = await getJSON(`${OSRM}${a[0]},${a[1]};${b[0]},${b[1]}?overview=simplified&geometries=geojson`, 6000);
    const c = j.routes && j.routes[0] && j.routes[0].geometry.coordinates; if (c && c.length > 1) { C[key] = c; try { localStorage.setItem('ciq_routes', JSON.stringify(C)); } catch (e) {} return c; } } catch (e) {}
  // offline: a gentle curve, still labelled as an approximate path
  const m = [(a[0] + b[0]) / 2 + (b[1] - a[1]) * .15, (a[1] + b[1]) / 2 - (b[0] - a[0]) * .15]; return Array.from({ length: 24 }, (_, i) => { const u = i / 23; return [(1 - u) * (1 - u) * a[0] + 2 * (1 - u) * u * m[0] + u * u * b[0], (1 - u) * (1 - u) * a[1] + 2 * (1 - u) * u * m[1] + u * u * b[1]]; });
}
function along(coords, cum, u) { const L = cum[cum.length - 1] * u; let i = 1; while (i < cum.length - 1 && cum[i] < L) i++; const s = (L - cum[i - 1]) / Math.max(1e-9, cum[i] - cum[i - 1]); return [coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * s, coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * s]; }

/**
 * @param map  MapLibre map
 * @param o.hud       element to render the live HUD into (optional)
 * @param o.labels    show unit labels (default true)
 * @param o.compact   smaller markers for the ad
 * @param o.radar / o.routes   toggles (default true)
 * @param o.onUnit    click handler (unit) => void
 */
export function attachLive(map, o = {}) {
  const ML = window.maplibregl, live = { stopped: false, units: {}, vans: [], timers: [] };
  const opts = { labels: true, compact: false, radar: true, routes: true, poll: 6000, ...o };
  // ---------- HUD ----------
  let hud = null;
  if (opts.hud) {
    hud = { clock: el('b', { class: 'num' }), wx: el('span'), aq: el('span'), rad: el('span'), cnt: el('span') };
    const tgl = (label, key, on) => el('button', { type: 'button', class: 'lv-tg' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false', onclick: e => { const b = e.currentTarget, v = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', v); b.classList.toggle('on', v); setVis(key, v); } }, label);
    opts.hud.replaceChildren(el('div', { class: 'lv-hud' + (opts.compact ? ' mini' : '') },
      el('div', { class: 'lv-row' }, el('span', { class: 'lv-dot' }), el('span', { class: 'lv-k', text: 'LIVE · MUMBAI' }), hud.clock, el('small', { text: 'IST' })),
      el('div', { class: 'lv-row sm' }, hud.wx, hud.aq), el('div', { class: 'lv-row sm' }, hud.cnt, hud.rad),
      opts.compact ? null : el('div', { class: 'lv-row tg' }, tgl('Rain radar', 'radar', opts.radar), tgl('Delivery runs', 'routes', opts.routes), tgl('Labels', 'labels', opts.labels)),
      opts.compact ? null : el('div', { class: 'lv-leg' }, el('i', { style: { background: '#4FC3F7' } }), '<35°', el('i', { style: { background: '#D4FF5A' } }), '35–45', el('i', { style: { background: '#FFB547' } }), '45–55', el('i', { style: { background: '#FF7A3D' } }), '55°+ core', el('em', { text: ' · e-carts simulated on real roads' }))));
    const tick = () => { if (!live.stopped) hud.clock.textContent = ist(); };
    tick(); live.timers.push(setInterval(tick, 1000));
  }
  function setVis(key, v) {
    if (key === 'labels') { document.querySelectorAll('.lv-u').forEach(n => n.classList.toggle('nolabel', !v)); return; }
    const ids = key === 'radar' ? ['lv-radar'] : ['lv-routes', 'lv-routes-glow'];
    ids.forEach(id => { try { map.setLayoutProperty(id, 'visibility', v ? 'visible' : 'none'); } catch (e) {} });
    if (key === 'routes') live.vans.forEach(v2 => { v2.node.style.display = v ? '' : 'none'; });
  }
  // ---------- units ----------
  function unitMarker(u) {
    const ring = el('i', { class: 'lv-ring' }), lab = el('span', { class: 'lv-lab' });
    const node = el('div', { class: 'lv-u' + (opts.compact ? ' mini' : '') + (opts.labels ? '' : ' nolabel'), title: `${u.id} · ${u.society}` }, ring, el('i', { class: 'lv-core' }), lab);
    if (opts.onUnit) node.addEventListener('click', () => opts.onUnit(u));
    const mk = new ML.Marker({ element: node, anchor: 'center' }).setLngLat([u.lon, u.lat]).addTo(map);
    return { node, lab, mk, last: null };
  }
  function ripple(u, text) {
    const U = live.units[u]; if (!U) return; U.node.classList.remove('hit'); void U.node.offsetWidth; U.node.classList.add('hit');
    if (text) { const f = el('span', { class: 'lv-float', text }); U.node.appendChild(f); setTimeout(() => f.remove(), 2600); }
  }
  const seen = new Set();
  async function poll(first) {
    let d; try { d = await getJSON('/api/public/network', 8000); } catch (e) { if (hud) hud.cnt.textContent = 'network: reconnecting…'; return; }
    if (live.stopped) return;
    for (const u of d.units) {
      if (u.lat == null) continue;
      const U = live.units[u.id] || (live.units[u.id] = unitMarker(u));
      const col = tempCol(u.temp); U.node.style.setProperty('--c', col); U.node.classList.toggle('off', u.connectivity !== 'ONLINE');
      U.lab.replaceChildren(el('b', { text: u.id }), ` ${u.temp != null ? u.temp.toFixed(1) + '°' : '—'} · ${u.moist != null ? Math.round(u.moist) + '%' : '—'}`, opts.compact ? '' : el('small', { text: ` ${u.area} · ${u.kg_today} kg today` }));
      if (U.last != null && u.kg != null && u.kg - U.last > .3) ripple(u.id, `+${(u.kg - U.last).toFixed(1)} kg`);
      U.last = u.kg;
    }
    for (const e of d.events || []) { const k = e.unit + e.at + e.kind; if (seen.has(k)) continue; seen.add(k);
      if (!first) ripple(e.unit, e.kind === 'INTAKE' ? `+${(+e.kg || 0).toFixed(1)} kg · wing ${e.wing || ''}` : e.kind === 'STIR' ? '⟳ stir' : e.kind === 'SPRAY' ? '💧 spray' : e.kind.toLowerCase()); }
    if (hud) { const on = d.units.filter(u => u.connectivity === 'ONLINE').length; hud.cnt.textContent = `${on}/${d.units.length} units online · ${d.units.reduce((s, u) => s + (u.kg_today || 0), 0).toFixed(1)} kg in today`; }
    if (first && opts.routes) buildRuns(d.runs || []);
  }
  // ---------- delivery runs: real road geometry, simulated e-cart positions ----------
  async function buildRuns(runs) {
    const feats = [];
    for (const [i, r] of runs.slice(0, 6).entries()) {
      if (r.slat == null || r.blat == null) continue;
      const coords = await road([r.slon, r.slat], [r.blon, r.blat]); if (live.stopped) return;
      const cum = [0]; for (let k = 1; k < coords.length; k++) cum.push(cum[k - 1] + Math.hypot(coords[k][0] - coords[k - 1][0], (coords[k][1] - coords[k - 1][1])));
      feats.push({ type: 'Feature', properties: { st: r.status }, geometry: { type: 'LineString', coordinates: coords } });
      const node = el('div', { class: 'lv-van' + (opts.compact ? ' mini' : ''), title: `${r.code} · ${r.kg} kg · ${r.society} → ${r.buyer} (simulated position)` }, el('i', { text: '🛺' }), opts.compact ? null : el('span', { text: `${r.code} · ${r.kg} kg → ${r.buyer.split(' ')[0]}` }));
      const mk = new ML.Marker({ element: node, anchor: 'center' }).setLngLat(coords[0]).addTo(map);
      live.vans.push({ node, mk, coords, cum, period: 70 + i * 13, phase: (i * .37) % 1 });
    }
    try {
      map.addSource('lv-routes', { type: 'geojson', data: { type: 'FeatureCollection', features: feats } });
      map.addLayer({ id: 'lv-routes-glow', type: 'line', source: 'lv-routes', paint: { 'line-color': '#D4FF5A', 'line-width': 6, 'line-opacity': .14, 'line-blur': 4 } });
      map.addLayer({ id: 'lv-routes', type: 'line', source: 'lv-routes', paint: { 'line-color': '#D4FF5A', 'line-width': 1.6, 'line-opacity': .8, 'line-dasharray': [2, 1.6] } });
    } catch (e) {}
    let lastT = 0, onScreen = true;
    try { new IntersectionObserver(es => { onScreen = es[0].isIntersecting; }, { threshold: 0 }).observe(map.getContainer()); } catch (e) {}
    const move = now => { if (live.stopped) return; if (onScreen && !document.hidden && now - lastT > 40) { lastT = now;
        for (const v of live.vans) { const p = ((now / 1000 / v.period) + v.phase) % 1, u = p < .5 ? p * 2 : 2 - p * 2;   // out to the buyer and back
          v.mk.setLngLat(along(v.coords, v.cum, u * u * (3 - 2 * u))); } }
      live.raf = requestAnimationFrame(move); };
    live.raf = requestAnimationFrame(move);
  }
  // ---------- real feeds ----------
  async function radar() {
    try { const j = await getJSON('https://api.rainviewer.com/public/weather-maps.json'); const f = j.radar && (j.radar.nowcast && j.radar.nowcast[0] || j.radar.past[j.radar.past.length - 1]); if (!f || live.stopped) return;
      const url = `${j.host}${f.path}/256/{z}/{x}/{y}/4/1_1.png`;
      try { map.removeLayer('lv-radar'); map.removeSource('lv-radar'); } catch (e) {}
      map.addSource('lv-radar', { type: 'raster', tiles: [url], tileSize: 256, maxzoom: 7, attribution: 'Radar © <a href="https://www.rainviewer.com" target="_blank">RainViewer</a>' });
      const before = map.getLayer('bld') ? 'bld' : undefined;
      map.addLayer({ id: 'lv-radar', type: 'raster', source: 'lv-radar', layout: { visibility: opts.radar ? 'visible' : 'none' }, paint: { 'raster-opacity': .55, 'raster-fade-duration': 0 } }, before);
      if (hud) hud.rad.textContent = ` · rain radar ${new Date(f.time * 1000).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false })}`;
    } catch (e) { if (hud) hud.rad.textContent = ' · radar unavailable'; }
  }
  async function weather() {
    if (!hud) return;
    try { const w = await getJSON('https://api.open-meteo.com/v1/forecast?latitude=19.076&longitude=72.8777&current=temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m,weather_code&timezone=Asia%2FKolkata');
      const c = w.current; hud.wx.textContent = `${Math.round(c.temperature_2m)}°C ${WMO(c.weather_code)} · ${c.relative_humidity_2m}% RH · wind ${Math.round(c.wind_speed_10m)} km/h${c.precipitation ? ` · ${c.precipitation} mm rain` : ''}`; }
    catch (e) { hud.wx.textContent = 'weather unavailable'; }
    try { const a = await getJSON('https://air-quality-api.open-meteo.com/v1/air-quality?latitude=19.076&longitude=72.8777&current=us_aqi,pm2_5');
      hud.aq.textContent = ` · AQI ${a.current.us_aqi} (${AQI(a.current.us_aqi)}) · PM2.5 ${Math.round(a.current.pm2_5)}`; } catch (e) {}
  }
  const go = () => { poll(true); if (opts.radar !== null) radar(); weather();
    live.timers.push(setInterval(() => { if (!document.hidden) poll(false); }, opts.poll), setInterval(radar, 10 * 60e3), setInterval(weather, 15 * 60e3)); };
  if (map.loaded()) go(); else map.once('load', go);
  return {
    ripple, setVis,
    stop() { live.stopped = true; live.timers.forEach(clearInterval); cancelAnimationFrame(live.raf); Object.values(live.units).forEach(u => u.mk.remove()); live.vans.forEach(v => v.mk.remove()); },
  };
}
