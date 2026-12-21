import { t, apply, langSelect } from './i18n.js';
import { Sound } from './audio.js';
import { el, $, $$, api, cursor, magnetic, createVermi, RM, scrambleOnView } from './core.js';
import { createTour } from './tour.js';
import { initStory } from './story.js';
import { createCore, tempColor } from './core3d.js';
import { PHOTOS } from './photos-data.js';
import { initJourney } from './journey.js';
import { initMotion } from './motion.js';
import { initBg3d } from './bg3d.js';

apply(); cursor(); magnetic();
$('#langSlot').appendChild(langSelect());
Sound.bindButton($('#sndBtn'));
try { initMotion(); } catch (e) { console.warn('[motion]', e); }
try { scrambleOnView(); } catch (e) {}

// NOTHING here waits on the API: the film, the 3D and every section start at once; live numbers fill in when they arrive
let cfg = { photos: PHOTOS }, stats = null;
const cfgP = api('config').then(c => (cfg = { ...c, photos: PHOTOS })).catch(() => cfg);
const statsP = api('public/stats').then(s => (stats = s)).catch(() => null);
const fmt = (n, d = 0) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: d });

// ---------------- hero: God's-eye ad (once per tab) -> hero copy + the live CompostIQ Core ----------------
const filmOnce = (() => { const q = new URLSearchParams(location.search); if (q.get('ad') === '1') return true; try { return !sessionStorage.getItem('compostiq_film'); } catch (e) { return true; } })();
try { sessionStorage.setItem('compostiq_film', '1'); } catch (e) {}
document.body.classList.toggle('filming', filmOnce);
const heroOn = () => { $('#heroCopy').classList.add('on'); $('#cue').classList.add('on'); $('#nav').classList.remove('hide'); $('#coreHero').classList.add('on'); document.body.classList.remove('filming'); try { core.pause(false); } catch (e) {} };
const facts = [];
statsP.then(s => { if (s) facts.push([fmt(s.processed_kg), t('ad_stat1')], [fmt(s.readings), t('ad_stat2')], [fmt(s.audit_blocks), t('ad_stat3')]); });
// the intro is now the process itself, in 3D (process.js); the hero keeps the light photo loop behind the copy
createTour($('#home'), PHOTOS, { film: false, facts });
if (filmOnce) import('./process.js').then(m => m.playProcess({ facts, onDone: heroOn })).catch(() => heroOn());
else setTimeout(heroOn, 300);
const lb = s => s && $('#livebar').replaceChildren(el('span', { class: 'badge-live' + (s.demo ? ' demo' : ''), text: s.demo ? 'DEMO WORLD · LIVE' : 'LIVE' }),
  `${s.societies} societies · ${s.units} units (${s.real_units} real) · ${fmt(s.processed_kg)} kg processed · ${fmt(s.produced_kg)} kg compost · ${fmt(s.readings)} readings · ${fmt(s.audit_blocks)} audit blocks`);
statsP.then(lb);

// the signature element: live drum
const core = createCore($('#coreCv'), { labels: { temp: $('#labTemp'), moist: $('#labMoist'), weight: $('#labWeight') }, onPeel: () => Sound.sfx('tick') });
if (filmOnce) core.pause(true);     // the drum waits behind the ad: all GPU time goes to the city tour
async function liveTick() {
  const d = await api('public/live').catch(() => null);
  if (!d || !d.latest) { $('#coreSrc').textContent = 'pilot unit offline - showing a still drum'; return d; }
  const L = d.latest;
  core.set({ temp: L.temp_c, moist: L.moisture_pct, weight: L.weight_kg });
  $('#labTemp b').textContent = `${L.temp_c ?? '—'} °C`; $('#labMoist b').textContent = `${L.moisture_pct ?? '—'} %`; $('#labWeight b').textContent = `${L.weight_kg ?? '—'} kg`;
  const tc = tempColor(L.temp_c).map(v => Math.round(v * 255)).join(',');
  $('#labTemp').style.setProperty('--c', `rgb(${tc})`);
  $('#coreSrc').textContent = `${d.data_mode === 'REAL' ? '● REAL ESP32' : '◌ SIMULATED'} · ${d.society} (${d.area}) · ${d.batch ? d.batch.code + ' day ' + d.batch.age_days : ''} · ${d.connectivity}`;
  return d;
}
let live = null;
liveTick().then(d => { live = d; renderLive(d); });
try { initJourney(); } catch (e) { console.warn('[journey]', e); }
try { initBg3d({ anchors: [['problem', 'skyline'], ['bin', 'bins'], ['sense', 'drum'], ['ripen', 'mound'], ['sold', 'chain'], ['story', 'chain'], ['features', 'helix'], ['how', 'sprout'], ['faq', 'globe']].map(([id, shape]) => ({ el: document.getElementById(id), shape })).filter(a => a.el),
  hide: ['home', 'journey', 'story'].map(id => document.getElementById(id)).filter(Boolean) }); } catch (e) { console.warn('[bg3d]', e); }
