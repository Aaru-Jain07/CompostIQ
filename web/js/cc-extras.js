// Command-centre extras, borrowed from the team's other builds and the skill kit:
//  - view transitions (clip reveal + 0.05 s card stagger) and KPI count-ups        (page-transitions, motion design)
//  - pixel confetti on verified successes                                        (pixel-fx)
//  - live activity ticker fed by the event stream                                (STOCKSHOCK / RecoverIQ ops feed)
//  - AUTOPILOT: a ghost cursor that drives the real UI with captions + voice       (ui-autopilot; yields the moment you touch anything)
//  - INCIDENT REPLAY: a scrubbable, narrated timeline driving the 3D drum + HUD    (camera-tour scenario playback)
//  - WHAT-IF PLANNER: scale-up maths with every factor shown, labelled ESTIMATE    (data-dashboard what-if)
import { el, $, $$, RM, inr } from './core.js';
import { Sound } from './audio.js';
import { createCore, tempColor } from './core3d.js';

const ease = u => u < .5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------- view transition + count-ups ----------------
export function enterView(node) {
  if (!node || RM) return;
  node.classList.remove('vt-in'); void node.offsetWidth; node.classList.add('vt-in');
  $$('.card', node).slice(0, 24).forEach((c, i) => c.style.setProperty('--ci', i));
  countUps(node);
}
export function countUps(root) {
  if (RM) return;
  $$('.kpi .v', root).forEach(v => {
    const walk = document.createTreeWalker(v, NodeFilter.SHOW_TEXT); const nodes = []; while (walk.nextNode()) if (/\d/.test(walk.currentNode.nodeValue)) nodes.push(walk.currentNode);
    nodes.forEach(tn => { const src = tn.nodeValue, toks = src.split(/(\d[\d,]*\.?\d*)/); const t0 = performance.now(), D = 900;
      const step = now => { const u = Math.min(1, (now - t0) / D), e = 1 - Math.pow(1 - u, 3);
        tn.nodeValue = toks.map((tk, i) => { if (i % 2 === 0) return tk; const n = parseFloat(tk.replace(/,/g, '')), dec = (tk.split('.')[1] || '').length;
          return (n * e).toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec }); }).join('');
        if (u < 1) requestAnimationFrame(step); else tn.nodeValue = src; };
      requestAnimationFrame(step); });
  });
}

// ---------------- pixel confetti ----------------
let fx = null;
export function confetti(x = innerWidth / 2, y = innerHeight / 2, n = 42) {
  if (RM) return;
  if (!fx) { const c = el('canvas', { class: 'fxc', 'aria-hidden': 'true' }); document.body.appendChild(c); fx = { c, g: c.getContext('2d'), p: [], raf: 0 }; }
  const S = 4, cols = ['#7CFF6B', '#D4FF5A', '#FFB547', '#4FC3F7', '#EAFBEF'];
  fx.c.width = Math.ceil(innerWidth / S); fx.c.height = Math.ceil(innerHeight / S);
  for (let i = 0; i < n; i++) { const a = Math.random() * Math.PI * 2, sp = 1.2 + Math.random() * 2.6; fx.p.push({ x: x / S, y: y / S, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 2.2, life: 1, c: cols[i % cols.length], s: 1 + (i % 3 === 0) }); }
  const tick = () => { const g = fx.g; g.clearRect(0, 0, fx.c.width, fx.c.height);
    fx.p.forEach(p => { p.vy += .12; p.vx *= .985; p.x += p.vx; p.y += p.vy; p.life -= .018; g.globalAlpha = Math.max(0, p.life); g.fillStyle = p.c; g.fillRect(Math.round(p.x), Math.round(p.y), p.s, p.s); });
    fx.p = fx.p.filter(p => p.life > 0 && p.y < fx.c.height + 4); fx.raf = fx.p.length ? requestAnimationFrame(tick) : 0; if (!fx.p.length) g.clearRect(0, 0, fx.c.width, fx.c.height); };
  if (!fx.raf) fx.raf = requestAnimationFrame(tick);
}

