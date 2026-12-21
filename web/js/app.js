// CompostIQ command centre. Role-aware (platform admin / society admin / operator); buyers use /buyer.html.
// Live: SSE readings update the digital twin and charts; every action passes the server interlocks; nothing is "ready" or "paid" by the UI.
import { t, apply, langSelect, onLang, lang } from './i18n.js';
import { Sound } from './audio.js';
import { el, $, $$, api, toast, cursor, magnetic, scramble, createVermi, RM, inr, fmtT, idem, voiceInput } from './core.js';
import { createCore, tempColor } from './core3d.js';
import { makeMap, satelliteCityStyle, loadMapLibre, warmMumbai } from './geo3d.js';
import { attachLive } from './livemap.js';
import { enterView, confetti, ticker, autopilot, replayView, whatIf } from './cc-extras.js';

apply(); cursor();
const meR = await api('auth/me').catch(() => ({ user: null }));
if (!meR.user) location.replace('/signin.html?next=' + encodeURIComponent(location.pathname + location.search));
if (meR.user && meR.user.role === 'BUYER') location.replace('/buyer.html');
const ME = meR.user || {};
const isAdmin = ME.role === 'PLATFORM_ADMIN', isSoc = ME.role === 'SOCIETY_ADMIN', isOp = ME.role === 'OPERATOR';
const S = { view: 'overview', unit: null, units: [], sig: {}, core: null, live: {}, chamber: 'DRUM', hours: 24 };
const fmt = (n, d = 0) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: d });
const ago = s => { if (s == null) return '—'; const m = Math.round(s / 60); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : (m / 60).toFixed(1) + ' h ago'; };
const XT = { cc_units: 'Units', cc_sensors: 'Live sensors', cc_control: 'Control', cc_intake: 'Intake', cc_quality: 'Quality', cc_inventory: 'Inventory', cc_market: 'Marketplace', cc_impact: 'Impact', cc_fleet: 'Fleet map', cc_alerts: 'Alerts', cc_lab: 'Test lab', cc_audit: 'Audit', cc_settings: 'Settings', cc_batches: 'Batches', cc_replay: 'Incident replay' };
const tt = k => { const v = t(k); return (v === k || !v) && XT[k] ? XT[k] : v; };
// Each role gets its OWN command centre: different sections, a different first screen, different tasks and a different tour.
//  operator      -> the shift: what to stir, spray, weigh and inspect right now
//  society admin -> the society: BMC on-site evidence, wing leaderboard, approvals, sales
//  platform admin-> the network: every society and unit, health, fleet map, audit
const ALLV = { overview: '◉', sensors: '∿', control: '⟳', intake: '⚖', batches: '▦', quality: '✓', inventory: '▣', market: '⇄', impact: '❦', fleet: '⌖', alerts: '⚠', replay: '▶', lab: '⚗', audit: '⛓', settings: '⚙' };
const ROLE = {
  OPERATOR: { name: 'Shift board', tag: 'OPERATOR', views: ['overview', 'control', 'intake', 'sensors', 'batches', 'quality', 'alerts', 'replay', 'lab', 'settings'] },
  SOCIETY_ADMIN: { name: 'Society dashboard', tag: 'SOCIETY ADMIN', views: ['overview', 'quality', 'batches', 'inventory', 'market', 'impact', 'alerts', 'sensors', 'audit', 'replay', 'settings'] },
  PLATFORM_ADMIN: { name: 'Network control', tag: 'PLATFORM ADMIN', views: ['overview', 'fleet', 'alerts', 'sensors', 'batches', 'impact', 'market', 'inventory', 'audit', 'lab', 'replay', 'settings'] },
}[ME.role] || { name: 'Overview', tag: '', views: Object.keys(ALLV) };
const VIEWS = ROLE.views.map(id => ({ id, key: 'cc_' + id, ico: ALLV[id] }));
document.body.dataset.role = ME.role || '';

// ---------------- helpers ----------------
const panel = (title, tag, ...kids) => el('div', { class: 'card panel' }, el('h3', {}, title, tag ? el('span', { class: 'k', text: tag }) : null), ...kids);
const kpi = (label, v, sub = '', cls = '', tag = null) => el('div', { class: 'card kpi ' + cls }, el('div', { class: 'k' }, label, tag), el('div', { class: 'v' }, v), sub ? el('div', { class: 'd mut', text: sub }) : null);
const btn = (label, fn, cls = 'btn sm') => el('button', { class: cls, type: 'button', onclick: fn }, label);
const field = (label, input) => el('div', { class: 'field' }, el('label', { text: label }), input);
const inp = (attrs = {}) => el('input', { class: 'inp sm', ...attrs });
const tbl = (cols, rows) => el('div', { class: 'tbl' }, el('table', {}, el('thead', {}, el('tr', {}, cols.map(c => el('th', { text: c[0] })))),
  el('tbody', {}, rows.map(r => el('tr', r._click ? { onclick: r._click, style: { cursor: 'none' } } : {}, cols.map(c => el('td', {}, c[1](r))))))));
async function act(path, body, okMsg) {
  try { const r = await api(path, { body: body || {} }); if (okMsg) { toast(typeof okMsg === 'function' ? okMsg(r) : okMsg, { title: 'Done' }); Sound.csfx('ok'); confetti(innerWidth - 200, 90, 30); } refresh(true); return r; }
  catch (e) { toast(e.message, { title: e.code || 'Refused', kind: 'bad', ms: 6000 }); Sound.csfx('alert'); return null; }
}
const conn = c => el('span', { class: 'conn ' + c, text: c });
const pill = (txt, cls = '') => el('span', { class: 'pill ' + cls, text: txt });

// line chart (dataviz rules: ONE axis per chart, 2 px lines, recessive grid, reference band, crosshair + tooltip on hover)
function lineChart(rows, key, { color = '#FF9F43', band = null, unit = '', h = 200, min = null, max = null, label = '' } = {}) {
  const box = el('div', { class: 'lc' });
  const pts = rows.filter(r => r[key] != null).map(r => ({ t: new Date(r.at).getTime(), v: r[key], src: r.source }));
  if (pts.length < 2) { box.appendChild(el('div', { class: 'mut sm', text: 'Not enough readings yet.' })); return box; }
  const W = 900, H = h, L = 44, Rr = 10, T = 10, B = 24;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
  let lo = min ?? Math.min(...pts.map(p => p.v)), hi = max ?? Math.max(...pts.map(p => p.v));
  if (band) { lo = Math.min(lo, band[0]); hi = Math.max(hi, band[1]); }
  const pad = (hi - lo) * .08 || 1; lo -= pad; hi += pad;
  const X = tt_ => L + (tt_ - t0) / Math.max(1, t1 - t0) * (W - L - Rr), Y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const ticks = 4, ys = Array.from({ length: ticks + 1 }, (_, i) => lo + (hi - lo) * i / ticks);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`).join('');
  const xs = [t0, t0 + (t1 - t0) / 2, t1];
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:${H}px" role="img" aria-label="${label}">
    <g class="grid">${ys.map(v => `<line x1="${L}" x2="${W - Rr}" y1="${Y(v)}" y2="${Y(v)}"/>`).join('')}</g>
    ${band ? `<rect class="band" x="${L}" width="${W - L - Rr}" y="${Y(band[1])}" height="${Y(band[0]) - Y(band[1])}"/>` : ''}
    ${ys.map(v => `<text class="ax" x="${L - 6}" y="${Y(v) + 3}" text-anchor="end">${v.toFixed(0)}${unit}</text>`).join('')}
    ${xs.map(x => `<text class="ax" x="${X(x)}" y="${H - 6}" text-anchor="middle">${new Date(x).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</text>`).join('')}
    <path d="${d}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
    <line class="cross" y1="${T}" y2="${H - B}" x1="-10" x2="-10"/><circle r="4" fill="${color}" cx="-10" cy="-10" class="dotc"/></svg>`;
  const tip = el('div', { class: 'tip' }); box.appendChild(tip);
  const svg = box.querySelector('svg'), cross = box.querySelector('.cross'), dot = box.querySelector('.dotc');
  svg.addEventListener('pointermove', e => {
    const r = svg.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * W;
    let best = pts[0]; for (const p of pts) if (Math.abs(X(p.t) - x) < Math.abs(X(best.t) - x)) best = p;
    cross.setAttribute('x1', X(best.t)); cross.setAttribute('x2', X(best.t)); dot.setAttribute('cx', X(best.t)); dot.setAttribute('cy', Y(best.v));
    tip.textContent = `${best.v}${unit} · ${new Date(best.t).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })} · ${best.src || ''}`;
    tip.style.left = Math.min(r.width - 190, (X(best.t) / W) * r.width + 10) + 'px'; tip.style.top = Math.max(0, (Y(best.v) / H) * r.height - 34) + 'px'; tip.classList.add('on');
  });
  svg.addEventListener('pointerleave', () => { tip.classList.remove('on'); cross.setAttribute('x1', -10); cross.setAttribute('x2', -10); dot.setAttribute('cx', -10); });
  return box;
}
function gauge(pct, band) {
  const g = el('div', { class: 'gauge2' }); const col = pct >= 85 ? '#D4FF5A' : pct >= 70 ? '#7CFF6B' : pct >= 40 ? '#FFB547' : '#FF7A3D';
  g.innerHTML = `<svg viewBox="0 0 200 116"><path d="M20 105 A80 80 0 0 1 180 105" class="trk"/><path d="M20 105 A80 80 0 0 1 180 105" class="val" stroke="${col}" style="stroke-dashoffset:${251 * (1 - pct / 100)};stroke-dasharray:251"/></svg>`;
  g.appendChild(el('div', { class: 'n' }, el('b', { class: 'num', text: Math.round(pct) + '%' }), el('span', { text: band || '' })));
  return g;
}
const factorBars = fs => el('div', {}, fs.map(f => el('div', { class: 'fbar' + (f.points < 0 ? ' neg' : '') }, el('span', { text: f.factor }), el('i', {}, el('u', { style: { width: (f.of ? Math.max(0, f.points) / f.of * 100 : 100) + '%' } })),
  el('b', { text: f.of ? `${f.points}/${f.of}` : `${f.points}` }), el('em', { text: f.why }))));
const recIcon = { SPRAY: '💧', DRY_ADD: '🍂', STIR: '⟳', AIRFLOW: '🌬', INSPECT: '🔎' };
function recList(recs, unitId) {
  if (!recs || !recs.length) return el('div', { class: 'mut sm', text: '✓ Within limits - no action recommended right now.' });
  return el('div', { class: 'recs' }, recs.map(r => el('div', { class: 'rec p' + r.priority }, el('span', { class: 'ic', text: recIcon[r.action] || '•' }),
    el('div', {}, el('b', { text: r.title }), el('p', { text: r.reason }), el('code', { text: `${r.rule} · ${r.evidence}` })),
    ['STIR', 'SPRAY', 'DRY_ADD', 'AIRFLOW'].includes(r.action) && unitId ? btn(r.action === 'DRY_ADD' ? 'Log added' : 'Do it', () => doAction(unitId, r.action, r.amount, r.title), 'btn sm pri') : null)));
}
async function doAction(unit_id, kind, amount, reason) {
  try {
    const r = await api('actions', { body: { unit_id, kind, amount, reason: reason || 'operator', idem: idem() } });
    const st = r.action ? r.action.status : (r.refused ? 'REFUSED' : '?');
    Sound.csfx(st === 'REFUSED' ? 'alert' : 'ok');
    toast(st === 'REFUSED' ? 'Refused by interlock: ' + r.lock.checks.filter(c => !c.ok).map(c => c.why).join('; ') : `${kind} ${st === 'MANUAL_DONE' ? 'logged - moisture re-check in 2 min' : 'queued - the unit re-checks and runs it'}`,
      { title: st === 'REFUSED' ? 'Interlock' : kind, kind: st === 'REFUSED' ? 'bad' : '', ms: 6500 });
    if (S.core && st !== 'REFUSED') { if (kind === 'STIR') S.core.stir(); if (kind === 'SPRAY') S.core.spray(); }
    if (st !== 'REFUSED') confetti(innerWidth - 200, 90, 26); tick.push(`${unit_id} · ${kind} ${st === 'REFUSED' ? 'refused by interlock' : 'queued'}`, st === 'REFUSED' ? 'bad' : 'ok');
    refresh(true);
  } catch (e) { toast(e.message, { kind: 'bad', title: e.code || 'Refused', ms: 6500 }); Sound.csfx('alert'); }
}

// ---------------- boot log + background ----------------
(async function bootLog() {
  const pre = $('#bootpre'); const line = (tag, cls, txt) => { pre.append(el('span', { class: cls, text: `[ ${tag} ] ` }), txt + '\n'); Sound.csfx('tap'); };
  const wait = ms => new Promise(r => setTimeout(r, RM ? 0 : ms));
  line(' OK ', 'ok', `Session verified · ${ME.name} · ${String(ME.role).replace('_', ' ')}${ME.society ? ' · ' + ME.society.name : ''}`); await wait(60);
  const st = await Promise.race([api('selftest').catch(() => null), new Promise(r => setTimeout(() => r(null), 700))]);   // never hold the console for a slow check
  const C = Object.fromEntries(((st && st.checks) || []).map(c => [c.check, c]));
  const show = (name, label) => { const c = C[name]; line(!c ? ' .. ' : c.ok ? ' OK ' : 'FAIL', !c || c.ok ? 'ok' : 'na', `${label}: ${c ? (typeof c.detail === 'object' ? JSON.stringify(c.detail).slice(0, 90) : c.detail) : 'armed · full self-test runs in the Test lab'}`); };
  show('rules engine', 'Compost rules engine'); await wait(40); show('audit chain', 'Audit chain'); await wait(40); show('device ingest (HTTP + HMAC)', 'Device ingest'); await wait(40);
  show('MQTT bridge', 'MQTT bridge'); await wait(40); show('payments', 'Payments'); await wait(40); show('AI phrasing', 'VERMI phrasing'); await wait(90);
  Sound.csfx('boot'); $('#bootlog').classList.add('off'); setTimeout(() => $('#bootlog').remove(), 700);
})();
(function heat() {     // command-centre motion: slow rising heat threads (no sparks); a pulse on every live reading
  const c = $('#ledger'), g = c.getContext('2d'); let W, H; const rs = () => { W = c.width = innerWidth; H = c.height = innerHeight; }; rs(); addEventListener('resize', rs);
  const th = Array.from({ length: 18 }, (_, i) => ({ x: (i + .5) / 18, ph: Math.random(), sp: .015 + Math.random() * .03, col: ['124,255,107', '255,159,67', '212,255,90', '79,195,247'][i % 4] }));
  S.pulse = () => { const l = th[(Math.random() * th.length) | 0]; l.boost = 1; };
  let last = performance.now();
  (function draw(now) {
    const dt = Math.min(.05, (now - last) / 1000); last = now; g.clearRect(0, 0, W, H);
    for (const l of th) {
      l.ph = (l.ph + dt * l.sp * (1 + (l.boost || 0) * 5)) % 1; l.boost = Math.max(0, (l.boost || 0) - dt * .5);
      const x = l.x * W + Math.sin(now / 5000 + l.x * 9) * 18, y = (1 - l.ph) * (H + 300) - 150;
      const gr = g.createLinearGradient(0, y, 0, y + 240); gr.addColorStop(0, `rgba(${l.col},${.08 + (l.boost || 0) * .3})`); gr.addColorStop(1, `rgba(${l.col},0)`);
      g.strokeStyle = gr; g.lineWidth = 1; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.sin(now / 900 + l.x * 20) * 4, y + 240); g.stroke();
    }
    if (!RM && !document.hidden) requestAnimationFrame(draw); else setTimeout(() => requestAnimationFrame(draw), 1000);
  })(last);
})();