setInterval(async () => { if (document.hidden) return; live = await liveTick() || live; renderLive(live); }, 5000);

// ---------------- nav, progress, reveal ----------------
const secs = $$('main .sec'), navA = $$('.nav .links a');
function onScroll() {
  const max = document.documentElement.scrollHeight - innerHeight;
  $('#prog').style.width = (max > 0 ? scrollY / max * 100 : 0) + '%';
  $('#nav').classList.toggle('solid', scrollY > 40);
  $('#cue').style.opacity = scrollY > 60 ? 0 : '';
  let cur = 'home'; secs.forEach(s => { if (s.getBoundingClientRect().top < innerHeight * .4) cur = s.id; });
  navA.forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + cur || (cur === 'home' && a.getAttribute('href') === '#home')));
}
addEventListener('scroll', onScroll, { passive: true }); onScroll();
$$('a[href^="#"]').forEach(a => a.addEventListener('click', e => { const tg = $(a.getAttribute('href')); if (tg) { e.preventDefault(); tg.scrollIntoView({ behavior: RM ? 'auto' : 'smooth' }); Sound.sfx('click'); } }));
const io = new IntersectionObserver(es => es.forEach(e => {
  if (!e.isIntersecting) return; const n = e.target; n.classList.add('in'); io.unobserve(n);
  if (n.dataset.anim === 'receipt') runReceipt();
}), { threshold: .25 });
$$('[data-anim]').forEach(n => io.observe(n));

// ---------------- 01: live wet-waste counter (72.6% of 6,500 t/day = 54.6 kg every second) ----------------
{
  const perS = 6500000 * 0.726 / 86400, t0 = performance.now();
  const tick = () => { const kg = (performance.now() - t0) / 1000 * perS; $('#wetKg').textContent = fmt(kg); const f = (kg % 1000) / 10; $('#truckFill').style.width = f + '%';
    $('#truckTxt').textContent = `${Math.floor(kg / 1000)} tipper truck${Math.floor(kg / 1000) === 1 ? '' : 's'} filled · next one ${f.toFixed(0)}% full`; };
  setInterval(tick, RM ? 1000 : 120); tick();
}