// ---------------- live activity ticker ----------------
export function ticker(host) {
  const track = el('div', { class: 'tk-track' }); const box = el('div', { class: 'tk', 'aria-label': 'Live activity' }, el('span', { class: 'tk-live', text: '● LIVE' }), el('div', { class: 'tk-win' }, track));
  host.appendChild(box);
  const items = [];
  const push = (txt, kind = '') => {
    items.unshift({ txt, kind, at: new Date() }); if (items.length > 14) items.pop();
    track.replaceChildren(...items.map(it => el('span', { class: 'tk-i ' + it.kind }, el('b', { text: it.at.toLocaleTimeString('en-IN', { hour12: false, hour: '2-digit', minute: '2-digit' }) }), ' ' + it.txt)));
    track.classList.remove('bump'); void track.offsetWidth; track.classList.add('bump');
  };
  return { push };
}

// ---------------- AUTOPILOT ----------------
export function autopilot({ go, openBatch, closeBatch, firstBatch, views = null }) {
  const ALL = [
    { view: 'overview', sel: '.g-kpi', say: 'Every number up here is labelled. Measured comes from the load cell. Estimates show their factor.' },
    { view: 'overview', sel: '.twin', say: 'The digital twin. The drum glows with the live core temperature from the unit\'s DS18B20 probe.' },
    { view: 'overview', sel: '.twin .acts', say: 'Stir, spray and dry-leaf buttons all go through the same interlocks as the automatic rules.' },
    { view: 'sensors', sel: '.lc', say: 'Live sensor history, with the healthy band shaded. Hover for any reading.' },
    { view: 'control', sel: '#view .card.panel', say: 'Control: each safety check is listed before the motor or pump can run. The device repeats them.' },
    { view: 'batches', sel: '#view .card', say: 'Every batch has an MT code and moves through a lifecycle that the database itself enforces.' },
    { view: 'batches', run: async () => { const id = await firstBatch(); if (id) await openBatch(id); }, sel: '#drawer', say: 'A batch passport: deposits, readings, stirs, inspections and approvals, from first peel to sale.' },
    { view: 'quality', run: () => closeBatch(), sel: '#view .card', say: 'Ready for harvest needs an inspection and a different person\'s one-time code. Maker-checker, by design.' },
    { view: 'market', sel: '#view .card', say: 'Lots go to nearby buyers, ranked by distance, demand, grade and price. Paid only when the gateway confirms.' },
    { view: 'replay', sel: '.rp-stage', say: 'Incident replay: scrub through how a dry batch was rescued, with every rule that fired.' },
    { view: 'impact', sel: '.whatif', say: 'And the what-if planner: scale to a whole ward and see the estimate, with every factor visible.' },
  ];
  const STEPS = [{ view: 'overview', sel: '.rhero', say: 'This first screen is built for your role: your shift, your society, or the whole network.' }, ...ALL].filter(s => !views || views.includes(s.view));
  let on = false, paused = false, idx = 0, abort = null;
  const ghost = el('div', { class: 'ghost', 'aria-hidden': 'true' }, el('i'));
  const cap = el('div', { class: 'apcap', role: 'status', 'aria-live': 'polite' });
  const txt = el('div', { class: 'ap-t' }), bar = el('div', { class: 'ap-bar' }, el('u'));
  const bPause = el('button', { class: 'btn sm', type: 'button' }, 'Pause'), bStop = el('button', { class: 'btn sm', type: 'button' }, 'End demo');
  cap.append(el('span', { class: 'ap-k', text: 'AUTOPILOT DEMO' }), txt, bar, el('div', { class: 'ap-acts' }, bPause, bStop));
  document.body.append(ghost, cap);
  let gx = innerWidth / 2, gy = innerHeight / 2;
  const place = () => { ghost.style.transform = `translate3d(${gx}px,${gy}px,0)`; };
  async function moveTo(x, y, ms = 900) {
    const x0 = gx, y0 = gy, t0 = performance.now();
    await new Promise(res => { const f = now => { const u = Math.min(1, (now - t0) / ms), e = ease(u);
      gx = x0 + (x - x0) * e; gy = y0 + (y - y0) * e - Math.sin(u * Math.PI) * 40; place(); u < 1 && on ? requestAnimationFrame(f) : res(); }; requestAnimationFrame(f); });
  }
  const find = async (sel, ms = 3500) => { const t0 = performance.now(); while (performance.now() - t0 < ms) { const n = $(sel); if (n && n.getBoundingClientRect().height > 0) return n; await sleep(120); } return null; };
  const speak = s => new Promise(res => { if (!Sound.on || !('speechSynthesis' in window)) return res(); try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(s); u.rate = 1.04; u.lang = 'en-IN'; u.onend = res; u.onerror = res; speechSynthesis.speak(u); setTimeout(res, 9000); } catch (e) { res(); } });
  async function run() {
    while (on && idx < STEPS.length) {
      if (paused) { await sleep(200); continue; }
      const s = STEPS[idx];
      bar.firstChild.style.width = ((idx + 1) / STEPS.length * 100) + '%';
      txt.textContent = s.say;
      go(s.view, { keepDrawer: !!s.run });
      await sleep(350);
      if (s.run) await s.run();
      const n = await find(s.sel);
      $$('.ap-hl').forEach(x => x.classList.remove('ap-hl'));
      if (n) { n.scrollIntoView({ block: 'center', behavior: RM ? 'auto' : 'smooth' }); await sleep(380); const r = n.getBoundingClientRect();
        await moveTo(Math.min(innerWidth - 40, r.left + Math.min(r.width * .5, 260)), Math.max(60, r.top + Math.min(r.height * .4, 120)));
        ghost.classList.remove('click'); void ghost.offsetWidth; ghost.classList.add('click'); n.classList.add('ap-hl'); Sound.csfx('tap'); }
      await Promise.all([speak(s.say), sleep(3400)]);
      if (!on) break; if (!paused) idx++;
    }
    if (on) stop(true);
  }
  function start() { if (on) return; on = true; paused = false; idx = 0; document.body.classList.add('autopilot'); cap.classList.add('on'); ghost.classList.add('on'); bPause.textContent = 'Pause'; run(); }
  function stop(done) { on = false; document.body.classList.remove('autopilot'); cap.classList.remove('on'); ghost.classList.remove('on'); $$('.ap-hl').forEach(x => x.classList.remove('ap-hl')); try { speechSynthesis.cancel(); } catch (e) {} if (done) confetti(innerWidth / 2, innerHeight - 120, 60); }
  const pause = (why) => { if (!on || paused) return; paused = true; bPause.textContent = 'Resume'; txt.textContent = why || 'Paused. Press Resume to continue.'; try { speechSynthesis.cancel(); } catch (e) {} };
  bPause.addEventListener('click', e => { e.stopPropagation(); if (paused) { paused = false; bPause.textContent = 'Pause'; } else pause(); });
  bStop.addEventListener('click', e => { e.stopPropagation(); stop(false); });
  // the user always wins: any real input pauses the autopilot
  addEventListener('pointerdown', e => { if (on && !e.target.closest('.apcap')) pause('You took over. Press Resume to continue the tour.'); }, true);
  addEventListener('keydown', e => { if (on && e.key === 'Escape') stop(false); else if (on && !e.target.closest('.apcap')) pause('You took over. Press Resume to continue the tour.'); }, true);
  return { start, stop, get on() { return on; } };
}