// ---------------- chrome ----------------
function renderNav() {
  $('#nav').replaceChildren(...VIEWS.map((v, i) => el('button', { class: 'nv' + (S.view === v.id ? ' on' : ''), onclick: () => go(v.id) }, el('span', { class: 'ico', text: v.ico }), el('span', { text: tt(v.key) }),
    v.id === 'alerts' && S.openAlerts ? el('span', { class: 'ct', text: S.openAlerts }) : el('span', { class: 'kb', text: i < 9 ? String(i + 1) : '' }))));
}
$('#me').replaceChildren(el('div', { style: { fontWeight: 600 }, text: ME.name }), el('div', { class: 'k', text: String(ME.role).replace('_', ' ') + (ME.society ? ' · ' + ME.society.name : ' · ALL SOCIETIES') }),
  ...(isOp ? [el('a', { class: 'btn sm', href: '/operator.html', style: { marginTop: '10px' }, text: '📱 Operator app ↗' })] : []));
$('#langSlot').appendChild(langSelect()); Sound.bindButton($('#snd'));
$('#out').addEventListener('click', async () => { await api('auth/logout', { method: 'POST' }); location.href = '/'; });
$('#notif').addEventListener('click', async () => { if (!('Notification' in window)) return toast('This browser has no notifications'); const p = await Notification.requestPermission(); toast(p === 'granted' ? 'Alerts on: critical sensor faults, overheating, verified payments.' : 'Notifications blocked'); });
onLang(() => { renderNav(); setTitle(); refresh(true); });
function setTitle() { const v = VIEWS.find(v => v.id === S.view); $('#title').textContent = v.id === 'overview' ? ROLE.name : tt(v.key); scramble($('#title')); }
function go(id) {
  if (!VIEWS.some(v => v.id === id)) id = 'overview';
  if (S.core) { S.core.stop(); S.core = null; } if (S.fmap) { try { S.fmap.remove(); } catch (e) {} S.fmap = null; }
  if (S.replay) { S.replay.stop(); S.replay = null; }
  if (S.flive) { S.flive.stop(); S.flive = null; }
  closeBatch(); S.view = id; S.sig = {}; S.enter = true; history.replaceState(null, '', '#' + id); renderNav(); setTitle(); Sound.csfx('nav');
  $('#view').classList.add('loading'); refresh(true).finally(() => $('#view').classList.remove('loading')); $('#view').scrollTop = 0;
}
// one render at a time, but a click while one is running is never dropped: it re-runs for the latest view
// (before, a click during a background refresh was ignored, so views needed a second click)
let busy = false, again = false;
async function refresh(force = false) {
  if (busy) { again = true; return; }
  busy = true; const v = S.view;
  try {
    const node = await (R[v] || R.overview)(force);
    if (node && S.view === v) { const keep = $('#view').scrollTop; $('#view').replaceChildren(node); $('#view').scrollTop = keep; magnetic($('#view')); if (S.enter) enterView(node); }
    if (S.view === v) S.enter = false;
  } catch (e) { console.warn(e); if (S.view === v) $('#view').replaceChildren(el('div', { class: 'card' }, 'Could not load: ' + e.message)); }
  busy = false;
  if (again || S.view !== v) { again = false; refresh(true); }
}
const changed = (k, d) => { const s = JSON.stringify(d); if (S.sig[k] === s) return false; S.sig[k] = s; return true; };
let rT; const soon = (ms = 1500) => { clearTimeout(rT); rT = setTimeout(() => refresh(false), ms); };
async function loadUnits() { const o = await api('overview'); S.units = o.units || []; { const real = S.units.filter(u => u.data_mode === 'REAL').length, b = $('#modeBadge'); b.textContent = real ? `${real} REAL · ${S.units.length - real} SIM` : 'SIMULATED UNITS'; b.classList.toggle('sim', !real); } if (!S.unit || !S.units.some(u => u.id === S.unit)) S.unit = (S.units[0] || {}).id; return o; }
const unitPicker = (onPick) => el('div', { class: 'unitpick' }, S.units.map(u => el('button', { class: u.id === S.unit ? 'on' : '', type: 'button', onclick: () => { S.unit = u.id; onPick ? onPick() : refresh(true); } }, `${u.id} · ${u.area}`)));

// ---------------- role heroes: the first thing each person sees is THEIR job ----------------
const greet = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const first = () => String(ME.name || '').split(' ')[0];
async function roleHero(o) {
  if (isOp) return opHero(o);
  if (isSoc) return socHero(o);
  if (isAdmin) return adminHero(o);
  return null;
}
function opHero(o) {
  // the shift board: tasks derived from live readings and the batch pipeline, each one a button that does it (through the interlocks)
  const T = [];
  for (const u of o.units) {
    const d = u.drum || {};
    if (u.connectivity !== 'ONLINE') T.push({ pri: 0, ico: '📡', h: `${u.id} is ${u.connectivity.toLowerCase()}`, p: `Check power and Wi-Fi at ${u.society}. Readings are buffered on the ESP32 and replay when it reconnects.`, b: ['Open sensors', () => { S.unit = u.id; go('sensors'); }] });
    if (d.temp_c > 68) T.push({ pri: 0, ico: '🔥', h: `Overheating at ${u.id}: ${d.temp_c} °C`, p: 'Stir now to release heat and open the vents.', b: ['⟳ Stir 45 s', () => doAction(u.id, 'STIR', 45, 'shift board: overheating')] });
    if (d.moisture_pct != null && d.moisture_pct < 45) T.push({ pri: 1, ico: '💧', h: `${u.id} is too dry: ${d.moisture_pct} %`, p: 'The engine sizes the spray by mass balance; the pump only runs if every check passes.', b: ['💧 Spray 300 ml', () => doAction(u.id, 'SPRAY', 300, 'shift board: dry pile')] });
    if (d.moisture_pct > 62) T.push({ pri: 1, ico: '🍂', h: `${u.id} is too wet: ${d.moisture_pct} %`, p: 'Add dry leaves or cocopeat, then the moisture is re-checked automatically.', b: ['🍂 Log 1 kg dry leaves', () => doAction(u.id, 'DRY_ADD', 1, 'shift board: wet pile')] });
    if (u.minutes_since_stir != null && u.minutes_since_stir > u.stir_interval_h * 60) T.push({ pri: 2, ico: '⟳', h: `Stir due at ${u.id}`, p: `Last turned ${(u.minutes_since_stir / 60).toFixed(1)} h ago (schedule: every ${u.stir_interval_h} h).`, b: ['⟳ Stir 45 s', () => doAction(u.id, 'STIR', 45, 'shift board: scheduled')] });
    if (u.curing_batch && u.curing_batch.maturity >= 70) T.push({ pri: 2, ico: '🔎', h: `Inspect ${u.curing_batch.code}`, p: `Maturity estimate ${u.curing_batch.maturity}% (${u.curing_batch.maturity_band}). Record the checklist so a second person can approve it.`, b: ['Open inspection', () => openBatch(u.curing_batch.id, 'quality')] });
    if (u.active_batch && !u.active_batch.intake_closed_at) T.push({ pri: 3, ico: '⚖', h: `Log today's deposits for ${u.active_batch.code}`, p: `${fmt(u.active_batch.start_kg, 1)} kg in so far. Weigh each wing's bin; plastic and glass are kept out.`, b: ['Open intake', () => go('intake')] });
  }
  const open = (o.alerts || []).filter(a => a.state === 'OPEN').length; if (open) T.push({ pri: 1, ico: '⚠', h: `${open} open alert${open > 1 ? 's' : ''}`, p: 'Acknowledge what you have seen so the society admin knows it is handled.', b: ['Review alerts', () => go('alerts')] });
  const mine = (o.pending_approvals || []).filter(a => a.requested_by !== ME.email); if (mine.length) T.push({ pri: 2, ico: '✅', h: `${mine.length} harvest approval${mine.length > 1 ? 's' : ''} need a second person`, p: 'You can approve batches you did not inspect, with a one-time code.', b: ['Open quality', () => go('quality')] });
  T.sort((a, b) => a.pri - b.pri);
  const done = new Set(JSON.parse(sessionStorage.getItem('ciq_done') || '[]'));
  const list = el('div', { class: 'tasks' }, T.length ? T.slice(0, 8).map((t, i) => { const key = t.h; const row = el('div', { class: 'task p' + t.pri + (done.has(key) ? ' done' : ''), style: { '--ci': i } },
      el('span', { class: 'ti', text: t.ico }), el('div', {}, el('b', { text: t.h }), el('small', { text: t.p })),
      el('div', { class: 'acts' }, btn(t.b[0], async () => { await t.b[1](); done.add(key); sessionStorage.setItem('ciq_done', JSON.stringify([...done])); row.classList.add('done'); }, 'btn sm pri'))); return row; })
    : el('div', { class: 'allgood' }, el('b', { text: '✓ Nothing needs you right now' }), el('small', { text: 'Every drum is in band. The rules engine keeps watching and will add a task here.' })));
  const left = T.filter(t => !done.has(t.h)).length;
  return el('div', { class: 'card panel rhero op' }, el('div', { class: 'rh-top' }, el('div', {}, el('div', { class: 'k', text: 'YOUR SHIFT · ' + (ME.society ? ME.society.name : '') }), el('h2', { text: `${greet()}, ${first()}.` }),
      el('p', { class: 'mut', text: left ? `${left} thing${left > 1 ? 's' : ''} to do, most urgent first. Every motor or pump action still passes the interlocks.` : 'All clear.' })),
      el('div', { class: 'rh-ring' }, el('b', { class: 'num', text: String(left) }), el('span', { text: 'tasks' }))), list);
}
async function socHero(o) {
  const w = await api('wings').catch(() => ({ wings: [], societies: [] }));
  const soc = (w.societies || [])[0] || { kg_day: 0, flats: 0, name: ME.society ? ME.society.name : '' }, th = w.bmc_threshold_kg_day || 100;
  const pct = Math.min(100, (soc.kg_day || 0) / th * 100);
  const wings = (w.wings || []).slice(0, 8), maxKg = Math.max(1, ...wings.map(x => x.accepted || 0));
  const board = el('div', { class: 'wings' }, wings.length ? wings.map((x, i) => el('div', { class: 'wrow', style: { '--ci': i } }, el('b', { class: 'num', text: '#' + (i + 1) }), el('span', { text: 'Wing ' + x.wing }),
    el('i', {}, el('u', { style: { width: (x.accepted / maxKg * 100) + '%' } })), el('em', { class: 'num', text: `${fmt(x.accepted, 1)} kg` }),
    el('small', { class: 'cont ' + (x.contamination_pct > 6 ? 'bad' : x.contamination_pct > 3 ? 'warn' : 'ok'), text: `${x.contamination_pct}% contaminated` }),
    x.contamination_pct > 3 ? btn('Copy reminder', () => { navigator.clipboard && navigator.clipboard.writeText(`Namaste Wing ${x.wing} 🌱 This week ${x.contamination_pct}% of your wet-bin deposits had plastic, glass or foil. Please keep only peels, tea leaves and flowers in the green bin. Thank you! – ${soc.name} compost team`); toast('Reminder text copied: paste it into your wing\'s WhatsApp group.', { title: 'Copied' }); }) : el('span'))) : el('div', { class: 'mut sm', text: 'No wing deposits this week.' }));
  const pend = (o.pending_approvals || []).length, m = o.impact.measured;
  return el('div', { class: 'card panel rhero soc' }, el('div', { class: 'rh-top' }, el('div', {}, el('div', { class: 'k', text: 'SOCIETY ADMIN · ' + (soc.name || '') }), el('h2', { text: `${greet()}, ${first()}.` }),
      el('p', { class: 'mut', text: `Your society composts on site. Here is the evidence, who is segregating well, and what needs your sign-off.` })),
      el('div', { class: 'rh-stats' }, el('div', {}, el('b', { class: 'num', text: inr(m.revenue_verified_rs) }), el('span', { text: 'verified sales' })), el('div', {}, el('b', { class: 'num', text: String(pend) }), el('span', { text: 'awaiting approval' })))),
    el('div', { class: 'grid g-2' },
      el('div', { class: 'bmc' }, el('div', { class: 'k', text: 'ON-SITE PROCESSING · LAST 7 DAYS' }), el('div', { class: 'bmc-n' }, el('b', { class: 'num', text: fmt(soc.kg_day, 1) }), el('span', { text: ' kg wet waste / day composted on site' })),
        el('div', { class: 'bmc-bar' }, el('u', { style: { width: pct + '%' } }), el('i', { style: { left: '100%' }, title: 'BMC 100 kg/day' })),
        el('small', { class: 'mut', text: `BMC bulk-generator rule: societies over ${th} kg/day of wet waste must process it on site. Every kilo here is load-cell weighed and on the audit chain.` }),
        el('div', { class: 'acts', style: { marginTop: '10px' } }, el('a', { class: 'btn sm', href: '/api/audit.csv', text: '⬇ Evidence log (CSV)' }), pend ? btn(`Approve ${pend} batch${pend > 1 ? 'es' : ''} →`, () => go('quality'), 'btn sm pri') : null)),
      el('div', {}, el('div', { class: 'k', text: 'WING LEADERBOARD · THIS WEEK' }), board)));
}
async function adminHero(o) {
  const f = await api('fleet').catch(() => ({ societies: [] }));
  const cnt = c => o.units.filter(u => u.connectivity === c).length, crit = (o.alerts || []).filter(a => a.severity === 'CRITICAL' && a.state === 'OPEN').length;
  const rows = (f.societies || []).map((s, i) => { const on = s.units.filter(u => u.connectivity === 'ONLINE').length, al = (o.alerts || []).filter(a => a.state === 'OPEN' && s.units.some(u => u.id === a.unit_id)).length;
    return el('div', { class: 'nrow' + (on < s.units.length ? ' warn' : ''), style: { '--ci': i }, onclick: () => { if (s.units[0]) { S.unit = s.units[0].id; go('sensors'); } } },
      el('span', { class: 'dot ' + (on === s.units.length ? 'ok' : on ? 'warn' : 'bad') }), el('div', {}, el('b', { text: s.name }), el('small', { text: `${s.area} · ${s.flats || '—'} flats${s.pilot ? ' · PILOT' : ''}` })),
      el('em', { class: 'num', text: `${on}/${s.units.length} online` }), el('em', { class: 'num', text: `${fmt(s.processed_kg)} kg in` }), el('em', { class: 'num', text: `${fmt(s.produced_kg, 1)} kg out` }), el('em', { class: 'num' + (al ? ' bad' : ''), text: `${al} alerts` })); });
  return el('div', { class: 'card panel rhero adm' }, el('div', { class: 'rh-top' }, el('div', {}, el('div', { class: 'k', text: 'PLATFORM ADMIN · ALL SOCIETIES' }), el('h2', { text: `${greet()}, ${first()}.` }),
      el('p', { class: 'mut', text: 'The whole network at a glance. Click a society to open its live sensors.' })),
      el('div', { class: 'rh-stats' }, el('div', {}, el('b', { class: 'num ok', text: String(cnt('ONLINE')) }), el('span', { text: 'units online' })), el('div', {}, el('b', { class: 'num warn', text: String(cnt('STALE')) }), el('span', { text: 'stale' })),
        el('div', {}, el('b', { class: 'num bad', text: String(cnt('OFFLINE')) }), el('span', { text: 'offline' })), el('div', {}, el('b', { class: 'num' + (crit ? ' bad' : ''), text: String(crit) }), el('span', { text: 'critical alerts' })))),
    el('div', { class: 'net' }, rows), el('div', { class: 'acts', style: { marginTop: '12px' } }, btn('⌖ Open the fleet map', () => go('fleet'), 'btn sm pri'), btn('⛓ Verify audit chain', () => go('audit'))));
}