// ---------------- 02: sort-into-the-bin game (rules = the same accepted/rejected lists as the engine) ----------------
{
  const ITEMS = [['🍌', 'banana peel', 1, .18], ['🥕', 'carrot peels', 1, .12], ['🍵', 'tea leaves', 1, .06], ['🛍️', 'plastic bag', 0, 'plastic never goes in compost'], ['🥚', 'eggshells', 1, .05],
    ['🍾', 'glass bottle', 0, 'glass is a contaminant'], ['🍉', 'melon rind', 1, .35], ['🥫', 'tin can', 0, 'metal is kept out'], ['🌸', 'puja flowers', 1, .1], ['🔋', 'battery', 0, 'e-waste - hazardous'], ['🧅', 'onion skins', 1, .04], ['🧻', 'foil wrapper', 0, 'foil is not compostable']];
  let kg = 0, rej = 0;
  const tray = $('#tray');
  const place = (n, ok, why) => {
    const bin = ok ? $('#binWet') : $('#binDry');
    bin.classList.remove('gulp'); void bin.offsetWidth; bin.classList.add('gulp');
    if (ok) { kg += n.w; $('#loadcell').textContent = kg.toFixed(2) + ' kg'; $('#wetFill').style.height = Math.min(92, kg / 1.6 * 100) + '%'; $('#sortMsg').textContent = `✓ ${n.name}: +${n.w.toFixed(2)} kg on the load cell, logged to wing B, batch MT-0006.`; Sound.sfx('ok'); }
    else { rej++; $('#rejTxt').textContent = `${rej} item${rej > 1 ? 's' : ''}`; $('#dryFill').style.height = Math.min(92, rej * 16) + '%'; $('#sortMsg').textContent = `✗ ${n.name} refused: ${why}. The wing gets a reminder.`; Sound.sfx('bad'); }
    n.node.classList.add('gone'); setTimeout(() => n.node.remove(), 380);
    if (!tray.querySelector('.item:not(.gone)')) setTimeout(() => $('#sortMsg').textContent = `All sorted: ${kg.toFixed(2)} kg went to the drum and ${rej} contaminants were kept out. A real unit records each of these as an intake row with an idempotency key.`, 500);
  };
  ITEMS.forEach(([ico, name, good, w]) => {
    const node = el('button', { class: 'item', type: 'button', draggable: 'true', 'aria-label': name }, el('span', { class: 'ico', text: ico }), el('small', { text: name }));
    const it = { node, name, w: good ? w : 0 };
    node.addEventListener('dragstart', e => { e.dataTransfer.setData('text/plain', name); node.classList.add('drag'); });
    node.addEventListener('dragend', () => node.classList.remove('drag'));
    node.addEventListener('click', () => place(it, !!good, w));
    node._it = it; node._good = good; node._why = w;
    tray.appendChild(node);
  });
  for (const b of [$('#binWet'), $('#binDry')]) {
    b.addEventListener('dragover', e => { e.preventDefault(); b.classList.add('over'); });
    b.addEventListener('dragleave', () => b.classList.remove('over'));
    b.addEventListener('drop', e => { e.preventDefault(); b.classList.remove('over'); const name = e.dataTransfer.getData('text/plain'); const node = $$('.item', tray).find(x => x._it.name === name); if (!node) return;
      if (b.id === 'binWet' && !node._good) { place(node._it, false, node._why); return; } place(node._it, !!node._good, node._why); });
  }
}