// ---------------- INCIDENT REPLAY ----------------
const EV = [
  { t: '06:00', label: 'Reading', temp: 58, moist: 47, cam: { yaw: -.5, pitch: .2, dist: 6.6 }, say: 'U03 at Lake Homes is in its hot phase: 58 °C core, 47 % moisture. All normal.', card: ['READING', 'DS18B20 58.0 °C · capacitive 47 % · 36.2 kg · signed HMAC ✓'] },
  { t: '07:10', label: 'Drying', temp: 60.5, moist: 42, cam: { yaw: -.2, pitch: .32, dist: 5.6 }, say: 'A hot, dry morning. Moisture falls below the 45 % band.', card: ['ALERT · MOISTURE_LOW', '42 % is under the 45–60 % working band · deduplicated, one alert'], kind: 'warn' },
  { t: '07:11', label: 'Rule M1', temp: 60.6, moist: 41.8, cam: { yaw: .2, pitch: .3, dist: 5.2 }, say: 'Rule M1 fires. Mass balance says 1.9 litres to reach 52 %, so the engine proposes one capped spray of 400 ml.', card: ['RECOMMENDATION · M1', 'W = M(t−m)/(1−t) → 1.9 L to 52 % · this spray capped at 400 ml'] },
  { t: '07:12', label: 'Interlocks', temp: 60.6, moist: 41.8, cam: { yaw: .45, pitch: .22, dist: 5.0 }, say: 'Before the pump can run, six checks: device online, a reading under ten minutes old, sensor healthy, moisture under 55 %, spray and daily caps.', card: ['INTERLOCKS 6 / 6 ✓', 'online ✓ · fresh 1 min ✓ · sensor ok ✓ · 41.8 % < 55 % ✓ · 400 ≤ 400 ml ✓ · 400 / 1500 ml today ✓'], kind: 'ok' },
  { t: '07:12', label: 'Spray', temp: 60, moist: 44.5, cam: { yaw: .3, pitch: .28, dist: 5.4 }, fx: 'spray', say: 'The command is queued, the ESP32 re-checks locally, and the pump runs. Signed acknowledgement received.', card: ['PUMP · 400 ml', 'queued → device re-check ✓ → relay 27 on 9.6 s → ack (HMAC) ✓'], kind: 'ok' },
  { t: '07:24', label: 'Re-check', temp: 59, moist: 48.6, cam: { yaw: 0, pitch: .24, dist: 6.0 }, say: 'Twelve minutes later the engine re-checks: moisture is up 6.8 points. Logged against the action.', card: ['RE-CHECK', '41.8 % → 48.6 % (+6.8) · result written to the action row'] },
  { t: '09:40', label: 'Refused', temp: 61, moist: 55.4, cam: { yaw: -.35, pitch: .3, dist: 5.4 }, say: 'An operator taps spray again after a second correction. Moisture reads 55.4 %, so the interlock refuses. Nothing reaches the pump.', card: ['SPRAY REFUSED', 'MOISTURE_LIMIT · 55.4 % ≥ 55 % · logged with the operator\'s name'], kind: 'bad' },
  { t: '13:00', label: 'Stir', temp: 56, moist: 53, cam: { yaw: 1.1, pitch: .06, dist: 5.8 }, fx: 'stir', say: 'Scheduled turn. Lid closed, motor current normal, cool-down passed. The pile dips to 56 °C, then reheats: a good sign.', card: ['STIR · 45 s', 'lid ✓ · motor 1.8 A ✓ · cooldown 6 h ✓ · 3 / 8 today ✓'], kind: 'ok' },
  { t: '15:00', label: 'In band', temp: 58.5, moist: 52, cam: { yaw: -.6, pitch: .22, dist: 6.8 }, say: 'Back in the band at 52 %. Every step is on the audit chain, so anyone can verify what happened and who did it.', card: ['IN BAND ✓', 'moisture 52 % · core 58.5 °C · 9 audit blocks added, chain verified'], kind: 'ok' },
];
export function replayView() {
  const N = EV.length - 1;
  const cv = el('canvas'), lT = el('div', { class: 'clab' }, el('i'), el('b', { text: '—' }), 'core'), lM = el('div', { class: 'clab water' }, el('i'), el('b', { text: '—' }), 'moisture');
  const stage = el('div', { class: 'rp-stage' }, cv, lT, lM, el('div', { class: 'rp-tag mono', text: 'SCENARIO REPLAY · illustrative timeline using the engine\'s real thresholds' }));
  const card = el('div', { class: 'rp-card' }), narr = el('div', { class: 'rp-narr' });
  const gT = el('div', { class: 'rp-g' }, el('span', { text: 'CORE' }), el('b'), el('i', {}, el('u'))), gM = el('div', { class: 'rp-g water' }, el('span', { text: 'MOISTURE' }), el('b'), el('i', {}, el('em', { class: 'band' }), el('u')));
  const clock = el('div', { class: 'rp-clock num' });
  const range = el('input', { type: 'range', min: 0, max: N, step: .001, value: 0, 'aria-label': 'Replay timeline' });
  const ticks = el('div', { class: 'rp-ticks' }, EV.map((e, i) => el('button', { type: 'button', style: { left: (i / N * 100) + '%' }, onclick: () => { seek(i); playing = false; pb.textContent = '▶ Play'; } }, el('b', { text: e.t }), el('span', { text: e.label }))));
  const pb = el('button', { class: 'btn sm pri', type: 'button' }, '▶ Play');
  const node = el('div', { class: 'grid replay' },
    el('div', { class: 'card panel' }, el('h3', {}, 'Incident replay · dry batch rescued at U03', el('span', { class: 'k', text: 'scrub, or press play' })),
      el('div', { class: 'rp-grid' }, stage, el('div', { class: 'rp-side' }, clock, gT, gM, card, narr)),
      el('div', { class: 'rp-scrub' }, pb, el('div', { class: 'rp-track' }, range, ticks))));
  let core = null, playing = false, v = 0, last = 0, cur = -1, fxAt = 0;
  requestAnimationFrame(() => { core = createCore(cv, { controlled: true, labels: { temp: lT, moist: lM } }); render(); });
  function render() {
    const i = Math.min(N - 1, Math.floor(v)), u = v - i, a = EV[i], b = EV[i + 1], e = ease(Math.min(1, u * 1.4));
    const k = u > .55 && v < N ? i + 1 : Math.round(v) === N ? N : i, ev = EV[k];
    const temp = a.temp + (b.temp - a.temp) * e, moist = a.moist + (b.moist - a.moist) * e;
    if (core) { core.set({ temp, moist, weight: 36 }); const c = ev.cam; core.view({ yaw: a.cam.yaw + (b.cam.yaw - a.cam.yaw) * e, pitch: a.cam.pitch + (b.cam.pitch - a.cam.pitch) * e, dist: a.cam.dist + (b.cam.dist - a.cam.dist) * e, speed: ev.fx === 'stir' ? 1 : 0 });
      const now = performance.now(); if (now - fxAt > 700) { fxAt = now; if (ev.fx === 'spray') core.spray(700); if (ev.fx === 'stir') core.stir(700); } }
    lT.querySelector('b').textContent = temp.toFixed(1) + ' °C'; lM.querySelector('b').textContent = moist.toFixed(1) + ' %';
    const tc = `rgb(${tempColor(temp).map(x => Math.round(x * 255)).join(',')})`; lT.style.setProperty('--c', tc);
    gT.querySelector('b').textContent = temp.toFixed(1) + ' °C'; gT.querySelector('u').style.width = ((temp - 20) / 55 * 100) + '%'; gT.querySelector('u').style.background = tc;
    gM.querySelector('b').textContent = moist.toFixed(1) + ' %'; gM.querySelector('u').style.width = ((moist - 20) / 60 * 100) + '%'; gM.classList.toggle('low', moist < 45); gM.classList.toggle('high', moist >= 55);
    clock.textContent = ev.t + ' · ' + ev.label;
    if (k !== cur) { cur = k; card.className = 'rp-card ' + (ev.kind || ''); card.replaceChildren(el('div', { class: 'k', text: ev.card[0] }), el('div', { text: ev.card[1] }));
      card.classList.remove('pop'); void card.offsetWidth; card.classList.add('pop'); narr.textContent = ev.say;
      $$('button', ticks).forEach((t, j) => t.classList.toggle('on', j === k)); Sound.csfx(ev.kind === 'bad' ? 'alert' : 'tap'); }
    range.value = v;
  }
  const seek = x => { v = Math.max(0, Math.min(N, x)); render(); };
  range.addEventListener('input', () => { playing = false; pb.textContent = '▶ Play'; seek(+range.value); });
  pb.addEventListener('click', () => { if (v >= N) v = 0; playing = !playing; pb.textContent = playing ? '❚❚ Pause' : '▶ Play'; last = performance.now(); if (playing) loop(); });
  function loop() { if (!playing || !node.isConnected) return; const now = performance.now(), dt = (now - last) / 1000; last = now;
    const frac = v - Math.floor(v), speed = frac > .55 ? .2 : .6;      // glide between events, then hold on each one so it can be read
    seek(v + dt * speed); if (v >= N) { playing = false; pb.textContent = '↺ Replay'; confetti(innerWidth * .6, innerHeight * .4); return; } requestAnimationFrame(loop); }
  node.stop = () => { playing = false; core && core.stop(); };
  node.play = () => { if (!playing) pb.click(); };
  return node;
}