// ---------------- views ----------------
const R = {};
R.overview = async force => {
  const o = await loadUnits();
  S.openAlerts = (o.alerts || []).filter(a => a.state === 'OPEN').length; renderNav();
  const mode = $('#modeBadge'); const real = o.units.filter(u => u.data_mode === 'REAL').length;
  mode.textContent = real ? `${real} REAL · ${o.units.length - real} SIM` : 'SIMULATED UNITS'; mode.classList.toggle('sim', !real);
  if (!force && !changed('ov', [o.pipeline, o.alerts.length, o.impact.measured, o.pending_approvals.length, S.unit])) { updateTwin(o); return null; }
  const im = o.impact, m = im.measured, e = im.estimates;
  const u = o.units.find(x => x.id === S.unit) || o.units[0];
  const rec = u ? await api('recommend?unit=' + u.id).catch(() => null) : null;
  const stage = el('div', { class: 'stage' }, el('canvas', { id: 'twinCv' }), el('div', { class: 'clab', id: 'tT' }, el('i'), el('b', { text: '—' }), 'core · DS18B20'),
    el('div', { class: 'clab water', id: 'tM' }, el('i'), el('b', { text: '—' }), 'moisture'), el('div', { class: 'clab soil', id: 'tW' }, el('i'), el('b', { text: '—' }), 'load cell'));
  const ab = u && u.active_batch;
  const twin = el('div', { class: 'card panel' }, el('h3', {}, 'Digital twin · live', el('span', { class: 'k', text: u ? `${u.name}` : '' })), unitPicker(),
    el('div', { class: 'twin', style: { marginTop: '12px' } }, stage,
      el('div', { class: 'side2' },
        el('div', { class: 'row' }, u ? conn(u.connectivity) : '', u ? pill(u.data_mode, u.data_mode === 'REAL' ? 'b-LOW' : 'b-MEDIUM') : '', el('span', { class: 'mut sm', text: u ? `seen ${ago(u.last_seen_s)} · RSSI ${u.rssi ?? '—'} · ${u.transport || 'HTTP'}` : '' })),
        ab ? el('div', { class: 'card', style: { padding: '12px' } }, el('div', { class: 'k', text: 'ACTIVE BATCH (DRUM)' }), el('b', { style: { fontSize: '18px' }, text: ab.code }),
          el('div', { class: 'mut sm', text: `${fmt(ab.start_kg, 1)} kg in · since ${fmtT(ab.collected_at)} · intake ${ab.intake_closed_at ? 'closed' : 'open'}` }),
          el('div', { class: 'mut sm', text: `last stir ${u.minutes_since_stir != null ? (u.minutes_since_stir / 60).toFixed(1) + ' h ago' : '—'} · auto-stir every ${u.stir_interval_h} h ${u.auto_stir ? '✓' : '✗'} · auto-spray ${u.auto_spray ? '✓' : '✗'}` }),
          btn('Open batch →', () => openBatch(ab.id))) : el('div', { class: 'mut sm', text: 'No active batch in the drum.' }),
        u && u.curing_batch ? el('div', { class: 'mut sm', text: `Curing tray: ${u.curing_batch.code} · maturity estimate ${u.curing_batch.maturity ?? '—'}% (${u.curing_batch.maturity_band || ''})` }) : null,
        el('div', { class: 'k', text: 'RECOMMENDED NOW' }), recList(rec && rec.recommendations, u && u.id),
        u ? el('div', { class: 'acts' }, btn('⟳ Stir', () => doAction(u.id, 'STIR', 45, 'operator: stir now')), btn('💧 Spray 200 ml', () => doAction(u.id, 'SPRAY', 200, 'operator: spray')),
          btn('🍂 Dry leaves 1 kg', () => doAction(u.id, 'DRY_ADD', 1, 'operator: dry material')), btn('Control →', () => go('control'))) : null)));
  const pipe = el('div', { class: 'pipe4' }, ['ACTIVE', 'CURING', 'READY', 'HARVESTED'].map(s => el('div', { class: 'pcol ' + s, onclick: () => go('batches'), style: { cursor: 'none' } },
    el('h4', {}, { ACTIVE: 'Active', CURING: 'Curing', READY: 'Ready for harvest', HARVESTED: 'Harvested' }[s], el('b', { text: o.pipeline[s] || 0 })),
    el('div', { class: 'mut sm', text: { ACTIVE: 'in the drum, stirred + sensed', CURING: 'in the tray, maturing', READY: 'inspected + approved', HARVESTED: 'weighed, packed, reused or sold' }[s] }))));
  const wx = o.weather || (await api('overview')).weather;
  const alerts = el('div', { class: 'feed' }, (o.alerts || []).slice(0, 12).map(a => el('div', { class: 'alert-row' }, el('span', { class: 'sv ' + a.severity, text: a.severity }),
    el('div', {}, a.msg, el('small', { text: `${a.unit_id} · ${fmtT(a.at)} · ${a.state}` })), a.state === 'OPEN' ? btn('Ack', () => act(`alerts/${a.id}/ack`, {}, 'Acknowledged')) : el('span'))));
  const hero = await roleHero(o).catch(e => (console.warn('[role]', e), null));
  const node = el('div', { class: 'grid stagger' }, hero,
    el('div', { class: 'grid g-kpi', style: { gridTemplateColumns: 'repeat(6,1fr)' } },
      kpi('Waste processed', el('span', {}, fmt(m.waste_processed_kg), el('small', { text: 'kg' })), 'load-cell weighed', '', el('span', { class: 'meas-tag', text: 'MEASURED' })),
      kpi('Compost produced', el('span', {}, fmt(m.compost_produced_kg, 1), el('small', { text: 'kg' })), 'weighed at harvest', '', el('span', { class: 'meas-tag', text: 'MEASURED' })),
      kpi('Reused · sold', el('span', {}, `${fmt(m.compost_reused_kg)} · ${fmt(m.compost_sold_kg)}`, el('small', { text: 'kg' })), 'society garden · buyers'),
      kpi('Verified revenue', inr(m.revenue_verified_rs), 'gateway-confirmed only'),
      kpi('Today', el('span', {}, fmt(o.today.intake_kg, 1), el('small', { text: 'kg in' })), `${fmt(o.today.readings)} readings · ${o.today.actions} actions`),
      kpi('CO₂e avoided', el('span', {}, fmt(e.co2e_avoided_kg), el('small', { text: 'kg' })), `× ${im.factors.co2e_per_kg_diverted} kg/kg factor`, 'est', el('span', { class: 'est-tag', text: 'ESTIMATE' }))),
    isAdmin ? null : twin,
    el('div', { class: 'grid g-2' }, panel('Batch pipeline', 'database-enforced lifecycle', pipe,
      o.pending_approvals.length ? el('div', { class: 'notice', style: { marginTop: '12px' } }, `${o.pending_approvals.length} harvest approval(s) waiting for a second person → `, btn('Quality', () => go('quality'))) : null),
      panel('Weather at the society', wx && wx.source, wx && !wx.error ? el('div', { class: 'wx' }, el('b', { class: 'num', text: `${wx.temp ?? '—'}°` }), el('div', {}, el('div', { text: `${wx.desc} · humidity ${wx.humidity ?? '—'}%` }),
        el('div', { class: 'mut sm', text: `rain now ${wx.rain_mm ?? 0} mm · next 3 days ${wx.rain_3d_mm} mm · wind ${wx.wind} km/h` })), el('div', { class: 'tip2', text: wx.tip })) : el('div', { class: 'mut sm', text: (wx && wx.error) || 'Weather unavailable' }))),
    el('div', { class: 'grid g-2' }, panel('Alerts', `${S.openAlerts} open`, alerts.children.length ? alerts : el('div', { class: 'mut sm', text: 'No alerts.' })),
      panel('Units', `${o.units.length} in scope`, tbl([['Unit', x => el('b', { text: x.id })], ['Society', x => x.society], ['Status', x => conn(x.connectivity)], ['Data', x => pill(x.data_mode, x.data_mode === 'REAL' ? 'b-LOW' : 'b-MEDIUM')],
        ['Core', x => x.drum ? `${x.drum.temp_c ?? '—'} °C` : '—'], ['Moist.', x => x.drum ? `${x.drum.moisture_pct ?? '—'}%` : '—'], ['Batch', x => x.active_batch ? x.active_batch.code : '—']],
        o.units.map(x => ({ ...x, _click: () => { S.unit = x.id; go('sensors'); } }))))));
  requestAnimationFrame(() => mountTwin(o));
  return node;
};
function mountTwin(o) {
  const cv = $('#twinCv'); if (!cv) return;
  if (S.core) S.core.stop();
  S.core = createCore(cv, { labels: { temp: $('#tT'), moist: $('#tM'), weight: $('#tW') } });
  updateTwin(o);
}
function updateTwin(o) {
  const u = (o.units || S.units).find(x => x.id === S.unit); if (!u || !S.core) return;
  const d = S.live[u.id] || u.drum || {};
  const t_ = d.t ?? d.temp_c, m = d.m ?? d.moisture_pct, w = d.w ?? d.weight_kg;
  S.core.set({ temp: t_, moist: m, weight: w });
  const T = $('#tT b'), M = $('#tM b'), W = $('#tW b');
  if (T) { T.textContent = `${t_ ?? '—'} °C`; $('#tT').style.setProperty('--c', `rgb(${tempColor(t_).map(v => Math.round(v * 255)).join(',')})`); }
  if (M) M.textContent = `${m ?? '—'} %`; if (W) W.textContent = `${w ?? '—'} kg`;
}