// ---------------- 03: live readings + interlock lab ----------------
function renderLive(d) {
  if (!d || !d.latest) return;
  const L = d.latest;
  $('#liveUnit').textContent = `${d.unit} · ${d.society}`; $('#liveMode').textContent = d.data_mode; $('#liveMode').className = 'pill ' + (d.data_mode === 'REAL' ? 'b-LOW' : 'b-MEDIUM');
  $('#lvT').textContent = L.temp_c ?? '—'; $('#lvM').textContent = L.moisture_pct ?? '—'; $('#lvW').textContent = L.weight_kg ?? '—';
  $('#lvPhase').textContent = (d.phase || '').replace('_', ' ').toLowerCase(); $('#lvMs').textContent = (d.moisture_state || '').replace('_', ' ').toLowerCase();
  $('#lvB').textContent = d.batch ? `${d.batch.code} · day ${d.batch.age_days}` : '';
  $('#lvStir').textContent = d.minutes_since_stir != null ? `last stir ${(d.minutes_since_stir / 60).toFixed(1)} h ago` : '';
  const s = d.series || [];
  if (s.length > 2) {
    const X = i => i / (s.length - 1) * 600, YT = v => 145 - (v - 20) / 55 * 135, YM = v => 145 - (v - 20) / 70 * 135;
    const path = (f, k) => s.map((p, i) => p[k] == null ? '' : `${i ? 'L' : 'M'}${X(i).toFixed(1)},${f(p[k]).toFixed(1)}`).join('');
    $('#spark').innerHTML = `<rect x="0" y="${YM(60)}" width="600" height="${YM(45) - YM(60)}" fill="rgba(79,195,247,.08)"/><path d="${path(YT, 't')}" class="sp-t"/><path d="${path(YM, 'm')}" class="sp-m"/>`;
  }
}
{
  const st = { lid: 0, stale: 0, off: 0 };
  let pv = 0; const preview = () => { clearTimeout(pv); pv = setTimeout(() => run('SPRAY', true), 140); };
  const bind = (id, k) => { const b = $(id); b.addEventListener('click', () => { st[k] ^= 1; b.setAttribute('aria-pressed', st[k] ? 'true' : 'false'); Sound.sfx('tick'); preview(); }); };
  bind('#ilLid', 'lid'); bind('#ilStale', 'stale'); bind('#ilOff', 'off');
  const paint = () => { const m = +$('#ilM').value; $('#ilM').style.setProperty('--p', ((m - 20) / 60 * 100) + '%'); $('#ilM').classList.toggle('hot', m >= 55); };
  $('#ilM').addEventListener('input', e => { $('#ilMo').textContent = e.target.value; paint(); preview(); });
  $('#ilA').addEventListener('input', e => { $('#ilAo').textContent = e.target.value; preview(); });
  paint();
  async function run(kind, dry = false) {
    const m = +$('#ilM').value, a = kind === 'SPRAY' ? +$('#ilA').value : 45;
    const r = await api('public/interlock', { body: { kind, moisture: m, amount: a, lid_open: st.lid, stale_s: st.stale ? 3600 : 60, online: !st.off, minutes_since_stir: 400, mass_kg: 32 } }).catch(() => null);
    if (!r) return;
    const ok = r.lock.ok;
    if (dry) { $('#ilOut').classList.add('preview'); } else { $('#ilOut').classList.remove('preview'); }
    if (!dry) $('#valve').classList.toggle('open', ok && kind === 'SPRAY'); $('#drops').classList.toggle('on', ok && kind === 'SPRAY');
    if (!dry) { if (ok && kind === 'SPRAY') { core.spray(); jolt('#valve'); } if (ok && kind === 'STIR') core.stir(); if (!ok) jolt('#ilOut'); }
    $('#ilOut').replaceChildren(el('div', { class: 'vhead ' + (ok ? 'ok' : 'bad') }, (dry ? 'LIVE CHECK · ' : '') + (ok ? `✓ ${kind} ${dry ? 'WOULD BE ' : ''}ALLOWED${dry ? '' : ' — queued for the device, which re-checks before running'}` : `✗ ${kind} ${dry ? 'WOULD BE ' : ''}REFUSED — nothing reaches the motor or pump`)),
      ...r.lock.checks.map(c => el('div', { class: 'chk ' + (c.ok ? 'ok' : 'bad') }, el('b', { text: c.ok ? '✓' : '✗' }), el('span', { class: 'mono', text: c.rule }), el('em', { text: c.why }))));
    $('#ilRec').textContent = r.recommendations.length ? 'Engine says: ' + r.recommendations.map(x => `${x.title} — ${x.reason}`).slice(0, 2).join(' · ') : `At ${m}% moisture the engine recommends no correction.`;
    if (!dry) Sound.sfx(ok ? 'ok' : 'bad');
  }
  function jolt(sel) { const n = $(sel); if (!n) return; n.classList.remove('jolt'); void n.offsetWidth; n.classList.add('jolt'); }
  run('SPRAY', true);
  $('#ilSpray').addEventListener('click', () => run('SPRAY')); $('#ilStir').addEventListener('click', () => run('STIR'));
}