// ---------------- WHAT-IF PLANNER ----------------
export function whatIf(f = {}) {
  const F = { yield: f.yield ?? .3, co2: f.co2e_per_kg_diverted ?? .5, truck: f.truck_kg ?? 1000, price: 11, unitKg: 25, unitCost: 6900 };
  const S = [['soc', 'Societies', 1, 300, 20, 1], ['flats', 'Flats per society', 40, 500, 168, 1], ['kg', 'Wet waste per flat per day (kg)', .2, .9, .45, .01], ['part', 'Households segregating (%)', 20, 100, 70, 1]];
  const vals = Object.fromEntries(S.map(s => [s[0], s[4]]));
  const out = el('div', { class: 'wi-out' });
  const rows = S.map(([k, label, mn, mx, def, st]) => { const o = el('b', { class: 'num', text: String(def) });
    const r = el('input', { type: 'range', min: mn, max: mx, step: st, value: def, 'aria-label': label, oninput: e => { vals[k] = +e.target.value; o.textContent = e.target.value; calc(); } });
    return el('div', { class: 'wi-row' }, el('label', {}, label, o), r); });
  const tile = (v, l, sub, est = true) => el('div', { class: 'wi-t' }, el('b', { class: 'num', text: v }), el('span', { text: l }), el('small', {}, est ? el('em', { class: 'est-tag', text: 'ESTIMATE' }) : null, ' ' + sub));
  function calc() {
    const day = vals.soc * vals.flats * vals.kg * vals.part / 100, comp = day * 30 * F.yield, units = Math.ceil(day / F.unitKg), capex = units * F.unitCost, rev = comp * F.price;
    const fmt = (n, d = 0) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: d });
    out.replaceChildren(
      tile(fmt(day) + ' kg', 'wet waste kept out of landfill / day', `${vals.soc} × ${vals.flats} flats × ${vals.kg} kg × ${vals.part}%`),
      tile(fmt(comp) + ' kg', 'compost / month', `× ${F.yield} yield (the engine's learned prior)`),
      tile(fmt(day * 365 * F.co2 / 1000, 1) + ' t', 'CO₂e avoided / year', `× ${F.co2} kg CO₂e per kg diverted`),
      tile(fmt(day * 365 / F.truck) + '', 'tipper-truck trips avoided / year', `${F.truck} kg per trip`),
      tile(fmt(units), 'CompostIQ units needed', `${F.unitKg} kg/day per 60 L drum · ${inr(capex)} hardware`),
      tile(inr(rev), 'indicative compost sales / month', `₹${F.price}/kg grade-B indicative · payback ≈ ${rev > 0 ? fmt(capex / rev, 1) : '—'} months`));
  }
  calc();
  return el('div', { class: 'card panel whatif' }, el('h3', {}, 'What-if planner · scale to a ward', el('span', { class: 'k', text: 'every factor shown · nothing here is measured' })),
    el('div', { class: 'wi-grid' }, el('div', { class: 'wi-in' }, rows), out));
}