R.sensors = async () => {
  await loadUnits();
  const u = S.units.find(x => x.id === S.unit); if (!u) return el('div', { class: 'card' }, 'No units in your scope.');
  const d = await api(`units/${u.id}/readings?hours=${S.hours}&chamber=${S.chamber}`);
  const flags = d.rows.filter(r => r.flags && r.flags !== '[]').length;
  const ctl = el('div', { class: 'row', style: { flexWrap: 'wrap', gap: '10px' } }, unitPicker(),
    el('div', { class: 'unitpick' }, ['DRUM', 'CURE'].map(c => el('button', { class: S.chamber === c ? 'on' : '', type: 'button', onclick: () => { S.chamber = c; refresh(true); } }, c === 'DRUM' ? 'Drum (active)' : 'Curing tray'))),
    el('div', { class: 'unitpick' }, [6, 24, 72, 24 * 14].map(h => el('button', { class: S.hours === h ? 'on' : '', type: 'button', onclick: () => { S.hours = h; refresh(true); } }, h < 48 ? h + ' h' : h / 24 + ' d'))));
  const last = d.rows[d.rows.length - 1] || {};
  return el('div', { class: 'grid stagger' }, el('div', { class: 'card' }, ctl),
    el('div', { class: 'grid g-kpi' }, kpi('Core temperature', `${last.temp_c ?? '—'} °C`, 'thermophilic band 45–65 °C'), kpi('Moisture', `${last.moisture_pct ?? '—'} %`, 'target band 45–60 %'),
      kpi('Weight', `${last.weight_kg ?? '—'} kg`, S.chamber === 'DRUM' ? 'load cell under the drum' : 'tray weighed at harvest'), kpi('Readings', fmt(d.total), `${flags} flagged · ${conn(u.connectivity).textContent} · ${u.data_mode}`)),
    panel('Core temperature', 'DS18B20 · °C', lineChart(d.rows, 'temp_c', { color: '#FF9F43', band: [45, 65], unit: '°', label: 'temperature' })),
    panel('Moisture', 'capacitive probe, calibrated · %', lineChart(d.rows, 'moisture_pct', { color: '#4FC3F7', band: [45, 60], unit: '%', label: 'moisture' })),
    S.chamber === 'DRUM' ? panel('Weight in drum', 'load cell + HX711 · kg', lineChart(d.rows, 'weight_kg', { color: '#C98B5B', unit: '', label: 'weight' })) : null,
    panel('Data quality', 'faults detected at ingest', el('p', { class: 'mut sm', text: 'Each packet is checked on arrival: DS18B20 disconnected (−127 °C) or power-on reset (85 °C), moisture ADC at its rails, negative or impossible weight drops, robust z-score anomalies, and stale or offline units. Flagged values are excluded from the estimates, never silently "fixed".' }),
      tbl([['When', r => fmtT(r.at)], ['Temp', r => r.temp_c ?? '—'], ['Moist.', r => r.moisture_pct ?? '—'], ['Flags', r => r.flags]], d.rows.filter(r => r.flags && r.flags !== '[]').slice(-12).reverse())));
};

R.control = async () => {
  await loadUnits();
  const u = S.units.find(x => x.id === S.unit); if (!u) return el('div', { class: 'card' }, 'No units in your scope.');
  const [lock, cmds, rec] = await Promise.all([api(`units/${u.id}/lock`), api(`units/${u.id}/commands`), api('recommend?unit=' + u.id)]);
  const full = await api('units/' + u.id);
  const U = full.unit;
  const chk = l => el('div', { class: 'chks' }, l.checks.map(c => el('div', { class: 'c' + (c.ok ? '' : ' no') }, el('b', { text: c.ok ? '✓' : '✗' }), el('span', { class: 'r', text: c.rule }), el('em', { text: c.why }))));
  const ml = inp({ type: 'number', value: 200, min: 50, max: 800, step: 50 }), sec = inp({ type: 'number', value: U.stir_seconds, min: 5, max: 120 }), dry = inp({ type: 'number', value: 1, min: .2, max: 10, step: .2 });
  const setF = (k, attrs) => { const i = inp({ type: 'number', value: U[k], ...attrs }); i.dataset.k = k; return i; };
  const sets = [['stir_interval_h', 'Stir every (h)', { min: 1, max: 24, step: .5 }], ['stir_seconds', 'Stir run (s)', { min: 5, max: 120 }], ['spray_max_ml', 'Max per spray (ml)', { min: 50, max: 800 }],
    ['water_day_max_ml', 'Max water / day (ml)', { min: 200, max: 4000 }], ['moist_dry_raw', 'Moisture ADC dry', { min: 2000, max: 4000 }], ['moist_wet_raw', 'Moisture ADC wet', { min: 500, max: 2500 }]].map(([k, l, a]) => field(l, setF(k, a)));
  const tg = (k, label) => { const c = el('input', { type: 'checkbox' }); c.checked = !!U[k]; c.dataset.k = k; return el('label', { class: 'toggle' }, c, label); };
  const toggles = [tg('auto_stir', 'AUTO-STIR'), tg('auto_spray', 'AUTO-SPRAY')];
  const saveSettings = () => { const b = {}; $$('#view [data-k]').forEach(i => { b[i.dataset.k] = i.type === 'checkbox' ? (i.checked ? 1 : 0) : +i.value; }); act(`units/${u.id}/settings`, b, 'Unit settings saved (audited)'); };
  const inj = [['dry', '☀ Dry spell'], ['wet', '🌧 Monsoon soak'], ['hot', '🔥 Overheat'], ['fault', '⚡ Probe unplugged'], ['moist_fault', '⚡ Moisture ADC rail'], ['lid', '🔓 Lid open'], ['unlid', '🔒 Lid closed'], ['offline', '📴 Unit offline'], ['online', '📶 Back online'], ['clear', '↺ Clear all']];
  return el('div', { class: 'grid stagger' }, el('div', { class: 'card' }, unitPicker(), el('div', { class: 'row', style: { marginTop: '10px' } }, conn(u.connectivity), pill(u.data_mode), el('span', { class: 'mut sm', text: `${U.fw || ''} · key …${U.key_hint || ''} · ${U.transport || 'HTTP'}` }))),
    el('div', { class: 'grid g-2e' },
      panel('Stir', 'motor relay · server + device interlocks', chk(lock.STIR), el('div', { class: 'ctlrow', style: { marginTop: '12px' } }, field('Run (s)', sec), btn('⟳ Stir now', () => doAction(u.id, 'STIR', +sec.value, 'operator: manual stir'), 'btn pri'))),
      panel('Spray water', 'pump relay · capped + re-checked', chk(lock.SPRAY), el('div', { class: 'ctlrow', style: { marginTop: '12px' } }, field('Water (ml)', ml), btn('💧 Spray', () => doAction(u.id, 'SPRAY', +ml.value, 'operator: manual spray'), 'btn pri')))),
    el('div', { class: 'grid g-2e' },
      panel('Recommended now', 'rules engine v' + ((await api('settings')).rules_version), recList(rec.recommendations, u.id),
        el('div', { class: 'ctlrow', style: { marginTop: '12px' } }, field('Dry material added (kg)', dry), btn('🍂 Log dry leaves', () => doAction(u.id, 'DRY_ADD', +dry.value, 'operator: dry leaves')), btn('🌬 Opened vents', () => doAction(u.id, 'AIRFLOW', null, 'operator: airflow')))),
      panel('Unit settings', 'audited · bounded', el('div', { class: 'ctlrow' }, ...sets), el('div', { class: 'row', style: { marginTop: '10px' } }, ...toggles, btn('Save settings', saveSettings, 'btn sm pri')),
        isAdmin || isSoc ? el('div', { style: { marginTop: '10px' } }, btn('🔑 Rotate device key', async () => { const r = await act(`units/${u.id}/rotate-key`, {}); if (r) toast(`New secret (shown once): ${r.secret}`, { title: 'Paste into secrets.h', ms: 20000 }); })) : null)),
    panel('Demo: make the world misbehave', 'SIMULATED units only', el('p', { class: 'mut sm', text: 'Watch the readings, alerts, auto-actions, interlocks and re-checks respond. Injections never touch a real device.' }),
      el('div', { class: 'acts' }, inj.map(([k, l]) => btn(l, () => act(`units/${u.id}/inject`, { kind: k }, `Injected: ${l}`), 'bigbtn' + (['fault', 'moist_fault', 'offline', 'hot'].includes(k) ? ' warn' : ''))))),
    panel('Command log', 'queued → sent → done / refused · moisture re-check', tbl([['When', a => fmtT(a.requested_at)], ['Kind', a => el('b', { text: a.kind })], ['Amount', a => a.amount != null ? `${a.amount} ${a.unit_label || ''}` : '—'],
      ['Status', a => pill(a.status, a.status === 'REFUSED' ? 'b-CRITICAL' : a.status === 'DONE' || a.status === 'MANUAL_DONE' ? 'b-LOW' : 'b-MEDIUM')], ['By', a => a.requested_by + (a.auto ? ' (auto)' : '')],
      ['Why / interlock', a => a.status === 'REFUSED' ? (JSON.parse(a.interlocks || '{}').checks || []).filter(c => !c.ok).map(c => c.rule).join(', ') || a.reason : a.reason], ['Re-check', a => a.recheck_result || '—']], cmds.actions)));
};