// ---------------- 04: maturity explainer (real engine) ----------------
{
  const ids = ['mtA', 'mtH', 'mtT', 'mtL']; let reheat = 0, timer = 0;
  $('#mtR').addEventListener('click', () => { reheat ^= 1; $('#mtR').setAttribute('aria-pressed', reheat ? 'true' : 'false'); go(); });
  ids.forEach(i => $('#' + i).addEventListener('input', () => { $('#' + i + 'o').textContent = (i === 'mtT' ? '+' : '') + $('#' + i).value; clearTimeout(timer); timer = setTimeout(go, 90); }));
  async function go() {
    const age = +$('#mtA').value, h55 = +$('#mtH').value, gap = +$('#mtT').value, loss = +$('#mtL').value / 100;
    const r = await api('public/maturity', { body: { age_days: age, hours_ge_45: Math.min(160, h55 * 1.4 + 20), hours_ge_55_run: h55, temp_recent_mean: 29 + gap, ambient: 29, temp_recent_sd: 0.6 + gap / 8,
      moist_recent_mean: 48, mass_loss_ratio: loss, reheated_after_stir: !!reheat } }).catch(() => null);
    if (!r) return;
    $('#matN').textContent = r.pct.toFixed(0) + '%'; $('#matBand').textContent = r.band;
    const len = 283, arc = $('#matArc'); arc.style.strokeDasharray = len; arc.style.strokeDashoffset = len * (1 - r.pct / 100);
    arc.style.stroke = r.pct >= 85 ? '#D4FF5A' : r.pct >= 70 ? '#7CFF6B' : r.pct >= 40 ? '#FFB547' : '#FF7A3D';
    $('#matF').replaceChildren(...r.factors.map(f => el('div', { class: 'mbar' + (f.points < 0 ? ' neg' : '') }, el('span', { text: f.factor }), el('i', {}, el('u', { style: { width: (f.of ? Math.max(0, f.points) / f.of * 100 : 100) + '%' } })),
      el('b', { class: 'num', text: f.of ? `${f.points}/${f.of}` : `${f.points}` }), el('em', { text: f.why }))));
  }
  go();
}

// ---------------- 05: passport QR, buyer matches, signed receipt ----------------
(async () => {
  const story = await api('public/story').catch(() => null); await cfgP;
  // the QR always encodes THIS site's address (on a laptop demo: the LAN address so a phone can open it); tapping it opens the demo
  const local = /^(localhost|127\.|0\.0\.0\.0)/.test(location.hostname);
  const code = 'MT-0004', url = ((local && cfg.public_url && !/localhost/.test(cfg.public_url)) ? cfg.public_url : location.origin) + '/p/' + code;
  $('#passQr').innerHTML = `<a href="/p/${code}" title="Open the demo passport (or scan with a phone)"><img src="/api/qr?d=${encodeURIComponent(url)}&s=5" alt="QR code for batch ${code}: tap to open" width="170" height="170"></a><small class="qr-hint">Scan with your phone, or tap to open the demo</small>`;
  $('#passLink').href = '/p/' + code;
  api('public/batch/' + code).then(b => {
    $('#passTxt').replaceChildren(el('div', {}, el('b', { text: `${b.batch.code} · ${b.batch.stage}` }), ` · ${b.society.name}`),
      el('div', { text: `${b.batch.start_kg} kg in · grade ${b.batch.grade || '—'} · ${b.readings.length * 2}+ readings · ${b.stirs} stirs` }),
      el('div', { class: 'mono', text: `approval ${b.approval.state} · ${String(b.approval.fingerprint || '').slice(0, 16)}…` }));
  }).catch(() => {});
  const buyers = (story && story.buyers) || [];
  const P = (story && story.societies || []).find(s => s.pilot) || { lat: 19.1197, lon: 72.905 };
  const km = (a, b) => { const R = 6371, r = x => x * Math.PI / 180, dLa = r(b.lat - a.lat), dLo = r(b.lon - a.lon); return 2 * R * Math.asin(Math.sqrt(Math.sin(dLa / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLo / 2) ** 2)); };
  $('#matchList').replaceChildren(...buyers.map(b => ({ ...b, km: km(P, b) })).sort((a, b) => a.km - b.km).slice(0, 4).map((b, i) =>
    el('div', { class: 'mrow' }, el('b', { class: 'num', text: `#${i + 1}` }), el('div', {}, el('div', { text: b.name }), el('small', { class: 'mut', text: `${b.kind} · ${b.area} · ${b.km.toFixed(1)} km` })))));
})();
$('#buyerDemo').addEventListener('click', e => { e.preventDefault(); location.href = '/buyer.html?demo=1'; });
function runReceipt() {
  const lines = ['order ORD-0011 · 18.0 kg · ₹324.00', 'buyer: Green Leaf Nursery (Powai, 1.6 km)', 'status: PLACED → awaiting gateway', 'webhook payment.captured received',
    'HMAC-SHA256 … ✓ MATCH', 'amount ₹324.00 = order ₹324.00 ✓', 'event id not seen before ✓', 'status: PAID · receipt RCPT-00011', 'lot LOT-0004: 18.0 kg released'];
  const box = $('#rcpt'); box.textContent = '';
  lines.forEach((l, i) => setTimeout(() => { box.appendChild(el('div', { class: 'rl' + (l.includes('✓') || l.includes('PAID') ? ' ok' : '') , text: l })); if (i === lines.length - 1) Sound.sfx('ok'); }, RM ? 0 : 340 * i));
}

// ---------------- features / pipeline / BOM / rollout / FAQ ----------------
const F = [
  ['🗑️', 'Smart dustbin + segregation', 'Separate wet/dry bins; only fruit and vegetable peels, tea leaves and other suitable organics reach the drum. Plastic, glass and metal are removed at the bin and counted per wing.'],
  ['⚖️', 'Load-cell intake (HX711)', 'Every deposit is weighed, time-stamped and tied to a wing and batch. A double tap or a retried packet counts once (idempotency keys).'],
  ['🌡️', 'Real sensor data', 'DS18B20 core temperature, capacitive moisture with two-point calibration and a load cell. The ESP32 signs each packet (HMAC) and sends it over HTTP or MQTT.'],
  ['📡', 'Connectivity + fault detection', 'Online, stale or offline per unit. Detects disconnected probes (−127 °C), power-on resets (85 °C), ADC rail values, impossible weight drops and robust z-score anomalies.'],
  ['⟳', 'Automated stirring', 'Stirs on an interval, earlier when the pile is hot or wet. Checks before every run: lid closed, motor healthy, cool-down, daily cap and run-time limit. The firmware repeats the checks.'],
  ['💧', 'Intelligent moisture control', 'Water for dry piles and dry leaves or cocopeat for wet ones, calculated by mass balance. Per-spray and daily water caps, and no spraying on a stale reading. Moisture is re-checked after every correction.'],
  ['🧠', 'Explainable AI maturity', 'The maturity percentage comes with six named factors, an ETA range and a minimum curing time. It is always labelled ESTIMATE, never shown as a verified result.'],
  ['📈', 'Output prediction that learns', 'Predicted compost kg with a range, learned from every measured harvest. It is shown apart from the weighed final weight.'],
  ['🆔', 'Batch traceability', 'A unique MT-#### ID for every batch, recording source wings, waste types, start weight, every reading, stir, spray, dry-material addition, alert, stage change, inspection and approval.'],
  ['✅', 'Inspection + maker-checker approval', 'A checklist with sensor-backed items. A second person approves with a one-time code. The SHA-256 fingerprint shows as outdated if the record changes, and the database refuses READY without approval.'],
  ['📦', 'Inventory + circular marketplace', 'Lots and bags, internal reuse, listings, buyer matching by distance, demand, grade and price, indicative pricing, orders and delivery.'],
  ['💳', 'Gateway-verified payments', 'An order is marked paid only after a signed webhook arrives. Amount-mismatch and duplicate-event checks apply. Razorpay test mode is used when keys are present, otherwise a signed sandbox.'],
  ['🔗', 'Buyer private link', 'Nurseries and farmers order through a no-account link in their own language and pay by UPI.'],
  ['🌍', 'Impact reporting', 'Measured: waste processed, compost produced, reused and sold. Estimates such as CO₂e avoided and truck trips saved are labelled with the factor used.'],
  ['🛡️', 'Roles + security + audit', 'Platform admin, society admin, operator and buyer, each limited to their own society. Hash-chained append-only audit log, masked contacts, data retention, rate limits and security headers.'],
  ['🌦️', 'Live weather', 'Open-Meteo rain and heat forecasts adjust what operators are told: hold spraying before rain, check twice on hot, dry days.'],
  ['🗣️', 'VERMI + Indian-language notes', 'Speak or type in 13 languages. Notes like "खाद बहुत गीला है" become observations and actions, and are checked against the sensor.'],
  ['🧪', 'Test lab', 'Interlock suite 14/14, moisture maths 80/80, fault detection 100%, notes 18/18, plus a maturity benchmark with honest synthetic labels.'],
];
$('#feats').replaceChildren(...F.map(([i, h, p]) => el('div', { class: 'feat card' }, el('span', { class: 'fi', text: i }), el('h3', { text: h }), el('p', { text: p }))));
const PIPE = [['Collect', 'wing bins · sort · weigh'], ['Sense', 'temp · moisture · weight / min'], ['Decide', 'rules engine + interlocks'], ['Act', 'stir · spray · dry add · re-check'],
  ['Estimate', 'maturity + output (labelled)'], ['Approve', 'inspection + second person'], ['Harvest', 'weighed tray · lot · bags'], ['Circulate', 'reuse · sell · verified pay']];