R.intake = async () => {
  await loadUnits();
  const u = S.units.find(x => x.id === S.unit); if (!u) return el('div', { class: 'card' }, 'No units.');
  const bl = (await api('batches')).batches.filter(b => b.unit_id === u.id);
  const ab = bl.find(b => b.stage === 'ACTIVE');
  const d = ab ? await api('batches/' + ab.id) : null;
  const kg = inp({ type: 'number', step: .05, min: .05, max: 60, placeholder: 'e.g. 2.4' }), rej = inp({ type: 'number', step: .05, min: 0, value: 0 });
  const wing = el('select', { class: 'inp sm' }, (ME.society ? ['A', 'B', 'C', 'D'] : ['A', 'B', 'C', 'D', 'E']).map(w => el('option', { value: w, text: 'Wing ' + w })));
  const wtype = el('select', { class: 'inp sm' }, ['vegetable peels', 'fruit peels', 'tea leaves', 'coffee grounds', 'flowers', 'eggshells', 'cooked food (small)', 'dry leaves'].map(w => el('option', { value: w, text: w })));
  const CONT = ['plastic', 'glass', 'metal', 'foil', 'sanitary', 'thermocol', 'e-waste'];
  const picked = new Set();
  const chips = el('div', { class: 'chipset' }, CONT.map(c => el('button', { type: 'button', onclick: e => { picked.has(c) ? picked.delete(c) : picked.add(c); e.target.classList.toggle('on'); } }, c)));
  const add = async () => { if (!ab) return; const r = await act(`batches/${ab.id}/intake`, { kg: +kg.value, rejected_kg: +rej.value, contaminants: [...picked], wing: wing.value, waste_type: wtype.value, source: 'MANUAL', idem: idem() }, 'Deposit recorded'); if (r) kg.value = ''; };
  const byWing = {}; (d ? d.intakes : []).forEach(i => { byWing[i.wing] = byWing[i.wing] || { in: 0, rej: 0 }; byWing[i.wing].in += i.accepted_kg; byWing[i.wing].rej += i.rejected_kg; });
  const maxW = Math.max(1, ...Object.values(byWing).map(v => v.in));
  // operator note: voice or text, any Indian language -> observations + recommendations (checked against the sensor)
  const note = el('textarea', { class: 'inp', style: { minHeight: '70px' }, placeholder: 'e.g. "खाद बहुत गीला है और बदबू आ रही है" or "drum me keede dikh rahe hai"' });
  const out = el('div');
  const mic = btn('🎙 Speak', () => { if (!v) return toast('Voice input needs Chrome / Edge'); mic.classList.contains('rec') ? v.stop() : v.start(); });
  const v = voiceInput((txt, fin) => { note.value = txt; if (fin) sendNote(); }, on => mic.classList.toggle('rec', on));
  const sendNote = async () => {
    if (!note.value.trim()) return;
    try { const r = await api('note', { body: { unit_id: u.id, text: note.value, lang: lang() } });
      out.replaceChildren(el('div', { class: 'row', style: { flexWrap: 'wrap', gap: '6px', margin: '8px 0' } }, el('span', { class: 'k', text: `${r.parsed.script} · confidence ${r.parsed.confidence}` }),
        ...(r.parsed.observations.length ? r.parsed.observations.map(o => pill(o, 'b-HIGH')) : [el('span', { class: 'mut sm', text: 'No compost observation recognised - saved as a note.' })])),
        r.sensor_conflict ? el('div', { class: 'notice', text: '⚠ ' + r.sensor_conflict }) : null, recList(r.recommendations, u.id), el('div', { class: 'k', style: { marginTop: '6px' }, text: r.parsed.method }));
      Sound.csfx('ok'); } catch (e) { toast(e.message, { kind: 'bad' }); }
  };
  return el('div', { class: 'grid stagger' }, el('div', { class: 'card' }, unitPicker()),
    el('div', { class: 'grid g-2' },
      panel('Record a deposit', ab ? `${ab.code} · intake ${ab.intake_closed_at ? 'CLOSED' : 'OPEN'}` : 'no active batch',
        ab && !ab.intake_closed_at ? el('div', {},
          el('div', { class: 'ctlrow' }, field('Wing', wing), field('Weight (kg)', kg), field('Kind', wtype), field('Removed (kg)', rej)),
          el('div', { class: 'k', style: { margin: '10px 0 6px' }, text: 'Contaminants removed at the bin (kept out of compost)' }), chips,
          el('div', { class: 'acts', style: { marginTop: '12px' } }, btn('＋ Add deposit', add, 'btn pri'), btn('Close intake (start processing)', () => confirm(`Close intake for ${ab.code}? No more deposits after this.`) && act(`batches/${ab.id}/close-intake`, {}, 'Intake closed')))) :
          el('div', {}, el('p', { class: 'mut sm', text: ab ? 'Intake is closed - the batch is processing. Move it to curing when the hot phase is over, then start a new batch.' : 'The drum is empty. Start a new batch to accept deposits.' }),
            !ab ? btn('Start a new batch', () => act('batches', { unit_id: u.id, source: 'All wings' }, r => `${r.batch.code} created`), 'btn pri') : btn('Open batch', () => openBatch(ab.id))),
        el('p', { class: 'mut sm', style: { marginTop: '10px' }, text: 'Accepted: ' + 'fruit & vegetable peels, tea leaves, coffee grounds, flowers, eggshells, small cooked food. Rejected: plastic, glass, metal, foil, sanitary, medicine, e-waste, thermocol.' })),
      panel('By wing', d ? `${d.intakes.length} deposits` : '', Object.keys(byWing).length ? el('div', {}, Object.entries(byWing).sort().map(([w, v]) => el('div', { class: 'hb' }, el('span', { text: 'Wing ' + w }),
        el('span', { class: 't' }, el('i', { style: { width: (v.in / maxW * 100) + '%', background: 'var(--neon)' } })), el('span', { class: 'v', text: `${fmt(v.in, 1)} kg${v.rej ? ' · ✗' + fmt(v.rej, 2) : ''}` })))) : el('div', { class: 'mut sm', text: 'No deposits yet.' }))),
    panel('Operator note · voice or text, any Indian language', 'rule-based, shows its matched words', note, el('div', { class: 'acts', style: { marginTop: '8px' } }, btn('Analyse note', sendNote, 'btn sm pri'), mic), out),
    d ? panel('Recent deposits', ab.code, tbl([['When', i => fmtT(i.at)], ['Wing', i => i.wing], ['Kind', i => i.waste_type], ['Accepted', i => `${i.accepted_kg} kg`], ['Removed', i => i.rejected_kg ? `${i.rejected_kg} kg (${JSON.parse(i.contaminants || '[]').join(', ')})` : '—'], ['Source', i => i.source]], d.intakes.slice().reverse().slice(0, 30))) : null);
};

R.batches = async force => {
  const bs = (await api('batches')).batches;
  if (!force && !changed('bs', bs.map(b => [b.id, b.stage, b.maturity]))) return null;
  const col = s => el('div', { class: 'pcol ' + s }, el('h4', {}, { ACTIVE: 'Active', CURING: 'Curing', READY: 'Ready for harvest', HARVESTED: 'Harvested' }[s], el('b', { text: bs.filter(b => b.stage === s).length })),
    bs.filter(b => b.stage === s).slice(0, 8).map(b => el('button', { class: 'bcard', type: 'button', onclick: () => openBatch(b.id) }, el('div', { class: 'c' }, b.code, el('span', { class: 'mut', text: b.area })),
      el('div', { class: 'm', text: `${fmt(b.start_kg, 1)} kg in${b.final_kg ? ' → ' + b.final_kg + ' kg out' : ''} · ${b.society}` }),
      s === 'CURING' || s === 'ACTIVE' ? el('div', { class: 'mbarx', title: 'maturity estimate' }, el('i', { style: { width: (b.maturity || 0) + '%' } })) : null,
      el('div', { class: 'm', text: s === 'READY' ? `grade ${b.grade} · approved by ${b.approved_by}` : s === 'HARVESTED' ? `yield ${b.final_kg && b.start_kg ? Math.round(b.final_kg / b.start_kg * 100) : '—'}%` : `maturity est. ${b.maturity ?? '—'}% · ${b.maturity_band || ''}` }))));
  return el('div', { class: 'grid stagger' }, el('div', { class: 'pipe4' }, ['ACTIVE', 'CURING', 'READY', 'HARVESTED'].map(col)),
    panel('All batches', `${bs.length}`, tbl([['Code', b => el('b', { text: b.code })], ['Society', b => b.society], ['Stage', b => pill(b.stage)], ['In', b => `${fmt(b.start_kg, 1)} kg`],
      ['Maturity (est.)', b => b.maturity != null ? `${b.maturity}%` : '—'], ['Predicted', b => b.predicted_kg ? `${b.predicted_kg} kg` : '—'], ['Measured', b => b.final_kg ? `${b.final_kg} kg` : '—'], ['Grade', b => b.grade || '—'], ['Data', b => b.synthetic ? 'DEMO' : 'REAL']],
      bs.map(b => ({ ...b, _click: () => openBatch(b.id) })))));
};

R.quality = async () => {
  const [ap, bs] = await Promise.all([api('approvals'), api('batches')]);
  const pend = ap.approvals.filter(a => a.decision === 'PENDING');
  const curing = bs.batches.filter(b => b.stage === 'CURING' || b.stage === 'READY');
  return el('div', { class: 'grid stagger' },
    panel('Waiting for a second person', 'maker-checker + one-time code', pend.length ? el('div', { class: 'grid' }, pend.map(a => approvalCard(a))) : el('div', { class: 'mut sm', text: 'Nothing waiting. Inspect a curing batch, then request approval.' })),
    panel('Curing and ready batches', 'inspect → request → approve', tbl([['Batch', b => el('b', { text: b.code })], ['Stage', b => pill(b.stage)], ['Maturity (est.)', b => `${b.maturity ?? '—'}%`], ['Band', b => b.maturity_band || '—'], ['Grade', b => b.grade || '—']],
      curing.map(b => ({ ...b, _click: () => openBatch(b.id, 'quality') })))),
    panel('Decisions', 'append-only', tbl([['Batch', a => a.code], ['Requested by', a => a.requested_by], ['Inspector', a => a.inspector], ['Approver', a => a.approver || '—'], ['Decision', a => pill(a.decision, a.decision === 'APPROVED' ? 'b-LOW' : a.decision === 'REJECTED' ? 'b-CRITICAL' : 'b-MEDIUM')],
      ['When', a => a.decided_at ? fmtT(a.decided_at) : fmtT(a.requested_at)], ['Fingerprint', a => el('span', { class: 'fp', text: a.fingerprint ? a.fingerprint.slice(0, 16) + '…' : '—' })]], ap.approvals)));
};
function approvalCard(a) {
  const code = inp({ placeholder: '6-digit code', inputmode: 'numeric', maxlength: 6 }), note = inp({ placeholder: 'Note (required to reject)' });
  const box = el('div', {});
  const self = [a.requested_by, a.inspector].includes(ME.email);
  return el('div', { class: 'card' }, el('div', { class: 'row' }, el('b', { text: `${a.code} · grade ${a.grade}` }), pill('PENDING', 'b-MEDIUM')),
    el('div', { class: 'mut sm', text: `Inspected by ${a.inspector} · requested by ${a.requested_by} · ${fmtT(a.requested_at)}` }),
    self ? el('div', { class: 'notice', text: 'You inspected or requested this batch, so a different person must approve it (maker-checker). The server refuses you too.' }) : null,
    el('div', { class: 'ctlrow', style: { marginTop: '10px' } }, btn('Send me a code', async () => { let r = null; try { r = await api(`approvals/${a.id}/code`, { body: {} }); } catch (e) { toast(e.message, { title: 'Not allowed' }); Sound.csfx('err'); return; }   // no view refresh here: it would wipe the code box
      toast(r.demo_code ? `Demo code: ${r.demo_code} (email not configured)` : 'Code sent to your email', { title: 'One-time code' }); if (r) box.replaceChildren(r.demo_code ? el('div', { class: 'democode', text: `DEMO CODE (email not configured): ${r.demo_code}` }) : el('div', { class: 'mut sm', text: 'Code sent to your email.' })); }),
      field('Code', code), field('Note', note), btn('✓ Approve', () => act(`approvals/${a.id}/decide`, { decision: 'APPROVED', code: code.value, note: note.value }, r => `Approved · fingerprint ${String(r.fingerprint).slice(0, 12)}…`), 'btn pri'),
      btn('✗ Reject', () => act(`approvals/${a.id}/decide`, { decision: 'REJECTED', note: note.value }, 'Rejected - batch stays curing'), 'btn danger')), box);
}

R.inventory = async () => {
  const inv = await api('inventory');
  return el('div', { class: 'grid stagger' },
    inv.harvestable.length ? panel('Harvested, not yet packed', '', el('div', { class: 'acts' }, inv.harvestable.map(b => btn(`📦 Pack ${b.code} (${b.final_kg} kg) in 5 kg bags`, () => act(`batches/${b.id}/pack`, { bag_kg: 5 }, r => `${r.lot.code} packed`), 'btn pri')))) : null,
    panel('Lots', `${inv.lots.length}`, tbl([['Lot', l => el('b', { text: l.code })], ['Batch', l => l.batch], ['Grade', l => l.grade || '—'], ['Packed', l => `${l.kg} kg · ${l.bags} × ${l.bag_kg} kg`],
      ['In stock', l => el('b', { class: 'num', text: `${l.kg_left} kg` })], ['Status', l => pill(l.status)], ['', l => el('div', { class: 'acts' }, l.kg_left > 0.4 ? btn('Reuse…', () => reuseDialog(l)) : null,
        l.kg_left > 0.4 && (isSoc || isAdmin) ? btn('List for sale', () => act(`lots/${l.id}/list`, {}, 'Listed at the indicative price')) : null, l.kg_left > 0.4 ? btn('Buyers…', () => matches(l)) : null)]], inv.lots)),
    panel('Internal reuse (society garden etc.)', `${fmt(inv.reuse.reduce((s, r) => s + r.kg, 0), 1)} kg`, tbl([['When', r => fmtT(r.at)], ['Lot', r => r.lot], ['Kg', r => r.kg], ['Purpose', r => r.purpose], ['By', r => r.by_user]], inv.reuse)));
};
function reuseDialog(l) {
  const kg = prompt(`Kg of ${l.code} reused inside the society (max ${l.kg_left}):`, Math.min(5, l.kg_left)); if (!kg) return;
  const purpose = prompt('Purpose:', 'Society garden / podium planters') || 'Society garden';
  act(`lots/${l.id}/reuse`, { kg: +kg, purpose }, 'Reuse recorded');
}
async function matches(l) {
  const r = await api(`lots/${l.id}/matches`, { body: {} }).catch(e => ({ matches: [], err: e.message }));
  openDrawer(`Buyers for ${l.code}`, el('div', {}, el('p', { class: 'mut sm', text: 'Score = distance 35 + demand fit 25 + grade fit 20 + price fit 15 + repeat buyer 5. Prices are indicative (configurable table), not live market quotes.' }),
    ...r.matches.map((m, i) => el('div', { class: 'card', style: { marginTop: '10px' } }, el('div', { class: 'row' }, el('b', { text: `#${i + 1} ${m.name}` }), el('span', { class: 'pill b-LOW', text: `${m.score}/100` })),
      el('div', { class: 'mut sm', text: `${m.kind} · ${m.area} · ${m.km} km · suggest ${m.suggest_kg} kg at ₹${m.price.per_kg}/kg (${m.price.basis})` }), el('ul', { class: 'mut sm', style: { margin: '6px 0 0 18px' } }, m.why.map(w => el('li', { text: w })))))));
}