$('#pipe').replaceChildren(...PIPE.map(([a, b], i) => el('div', { class: 'pstep2' }, el('b', { class: 'num', text: String(i + 1).padStart(2, '0') }), el('h4', { text: a }), el('span', { text: b }))));
const BOM = [['ESP32 DevKit V1', 450], ['DS18B20 waterproof probe ×2', 240], ['Capacitive soil-moisture v2.0 ×2', 260], ['50 kg load cell ×4 + HX711', 650], ['12 V geared DC motor + auger', 1800],
  ['12 V diaphragm pump + nozzle', 550], ['2-ch relay / MOSFET driver', 220], ['Reed switch (lid interlock) + INA219 (motor current)', 330], ['60 L drum, tray, frame, wiring', 1900], ['12 V 5 A supply', 500]];
$('#bom').replaceChildren(...BOM.map(([n, p]) => el('tr', {}, el('td', { text: n }), el('td', { class: 'num', text: '₹' + p.toLocaleString('en-IN') }))), el('tr', { class: 'tot' }, el('td', { text: 'Total (indicative, retail)' }), el('td', { class: 'num', text: '₹' + BOM.reduce((s, x) => s + x[1], 0).toLocaleString('en-IN') })));
const ROLL = [['Pilot', '1 society · 1 unit · 168 flats', 'prove sensors, interlocks and yield'], ['Cluster', '5–10 societies · one ward', 'shared buyers, one operator per cluster'], ['City', 'hundreds of units · MQTT broker', 'multi-tenant, per-society isolation'], ['Network', 'ULB dashboards · carbon reports', 'BMC bulk-generator compliance evidence']];
$('#roll').replaceChildren(...ROLL.map(([a, b, c], i) => el('div', { class: 'rstep' }, el('b', { text: a }), el('span', { text: b }), el('small', { class: 'mut', text: c }))));
const FAQ = [
  ['Is the sensor data real?', 'The ESP32 firmware (in the repository) reads a DS18B20, a capacitive moisture probe and an HX711 load cell, then posts signed readings. Units with a connected device show REAL. Without hardware on the table, a physics simulator drives the demo units through the same ingest path, and every simulated reading is stored and labelled SIM.'],
  ['Can the AI start the motor or pump on its own?', 'Only through the interlocks: lid closed, motor healthy, cool-down, daily caps, a fresh reading and a moisture limit. The device repeats these checks before switching anything, so a refused command never reaches a relay.'],
  ['How do you know when compost is ready?', 'CompostIQ estimates maturity from temperature history (hot phase reached, cooled to ambient, no re-heating after turning), moisture, weight loss and age, then lists the reasons. It stays an estimate. Ready for Harvest needs a recorded inspection and a second person\'s approval.'],
  ['What stops someone approving their own batch?', 'Maker-checker rules: the inspector or requester cannot approve, the approver needs a one-time code, and the database trigger refuses READY without an approval. The approval fingerprint flags any later change.'],
  ['How is overwatering prevented?', 'The spray amount comes from a mass balance toward 52% moisture and is capped per spray and per day. Spraying is refused at 55% and above, and on stale or faulty readings. After every correction, moisture is re-checked and the result is logged.'],
  ['Who buys the compost?', 'Nurseries, terrace gardeners, landscapers, urban farms, farmer producer organisations and municipal gardens. CompostIQ ranks buyers by distance, demand, the grade they need and the price they pay. Buyers order through a private link without creating an account.'],
  ['Are your impact numbers real?', 'Weights come from the load cell. CO₂e avoided and truck trips are estimates with their factors shown and editable, and are labelled ESTIMATE wherever they appear.'],
  ['How does it scale beyond one society?', 'It is multi-society from day one: each unit, batch and user belongs to a society, the MQTT bridge takes many devices, and roles limit people to their own society. The fleet map shows every unit at once.'],
  ['What works without internet?', 'The whole app runs locally with python dev_server.py. Weather, photos and AI phrasing degrade gracefully, and the operator app queues actions offline. The ESP32 buffers readings and replays them with sequence numbers, so nothing is double-counted.'],
];
$('#faqList').replaceChildren(...FAQ.map(([q, a]) => el('details', {}, el('summary', { text: q }), el('p', { text: a }))));

// ---------------- VERMI on the landing ----------------
createVermi({
  greetKey: 'vermi_land', chips: [{ label: 'Show the live drum', q: 'drum' }, { label: 'Try to overwater it', q: 'water' }, { label: 'Sign in', q: 'sign in' }],
  ask: async q => {
    const s = q.toLowerCase();
    if (/water|spray|wet|dry|पानी|पाणी/.test(s)) { $('#sense').scrollIntoView({ behavior: 'smooth' }); return { text: 'Push the moisture slider above 55% and press Spray. The checks refuse it and show which rule blocked it. Then try a stale sensor or an open lid.' }; }
    if (/drum|live|temp|core|sensor/.test(s)) { scrollTo({ top: 0, behavior: 'smooth' }); return { text: live && live.latest ? `Pilot drum right now: ${live.latest.temp_c} °C core, ${live.latest.moisture_pct}% moisture, ${live.latest.weight_kg} kg (${live.data_mode}). Move your cursor over the 3D drum to stir it.` : 'The pilot unit is not reporting right now.' }; }
    if (/ready|matur|harvest|तैयार/.test(s)) { $('#ripen').scrollIntoView({ behavior: 'smooth' }); return { text: 'Move the sliders: the same engine as the command centre gives a maturity estimate with six reasons. A batch is only Ready after an inspection and a second person approves it.' }; }
    if (/sign|login|enter|साइन/.test(s)) { setTimeout(() => location.href = '/signin.html', 900); return { text: 'Opening sign-in. Pick a role card (society admin, operator, checker, buyer) to try the demo logins.' }; }
    return { text: stats ? `This deployment runs ${stats.societies} societies and ${stats.units} units, has processed ${fmt(stats.processed_kg)} kg of kitchen waste and produced ${fmt(stats.produced_kg)} kg of compost. Ask me about the drum, watering, maturity or signing in.` : 'Ask me about the drum, watering, maturity or signing in.' };
  },
});

// ---------------- scroll 3D story (lazy) ----------------
{ const s = document.getElementById('story'); if (s) { const io3 = new IntersectionObserver(es => { if (es[0].isIntersecting) { io3.disconnect(); initStory(); } }, { rootMargin: '600px 0px' }); io3.observe(s); } }
setInterval(async () => { if (document.hidden) return; lb(await api('public/stats').catch(() => null)); }, 8000);
$$('[data-anim=stagger]').forEach(p => [...p.children].forEach((c, i) => c.style.setProperty('--i', Math.min(i, 12))));