R.market = async () => {
  const m = await api('market');
  const flow = { PLACED: ['CONFIRMED', 'CANCELLED'], CONFIRMED: ['CANCELLED'], PAID: ['DISPATCHED'], DISPATCHED: ['DELIVERED'] };
  return el('div', { class: 'grid stagger' },
    panel('Open listings', `${m.listings.length}`, tbl([['Lot', l => el('b', { text: l.lot })], ['Batch', l => el('a', { href: '/p/' + l.batch, target: '_blank', text: l.batch })], ['Society', l => l.society], ['Grade', l => l.grade],
      ['Available', l => `${fmt(l.kg_listed, 1)} kg`], ['Price', l => `₹${l.price_per_kg}/kg`], ['Basis', l => el('span', { class: 'mut sm', text: l.price_basis })]], m.listings)),
    panel('Orders', 'PAID is set only by a verified gateway webhook', tbl([['Order', o => el('b', { text: o.code })], ['Buyer', o => `${o.buyer} · ${o.buyer_area}`], ['Lot', o => o.lot], ['Kg', o => o.kg], ['Amount', o => inr(o.amount, 2)],
      ['Status', o => pill(o.status, o.status === 'PAID' || o.status === 'DELIVERED' ? 'b-LOW' : o.status === 'CANCELLED' ? 'b-CRITICAL' : 'b-MEDIUM')], ['Receipt', o => o.receipt_no || '—'],
      ['', o => el('div', { class: 'acts' }, (flow[o.status] || []).map(s => btn(s.toLowerCase(), () => act(`orders/${o.id}/status`, { to: s }, `${o.code} → ${s}`))))]], m.orders)),
    panel('Buyers', 'each has a private no-account link', tbl([['Buyer', b => el('b', { text: b.name })], ['Type', b => b.kind], ['Area', b => b.area], ['Demand', b => `${b.demand_kg_month} kg/mo`], ['Pays up to', b => `₹${b.max_price}/kg`], ['Needs', b => 'grade ' + b.min_grade + '+'],
      ['Contact', b => b.contact_masked], ['Link', b => el('div', { class: 'acts' }, btn('Copy', () => { navigator.clipboard && navigator.clipboard.writeText(location.origin + b.link); toast('Buyer link copied'); }), el('a', { class: 'btn sm', href: b.link, target: '_blank', text: 'Open' }))]], m.buyers),
      isSoc || isAdmin ? addBuyerForm() : null));
}
function addBuyerForm() {
  const f = { name: inp({ placeholder: 'Name' }), kind: inp({ placeholder: 'Nursery / farmer / gardener' }), area: inp({ placeholder: 'Area' }), lat: inp({ type: 'number', step: .0001, placeholder: '19.11' }),
    lon: inp({ type: 'number', step: .0001, placeholder: '72.90' }), demand_kg_month: inp({ type: 'number', placeholder: '50' }), max_price: inp({ type: 'number', placeholder: '12' }) };
  return el('div', { style: { marginTop: '12px' } }, el('div', { class: 'k', text: 'ADD A BUYER' }), el('div', { class: 'ctlrow' }, ...Object.entries(f).map(([k, i]) => field(k.replace(/_/g, ' '), i)),
    btn('Add', () => act('buyers', Object.fromEntries(Object.entries(f).map(([k, i]) => [k, i.type === 'number' ? +i.value : i.value])), r => `Added - private link ${r.link}`), 'btn pri')));
}

R.impact = async () => {
  const [im, fl] = await Promise.all([api('impact'), api('fleet')]);
  const m = im.measured, e = im.estimates, f = im.factors;
  const maxP = Math.max(1, ...fl.societies.map(s => s.processed_kg));
  return el('div', { class: 'grid stagger' },
    el('div', { class: 'grid g-kpi' }, kpi('Waste processed', `${fmt(m.waste_processed_kg)} kg`, 'sum of load-cell intakes', '', el('span', { class: 'meas-tag', text: 'MEASURED' })),
      kpi('Compost produced', `${fmt(m.compost_produced_kg, 1)} kg`, 'weighed harvests', '', el('span', { class: 'meas-tag', text: 'MEASURED' })), kpi('Reused in society', `${fmt(m.compost_reused_kg, 1)} kg`, 'recorded reuse'),
      kpi('Sold', `${fmt(m.compost_sold_kg, 1)} kg`, `${inr(m.revenue_verified_rs)} gateway-verified`)),
    el('div', { class: 'grid g-kpi' }, kpi('Contaminants kept out', `${fmt(m.contaminants_removed_kg, 1)} kg`, 'removed at the bin'),
      kpi('CO₂e avoided', `${fmt(e.co2e_avoided_kg)} kg`, `processed × ${f.co2e_per_kg_diverted}`, 'est', el('span', { class: 'est-tag', text: 'ESTIMATE' })),
      kpi('Landfill diverted', `${fmt(e.landfill_diverted_kg)} kg`, 'equals processed weight', 'est', el('span', { class: 'est-tag', text: 'ESTIMATE' })),
      kpi('Tipper trips avoided', fmt(e.truck_trips_avoided, 2), `${f.truck_kg} kg per trip`, 'est', el('span', { class: 'est-tag', text: 'ESTIMATE' }))),
    panel('By society', 'measured kg processed / produced', el('div', {}, fl.societies.map(s => el('div', { class: 'hb' }, el('span', { text: s.name }), el('span', { class: 't' }, el('i', { style: { width: (s.processed_kg / maxP * 100) + '%', background: 'var(--neon)' } })),
      el('span', { class: 'v', text: `${fmt(s.processed_kg)} / ${fmt(s.produced_kg, 1)} kg` }))))),
    panel('How we count', 'honesty rules', el('p', { class: 'mut sm', text: im.label }), el('p', { class: 'mut sm', text: `The CO₂e factor (${f.co2e_per_kg_diverted} kg per kg diverted) is an order-of-magnitude figure from IPCC first-order-decay defaults for food waste in unmanaged landfill. It depends on the site, so change it in Settings before quoting it. Measured weights come only from the load cell and harvest scale.` })));
};

R.fleet = async force => {
  if (!force && $('#fleetMap')) return null;            // the live layer keeps the map fresh; never rebuild it on a poll
  if (S.flive) { S.flive.stop(); S.flive = null; }
  const fl = await api('fleet');
  const box = el('div', { id: 'fleetMap' });
  const node = el('div', { class: 'grid stagger' }, panel('Every unit and buyer', 'satellite + OSM buildings', box),
    panel('Societies', `${fl.societies.length}`, tbl([['Society', s => el('b', { text: s.name })], ['Area', s => s.area], ['Flats', s => s.flats], ['Units', s => s.units.map(u => `${u.id} ${u.connectivity}`).join(', ')],
      ['Processed', s => `${fmt(s.processed_kg)} kg`], ['Produced', s => `${fmt(s.produced_kg, 1)} kg`], ['Pilot', s => s.pilot ? '★' : '']], fl.societies)));
  requestAnimationFrame(async () => {
    const map = await makeMap(box, { center: [72.89, 19.1], zoom: 10.8, pitch: 45, bearing: -10, style: satelliteCityStyle({ dim: true }), terrain: false, maxDpr: 1, loadTimeout: 7000 }).catch(() => null);
    if (!map) { box.replaceChildren(el('div', { class: 'mut sm', style: { padding: '20px' }, text: 'Map tiles unavailable offline - the table below lists every unit.' })); return; }
    S.fmap = map; const ML = window.maplibregl;
    // real-time layer: units update every 6 s, deposits ripple, rain radar + weather + AQI, e-carts on real roads (positions simulated)
    const hud = el('div', { class: 'lv-fleethud' }); box.appendChild(hud);
    S.flive = attachLive(map, { hud, labels: true, onUnit: u => { S.unit = u.id; go('sensors'); } });
    fl.buyers.forEach(b => new ML.Marker({ element: el('div', { class: 'fmk buyer' }) }).setLngLat([b.lon, b.lat]).setPopup(new ML.Popup({ className: 'compostiq-pop', offset: 10 }).setHTML(`<b>${b.name}</b><br>${b.kind} · ${b.area}<br>${b.demand_kg_month} kg/month`)).addTo(map));
  });
  return node;
};

R.alerts = async () => {
  const a = (await api('alerts')).alerts;
  return el('div', { class: 'grid stagger' }, panel('Alerts', `${a.filter(x => x.state === 'OPEN').length} open`,
    el('div', { class: 'feed', style: { maxHeight: 'none' } }, a.map(x => el('div', { class: 'alert-row' }, el('span', { class: 'sv ' + x.severity, text: x.severity }), el('div', {}, x.msg, el('small', { text: `${x.kind} · ${x.unit_id} · ${fmtT(x.at)} · ${x.state}${x.by_user ? ' by ' + x.by_user : ''}` })),
      el('div', { class: 'acts' }, x.state === 'OPEN' ? btn('Ack', () => act(`alerts/${x.id}/ack`, {}, 'Acknowledged')) : null, x.state !== 'RESOLVED' ? btn('Resolve', () => act(`alerts/${x.id}/resolve`, {}, 'Resolved')) : null))))));
};

R.replay = async force => { if (!force && $('#view .replay')) return null; const n = replayView(); S.replay = n; return n; };
{ const _imp = R.impact; R.impact = async f => { const n = await _imp(f); if (n && !n.querySelector('.whatif')) n.appendChild(whatIf()); return n; }; }
R.lab = async () => {
  const r = await api('testlab');
  const pc = (a, b) => `${a}/${b}`;
  return el('div', { class: 'grid stagger' },
    el('div', { class: 'labres' }, kpi('Interlocks', pc(r.interlocks.passed, r.interlocks.total), 'must be 100%'), kpi('Moisture maths', pc(r.moisture_math.passed, r.moisture_math.total), 'lands on target ±0.6'),
      kpi('Fault detection', `${Math.round(r.faults.recall * 100)}%`, `precision ${Math.round(r.faults.precision * 100)}%`), kpi('Maturity (synthetic)', `${Math.round(r.maturity.accuracy * 100)}%`, `precision ${r.maturity.precision} · recall ${r.maturity.recall}`, 'est'),
      kpi('Indian-language notes', pc(r.notes.passed, r.notes.total), '8 languages')),
    panel('Interlock suite', 'expected vs got', tbl([['Case', c => c.case], ['Kind', c => c.kind], ['Expected', c => c.expected], ['Got', c => c.got], ['Pass', c => c.pass ? '✓' : '✗'], ['Rules that blocked', c => c.failed_rules.join(', ')]], r.interlocks.cases)),
    panel('Maturity benchmark', 'honest labels', el('p', { class: 'mut sm', text: r.maturity.label_rule }), el('p', { class: 'mut sm', text: r.maturity.honesty }),
      el('div', { class: 'mono sm', text: `TP ${r.maturity.tp} · FP ${r.maturity.fp} · FN ${r.maturity.fn} · TN ${r.maturity.tn} · n=${r.maturity.n}` })),
    panel('Operator notes', 'Hindi · Marathi · Hinglish · Bengali · Telugu · Tamil · Gujarati · Kannada', tbl([['Note', c => c.text], ['Expected', c => c.expected.join(', ') || '—'], ['Got', c => c.got.join(', ') || '—'], ['Pass', c => c.pass ? '✓' : '✗']], r.notes.cases)));
};

R.audit = async () => {
  const a = await api('audit');
  return el('div', { class: 'grid stagger' }, panel('Audit chain', a.verify.ok ? `✓ intact · ${a.verify.blocks} blocks` : `✗ BROKEN at ${a.verify.broken_at}`,
    el('div', { class: 'acts', style: { marginBottom: '10px' } }, el('a', { class: 'btn sm', href: '/api/audit.csv', text: 'Download CSV' }), el('span', { class: 'fp', text: 'head ' + (a.verify.head || '') })),
    tbl([['#', r => r.id], ['When', r => fmtT(r.at)], ['Actor', r => r.actor], ['Role', r => r.role], ['Action', r => el('b', { text: r.action })], ['Entity', r => `${r.entity} ${r.entity_id}`], ['Hash', r => el('span', { class: 'fp', text: r.hash.slice(0, 14) + '…' })]], a.rows)));
};

R.settings = async () => {
  const [s, st] = await Promise.all([api('settings'), api('selftest')]);
  const users = isAdmin || isSoc ? await api('users').catch(() => ({ users: [] })) : { users: [] };
  const nu = { email: inp({ placeholder: 'email' }), name: inp({ placeholder: 'name' }), password: inp({ type: 'password', placeholder: '8+ chars' }) };
  const role = el('select', { class: 'inp sm' }, ['OPERATOR', 'SOCIETY_ADMIN', 'BUYER'].map(r => el('option', { value: r, text: r })));
  return el('div', { class: 'grid stagger' },
    el('div', { class: 'grid g-2e' }, panel('Rules engine', 'v' + s.rules_version, tbl([['Rule', r => r[0]], ['Value', r => String(r[1])]], Object.entries(s.rules))),
      panel('System self-test', st.ok ? 'all green' : 'check items', tbl([['Check', c => c.check], ['OK', c => c.ok ? '✓' : '✗'], ['Detail', c => el('span', { class: 'mut sm', text: typeof c.detail === 'object' ? JSON.stringify(c.detail) : String(c.detail) })]], st.checks))),
    el('div', { class: 'grid g-2e' }, panel('Indicative prices', '₹/kg bulk · configurable', tbl([['Grade', r => r[0]], ['₹/kg', r => r[1]]], Object.entries(s.price_table))),
      panel('Impact factors', 'estimates only', tbl([['Factor', r => r[0]], ['Value', r => r[1]]], Object.entries(s.impact_factors)), el('p', { class: 'mut sm', text: `Data retention: raw readings older than ${s.retention_days} days roll up to hourly averages. The batch trail keeps the summary.` }))),
    panel('Inspection checklist', 'mandatory items must pass', tbl([['Key', c => c[0]], ['Check', c => c[1]], ['Mandatory', c => c[2] ? 'yes' : 'optional']], s.checks)),
    isAdmin || isSoc ? panel('People', `${users.users.length}`, tbl([['Email', u => u.email], ['Name', u => u.name], ['Role', u => u.role], ['Society', u => u.society_id || '—'], ['Since', u => fmtT(u.created_at)]], users.users),
      el('div', { class: 'ctlrow', style: { marginTop: '10px' } }, ...Object.entries(nu).map(([k, i]) => field(k, i)), field('role', role),
        btn('Add person', () => act('users', { email: nu.email.value, name: nu.name.value, password: nu.password.value, role: role.value }, 'Added'), 'btn pri'))) : null,
    panel('Connect a real ESP32', 'firmware/compostiq_unit', el('p', { class: 'mut sm', text: 'Flash firmware/compostiq_unit/compostiq_unit.ino, set the Wi-Fi, server URL, unit ID and device secret (Control → Rotate device key) in secrets.h, then run python dev_server.py --phone. Signed readings switch the unit from SIM to REAL. To test without hardware, run python tools/device_sim.py --unit U03.' }),
      el('a', { class: 'btn sm', href: '/firmware/compostiq_unit/README.md', target: '_blank', text: 'Wiring + protocol →' })));
};

// ---------------- batch drawer ----------------
let curB = null;
function openDrawer(title, body) { $('#dh').replaceChildren(el('h2', { text: title }), el('span', { class: 'sp', style: { flex: 1 } }), btn('✕', closeBatch)); $('#db').replaceChildren(body); $('#drawer').classList.add('on'); }
function closeBatch() { $('#drawer').classList.remove('on'); curB = null; }
async function openBatch(id, tab = 'summary') {
  try { const d = await api('batches/' + id); curB = { id, tab, d }; renderBatch(); $('#drawer').classList.add('on'); Sound.csfx('tap'); } catch (e) { toast(e.message, { kind: 'bad' }); }
}
async function reloadBatch() { if (!curB) return; curB.d = await api('batches/' + curB.id); renderBatch(); }
function renderBatch() {
  const { d } = curB, b = d.batch, c = d.computed;
  $('#dh').replaceChildren(el('div', {}, el('div', { class: 'k', text: `${d.society.name} · ${d.unit.id}${b.synthetic ? ' · DEMO' : ''}` }), el('h2', { text: b.code })), pill(b.stage, b.stage === 'READY' ? 'b-LOW' : b.stage === 'HARVESTED' ? '' : 'b-MEDIUM'),
    el('span', { style: { flex: 1 } }), btn('✕', closeBatch));
  const tabs = [['summary', 'Summary'], ['trail', 'Trail'], ['readings', 'Readings'], ['quality', 'Quality'], ['harvest', 'Harvest + lots'], ['passport', 'Passport']];
  const body = el('div', {}, el('div', { class: 'tabs2' }, tabs.map(([k, l]) => el('button', { class: curB.tab === k ? 'on' : '', type: 'button', onclick: () => { curB.tab = k; renderBatch(); } }, l))));
  const T = {};
  T.summary = () => el('div', {},
    el('div', { class: 'grid g-2e' }, el('div', {}, gauge(c.maturity.pct, c.maturity.band), el('div', { style: { textAlign: 'center', margin: '6px 0' } }, el('span', { class: 'stamp2 est', text: 'ESTIMATE' })),
      el('div', { class: 'mut sm', style: { textAlign: 'center' }, text: c.maturity.eta_days ? `≈ ${c.maturity.eta_days} more days (${c.maturity.eta_range[0]}–${c.maturity.eta_range[1]})` : 'Inspect now' })),
      el('div', {}, el('div', { class: 'predvs' }, el('div', {}, el('div', { class: 'k', text: 'PREDICTED OUTPUT' }), el('b', { text: `${c.prediction.kg} kg` }), el('div', { class: 'mut sm', text: `${c.prediction.lo}–${c.prediction.hi} kg` })),
        el('div', { class: 'meas' }, el('div', { class: 'k', text: 'MEASURED' }), el('b', { text: b.final_kg ? `${b.final_kg} kg` : '—' }), el('div', { class: 'mut sm', text: b.final_kg ? 'load cell at harvest' : 'not harvested yet' }))),
        el('p', { class: 'mut sm', style: { marginTop: '8px' }, text: c.prediction.why }))),
    el('div', { class: 'sec' }, el('span', { class: 'k', text: 'WHY THIS ESTIMATE' }), factorBars(c.maturity.factors), el('p', { class: 'mut sm', text: c.maturity.note })),
    d.suggestion ? el('div', { class: 'notice', style: { marginTop: '10px' } }, `Suggested next step: ${d.suggestion.to} - ${d.suggestion.why} `, d.suggestion.to === 'CURING' || d.suggestion.to === 'ACTIVE' ? btn('Move', () => stage(d.suggestion.to, d.suggestion.why)) : btn('Inspect', () => { curB.tab = 'quality'; renderBatch(); })) : null,
    d.recommendations.length ? el('div', { class: 'sec' }, el('span', { class: 'k', text: 'RECOMMENDED NOW' }), recList(d.recommendations, b.stage === 'ACTIVE' ? d.unit.id : null)) : null,
    el('div', { class: 'sec' }, el('span', { class: 'k', text: 'FACTS' }), tbl([['', r => r[0]], ['', r => r[1]]], [['Incoming waste', `${b.start_kg} kg (${JSON.parse(b.waste_types || '[]').join(', ')})`], ['Source', b.source], ['Collected', fmtT(b.collected_at)],
      ['Intake closed', b.intake_closed_at ? fmtT(b.intake_closed_at) : 'open'], ['Stage since', fmtT(b.stage_at)], ['Stirs', d.stirs], ['Sensor readings', fmt(d.readings_total)], ['Hot phase', `${c.features.hours_ge_45 ?? '—'} h ≥45 °C · best run ${c.features.hours_ge_55_run ?? '—'} h ≥55 °C`]])),
    b.stage === 'ACTIVE' ? el('div', { class: 'acts', style: { marginTop: '12px' } }, !b.intake_closed_at ? btn('Close intake', () => act(`batches/${b.id}/close-intake`, {}, 'Intake closed').then(reloadBatch)) : btn('Move to curing tray', () => stage('CURING', 'operator: hot phase over'))) : null);
  T.trail = () => { const col = { INTAKE: '#C98B5B', STIR: '#7CFF6B', SPRAY: '#4FC3F7', DRY_ADD: '#C98B5B', ALERT: '#FF5A5F', STAGE: '#D4FF5A', INSPECTION: '#FFB547', APPROVAL: '#D4FF5A', RECHECK: '#4FC3F7', HARVEST: '#D4FF5A', SOLD: '#D4FF5A', INTERLOCK: '#FF5A5F' };
    const ev = d.events.filter(e => e.kind !== 'STIR' || !e.auto).slice(0, 160);
    return el('div', {}, el('p', { class: 'mut sm', text: `${d.events.length} events (automatic stirs collapsed: ${d.stirs} total). Every event is also in the hash-chained audit log.` }),
      el('div', { class: 'tl2' }, ev.map(e => { let det = {}; try { det = JSON.parse(e.detail || '{}'); } catch (x) {}
        return el('div', { class: 'e', style: { '--c': col[e.kind] || '#7CFF6B' } }, el('small', { text: `${fmtT(e.at)} · ${e.actor || ''}${e.auto ? ' (auto)' : ''}` }), el('b', { text: e.kind.replace('_', ' ') }),
          el('div', { class: 'd', text: Object.entries(det).filter(([, v]) => v !== null && v !== '' && !(Array.isArray(v) && !v.length)).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ') })); }))); };
  T.readings = () => el('div', {}, lineChart(d.readings, 'temp_c', { color: '#FF9F43', band: [45, 65], unit: '°', h: 180, label: 'temperature' }), el('div', { style: { height: '10px' } }),
    lineChart(d.readings, 'moisture_pct', { color: '#4FC3F7', band: [45, 60], unit: '%', h: 160, label: 'moisture' }), el('div', { style: { height: '10px' } }), lineChart(d.readings, 'weight_kg', { color: '#C98B5B', h: 140, label: 'weight' }),
    el('a', { class: 'btn sm', href: `/api/batches/${b.id}/report?fmt=csv`, style: { marginTop: '10px' }, text: 'Download all readings (CSV)' }));
  T.quality = () => {
    const box = el('div', {});
    const checks = {}; const ckEls = (window.__checks || []).map(() => null);
    const list = el('div', { class: 'grid' });
    api('settings').then(s => {
      list.replaceChildren(...s.checks.map(([k, label, req]) => { const c = el('input', { type: 'checkbox' }); c.onchange = () => { checks[k] = c.checked; };
        const sensor = k === 'temp_ambient' || k === 'moisture_ok';
        return el('label', { class: 'toggle', style: { letterSpacing: 0, fontSize: '13px', color: 'var(--ink)' } }, c, `${label}${req ? '' : ' (optional)'}${sensor ? ' - filled from the sensor when available' : ''}`); }));
    });
    const ph = inp({ type: 'number', step: .1, placeholder: 'pH e.g. 7.2' }), germ = inp({ type: 'number', placeholder: 'germination %' }), notes = inp({ placeholder: 'notes' }), lab = inp({ placeholder: 'lab report ref (optional)' });
    const lastPass = d.inspections.find(i => i.result === 'PASS');
    const pendingAp = d.approvals.find(a => a.decision === 'PENDING');
    return el('div', {},
      d.approval_check.state !== 'NONE' ? el('div', { class: 'card', style: { marginBottom: '10px' } }, el('div', { class: 'row' }, el('b', { text: 'Approval' }), el('span', { class: 'stamp2 ' + (d.approval_check.state === 'VALID' ? 'ok' : 'no'), text: d.approval_check.state })),
        el('div', { class: 'mut sm', text: `${d.approval_check.approver} · ${fmtT(d.approval_check.at)} · ${d.approval_check.why}` }), el('div', { class: 'fp', text: 'SHA-256 ' + d.approval_check.fingerprint })) : null,
      ['CURING', 'READY'].includes(b.stage) ? el('div', { class: 'card' }, el('div', { class: 'k', text: 'RECORD AN INSPECTION' }), list, el('div', { class: 'ctlrow', style: { marginTop: '10px' } }, field('pH', ph), field('Germination %', germ), field('Notes', notes), field('Lab report', lab)),
        el('div', { class: 'acts', style: { marginTop: '10px' } }, btn('Save inspection', async () => { const r = await act(`batches/${b.id}/inspect`, { ...checks, ph: !!ph.value, ph_value: ph.value, germination: !!germ.value, germination_pct: germ.value, notes: notes.value, lab_report: lab.value || null });
          if (r) { box.replaceChildren(el('div', { class: 'notice', text: `${r.result}${r.grade ? ' · grade ' + r.grade : ''} · ${r.claim || ''}${r.failed.length ? ' · failed: ' + r.failed.join(', ') : ''}${r.sensor_checked ? ' · sensor-backed items checked from live data' : ''}` })); reloadBatch(); } }, 'btn pri')), box) : null,
      lastPass && b.stage === 'CURING' && !pendingAp ? el('div', { class: 'acts', style: { marginTop: '10px' } }, btn(`Request approval for inspection #${lastPass.id}`, () => act(`batches/${b.id}/request-approval`, { inspection_id: lastPass.id }, 'Approval requested - a different person must approve').then(reloadBatch), 'btn pri')) : null,
      pendingAp ? approvalCard({ ...pendingAp, code: b.code, grade: (d.inspections.find(i => i.id === pendingAp.inspection_id) || {}).grade, inspector: (d.inspections.find(i => i.id === pendingAp.inspection_id) || {}).inspector }) : null,
      el('div', { class: 'sec' }, el('span', { class: 'k', text: 'INSPECTIONS' }), tbl([['When', i => fmtT(i.at)], ['Result', i => pill(i.result, i.result === 'PASS' ? 'b-LOW' : 'b-CRITICAL')], ['Grade', i => i.grade || '—'], ['By', i => i.inspector], ['Lab', i => i.lab_report || 'none']], d.inspections)));
  };
  T.harvest = () => {
    const kg = inp({ type: 'number', step: .1, placeholder: 'weighed kg' });
    const lr = d.latest;
    return el('div', {},
      b.stage === 'READY' ? el('div', { class: 'card' }, el('div', { class: 'k', text: 'HARVEST: WEIGH THE TRAY ON THE LOAD CELL' }), el('p', { class: 'mut sm', text: `Predicted ${c.prediction.kg} kg (${c.prediction.lo}–${c.prediction.hi}). Enter the measured weight; it becomes the batch's final weight and trains future predictions.` }),
        el('div', { class: 'ctlrow' }, field('Final weight (kg)', kg), lr && lr.weight_kg ? btn(`Use load cell (${lr.weight_kg} kg)`, () => { kg.value = lr.weight_kg; }) : null,
          btn('Harvest', () => act(`batches/${b.id}/harvest`, { final_kg: +kg.value, via: 'load cell (tray)' }, r => `Harvested ${r.final_kg} kg · predicted ${r.predicted.kg} kg · ${r.learning}`).then(reloadBatch), 'btn pri'))) : null,
      b.stage === 'HARVESTED' && !d.lots.length ? btn('📦 Pack into 5 kg bags', () => act(`batches/${b.id}/pack`, { bag_kg: 5 }, r => `${r.lot.code} packed`).then(reloadBatch), 'btn pri') : null,
      el('div', { class: 'sec' }, el('span', { class: 'k', text: 'LOTS' }), tbl([['Lot', l => l.code], ['Kg', l => l.kg], ['Left', l => l.kg_left], ['Bags', l => `${l.bags} × ${l.bag_kg} kg`], ['Status', l => l.status]], d.lots)),
      el('div', { class: 'sec' }, el('span', { class: 'k', text: 'ORDERS' }), tbl([['Order', o => o.code], ['Buyer', o => o.buyer], ['Kg', o => o.kg], ['Amount', o => inr(o.amount, 2)], ['Status', o => o.status]], d.orders)));
  };
  T.passport = () => { const url = d.passport_url;
    return el('div', {}, el('div', { class: 'row', style: { alignItems: 'flex-start', gap: '16px' } }, el('div', { class: 'qr', html: `<img src="/api/qr?d=${encodeURIComponent(url)}&s=5" width="180" height="180" alt="QR for ${b.code}">` }),
      el('div', {}, el('p', { class: 'sm', text: 'Print this QR on every bag. It opens the public passport: source wings, sensor history, stirs, corrections, inspection, approval fingerprint (verified live) and the audit-chain status. Personal data is not shown.' }),
        el('div', { class: 'acts', style: { marginTop: '10px' } }, el('a', { class: 'btn sm pri', href: '/p/' + b.code, target: '_blank', text: 'Open passport' }), el('a', { class: 'btn sm', href: `/api/batches/${b.id}/report?fmt=html`, target: '_blank', text: 'Print / PDF' }),
          el('a', { class: 'btn sm', href: `/api/batches/${b.id}/report?fmt=docx`, text: 'Word (.docx)' }), el('a', { class: 'btn sm', href: `/api/batches/${b.id}/report?fmt=csv`, text: 'Readings CSV' })), el('div', { class: 'fp', style: { marginTop: '8px' }, text: url }))));
  };
  body.appendChild(T[curB.tab]());
  $('#db').replaceChildren(body);
}
async function stage(to, why) { if (!curB) return; await act(`batches/${curB.id}/stage`, { to, why }, `Moved to ${to}`); reloadBatch(); }

// ---------------- live stream ----------------
const notify = (title, body) => { if ('Notification' in window && Notification.permission === 'granted' && document.hidden) new Notification(title, { body, icon: '/icons/logo.svg' }); };
(function stream() {
  const es = new EventSource('/api/stream');
  es.onerror = () => { if (es.readyState === 2 && !S.poll) S.poll = setInterval(() => { if (!document.hidden) refresh(false); }, 6000); };   // serverless host: poll instead of live push
  es.onmessage = e => {
    let m; try { m = JSON.parse(e.data); } catch (x) { return; }
    const d = m.data || {};
    S.pulse && S.pulse();
    { const T = { alert: () => `${d.unit_id || d.unit || ''} ${d.kind || ''}: ${d.msg || ''}`, action: () => `${d.unit || ''} ${d.kind || ''} ${d.status || ''}`, payment: () => `payment verified · ${d.order || ''} · ${inr(d.amount || 0, 2)}`,
        intake: () => `intake · ${d.unit || ''} +${d.kg ?? ''} kg`, approval: () => `approval · ${d.batch || ''} ${d.state || ''}`, batch: () => `batch ${d.code || ''} → ${d.stage || ''}`, recheck: () => d.text || 're-check' }[m.kind];
      if (T) tick.push(T(), m.kind === 'alert' ? (d.severity === 'CRITICAL' ? 'bad' : 'warn') : m.kind === 'payment' ? 'ok' : ''); }
    if (m.kind === 'reading') { if (d.chamber === 'DRUM') S.live[d.unit] = d; if (S.view === 'overview' && d.unit === S.unit) updateTwin({ units: S.units }); return; }
    const now_ = Date.now(), quiet = now_ - (S.lastToast || 0) < 6000;
    if (m.kind === 'alert') { if (d.severity !== 'INFO') { Sound.csfx('alert'); if (!quiet) { S.lastToast = now_; toast(d.msg, { title: `${d.severity} · ${d.kind}`, kind: d.severity === 'CRITICAL' ? 'bad' : 'warn', ms: 6000 }); } notify('CompostIQ ' + d.kind, d.msg); } }
    else if (m.kind === 'recheck') { toast(d.text, { title: `Re-check after ${d.kind}` }); Sound.csfx('ok'); }
    else if (m.kind === 'payment') { Sound.csfx('pay'); confetti(innerWidth / 2, 120, 70); toast(`${d.order}: ${inr(d.amount, 2)} verified by the gateway · ${d.receipt}`, { title: 'Payment verified' }); notify('Payment verified', d.order); }
    else if (m.kind === 'action' && d.status === 'DONE' && S.core && d.unit === S.unit) { if (d.kind === 'STIR') S.core.stir(); if (d.kind === 'SPRAY') S.core.spray(); }
    else if (m.kind === 'intake' && S.core) S.core.peel(8);
    if (curB && (m.kind === 'batch' || m.kind === 'approval')) reloadBatch();
    if (!['reading'].includes(m.kind)) soon(m.kind === 'intake' ? 2500 : 900);
  };
})();
setInterval(() => { if (!document.hidden && ['sensors', 'overview'].includes(S.view)) soon(10); }, 20000);

// ---------------- palette + keys ----------------
const CMDS = [...VIEWS.map(v => ({ label: 'Go to ' + tt(v.key), run: () => go(v.id) })), { label: 'Replay the first-run tour', run: () => tour(true) }, { label: '▶ Play the autopilot demo', run: () => pilot.start() }, { label: 'Open incident replay', run: () => go('replay') }, { label: 'Open operator app', run: () => location.href = '/operator.html' },
  { label: 'Verify audit chain', run: () => api('audit').then(a => toast(a.verify.ok ? `Chain intact · ${a.verify.blocks} blocks` : 'BROKEN at ' + a.verify.broken_at)).catch(e => toast(e.message)) }];
let palItems = [], palIx = 0;
async function palSearch(qv) {
  const cmd = CMDS.filter(c => c.label.toLowerCase().includes(qv.toLowerCase()));
  let found = [];
  if (qv.length >= 2) {
    const bs = (await api('batches').catch(() => ({ batches: [] }))).batches.filter(b => b.code.toLowerCase().includes(qv.toLowerCase()) || (b.society || '').toLowerCase().includes(qv.toLowerCase())).slice(0, 6);
    found = bs.map(b => ({ label: `${b.code} · ${b.stage} · ${b.society}`, run: () => openBatch(b.id) }));
    S.units.filter(u => u.id.toLowerCase().includes(qv.toLowerCase())).forEach(u => found.push({ label: `${u.id} · ${u.society} · ${u.connectivity}`, run: () => { S.unit = u.id; go('control'); } }));
  }
  palItems = [...found, ...cmd].slice(0, 12); palIx = 0; drawPal();
}
const drawPal = () => $('#palRes').replaceChildren(...palItems.map((it, i) => el('div', { class: 'it' + (i === palIx ? ' on' : ''), onclick: () => { closePal(); it.run(); } }, it.label)));
const openPal = () => { $('#pal').classList.add('on'); $('#palIn').value = ''; palSearch(''); $('#palIn').focus(); Sound.csfx('tap'); };
const closePal = () => $('#pal').classList.remove('on');
$('#openPal').addEventListener('click', openPal);
$('#palIn').addEventListener('input', e => palSearch(e.target.value));
$('#palIn').addEventListener('keydown', e => { if (e.key === 'ArrowDown') { palIx = Math.min(palItems.length - 1, palIx + 1); drawPal(); } if (e.key === 'ArrowUp') { palIx = Math.max(0, palIx - 1); drawPal(); } if (e.key === 'Enter' && palItems[palIx]) { closePal(); palItems[palIx].run(); } });
$('#pal').addEventListener('click', e => { if (e.target.id === 'pal') closePal(); });
addEventListener('keydown', e => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPal(); return; }
  if (e.key === 'Escape') { closePal(); closeBatch(); $('#keys').classList.remove('on'); return; }
  if (typing) return;
  if (e.key === '?') $('#keys').classList.toggle('on');
  if (/^[1-9]$/.test(e.key) && VIEWS[+e.key - 1]) go(VIEWS[+e.key - 1].id);
  if (e.key === '/') { e.preventDefault(); vermi.toggle(true); }
});
$('#keys').addEventListener('click', () => $('#keys').classList.remove('on'));

// ---------------- VERMI ----------------
const vermi = createVermi({
  chips: [{ label: 'Is any batch ready?', q: 'is any batch ready?' }, { label: 'Does the drum need water?', q: 'is the drum too dry or wet?' }, { label: 'Open alerts', q: 'open alerts' }, { label: 'Who should buy?', q: 'who should buy our compost?' }],
  ask: async q => { const r = await api('assistant', { body: { q, lang: lang() } }); return { text: r.reply, meta: `${r.intent} · ${r.engine === 'rules' ? 'engine facts' : r.engine + ' phrasing, numbers checked'}`, speak: true,
    actions: (r.actions || []).map(a => ({ label: a.label, run: () => a.batch && openBatch(a.batch) })) }; },
});

// ---------------- first-run tour (new accounts only) ----------------
const STEPS = [
  ['Welcome to CompostIQ', 'This is your society\'s compost yard as data: the smart bin, the drum, the curing tray, every batch, and every kilo that leaves as compost. Demo data is labelled DEMO, simulated readings SIM, and a connected ESP32 shows REAL.'],
  ['The digital twin', 'The 3D drum on Overview glows with the live core temperature. Recommendations come from the rules engine: stir, spray a calculated amount of water, add dry leaves, or inspect. Every motor or pump command passes safety checks first.'],
  ['Batches carry a passport', 'Each batch gets an MT-#### code and records every deposit, reading, stir, correction, alert and stage change. Maturity is always shown as an estimate, with reasons.'],
  ['Ready means two people agreed', 'Record an inspection, request approval, and a different person approves with a one-time code. The database refuses Ready any other way, and the fingerprint flags later changes.'],
  ['Sell it, prove it', 'Pack lots, reuse them in the garden, or list them. Buyers order through private links and pay by UPI. An order is paid only when the gateway confirms. Press / to ask VERMI, in any language.'],
];
const ROLE_INTRO = {
  OPERATOR: ['Your shift board', 'Overview opens on today\'s tasks for your units, most urgent first: a dry drum, a stir that is due, a batch ready to inspect. Each task has a button that does it, and every motor or pump action still passes the safety checks.'],
  SOCIETY_ADMIN: ['Your society at a glance', 'Overview shows how much wet waste your society composts on site each day (your BMC evidence), a wing-by-wing leaderboard with contamination rates and a ready reminder text, plus approvals and sales waiting for you.'],
  PLATFORM_ADMIN: ['The whole network', 'Overview lists every society with units online, kilos in and out, and open alerts. Click one to open its live sensors, or open the fleet map to see every unit and buyer across Mumbai.'],
};
if (ROLE_INTRO[ME.role]) STEPS.splice(1, 0, ROLE_INTRO[ME.role]);
function tour(force = false) {
  let i = 0; const box = $('#tourBox');
  const done = async () => { $('#tour').classList.remove('on'); try { localStorage.setItem('compostiq_tour_' + ME.id, '1'); } catch (e) {} await api('auth/tour-seen', { method: 'POST' }).catch(() => {}); if (!force) vermi.toggle(true); };
  const draw = () => {
    box.replaceChildren(el('div', { class: 'k', text: `First-run guide · ${i + 1} / ${STEPS.length}` }), el('div', { class: 'dots', style: { margin: '10px 0 14px' } }, STEPS.map((_, k) => el('i', { class: k <= i ? 'on' : '' }))),
      el('h2', { style: { font: '700 26px var(--f-d)' }, text: STEPS[i][0] }), el('p', { style: { marginTop: '10px', color: '#c9dcc0' }, text: STEPS[i][1] }),
      el('div', { class: 'acts', style: { marginTop: '18px', justifyContent: 'space-between' } }, btn('Skip', done), btn(i < STEPS.length - 1 ? 'Next →' : 'Enter the command centre', () => { i < STEPS.length - 1 ? (i++, Sound.csfx('nav'), draw()) : done(); }, 'btn sm pri')));
  };
  $('#tour').classList.add('on'); draw();
}
const seenLocal = (() => { try { return localStorage.getItem('compostiq_tour_' + ME.id); } catch (e) { return null; } })();
if (new URLSearchParams(location.search).get('tour') === '1' && !ME.tour_seen && !seenLocal) setTimeout(() => tour(), 1600);

$('#view').addEventListener('pointermove', e => { const c = e.target.closest && e.target.closest('.card.panel'); if (!c) return; const r = c.getBoundingClientRect(); c.style.setProperty('--mx', (e.clientX - r.left) + 'px'); c.style.setProperty('--my', (e.clientY - r.top) + 'px'); }, { passive: true });
// live ticker + autopilot demo
const tick = ticker($('#tickerHost'));
api('alerts').then(a => (a.alerts || []).slice(0, 6).reverse().forEach(x => tick.push(`${x.unit_id} ${x.kind}: ${x.msg}`, x.severity === 'CRITICAL' ? 'bad' : 'warn'))).catch(() => {});
const pilot = autopilot({ go, openBatch, closeBatch, views: VIEWS.map(v => v.id), firstBatch: async () => { const b = await api('batches').catch(() => ({ batches: [] })); const x = (b.batches || []).find(z => z.stage === 'CURING') || (b.batches || [])[0]; return x && x.id; } });
$('#demoBtn').addEventListener('click', () => pilot.start());
if (new URLSearchParams(location.search).get('demo') === '1') setTimeout(() => pilot.start(), 1800);

renderNav(); go((location.hash || '#overview').slice(1));
addEventListener('hashchange', () => { const id = location.hash.slice(1); if (id && id !== S.view) go(id); });
