// Shared UI kernel: el() builder (XSS-safe), api(), toasts, reticle cursor, magnetic buttons, scramble headings,
// hold-to-approve, voice input, and VERMI - the named robot assistant.
import { t, langInfo, onLang } from './i18n.js';
import { Sound } from './audio.js';

export const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
export const LITE = (navigator.hardwareConcurrency || 8) <= 4;

export function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(n.style, v);
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else if (k === 'text') n.textContent = v;
    else if (k === 'html') n.innerHTML = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) n.append(k.nodeType ? k : document.createTextNode(String(k)));
  return n;
}
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const inr = (n, d = 0) => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: d });
export const lakh = n => n >= 1e7 ? '₹' + (n / 1e7).toFixed(2) + ' Cr' : n >= 1e5 ? '₹' + (n / 1e5).toFixed(1) + ' L' : inr(n);
export const fmtT = s => { try { return new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch (e) { return s; } };
export const idem = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2));

export async function api(path, opts = {}) {
  const o = { credentials: 'same-origin', headers: {}, ...opts };
  if (o.body && typeof o.body !== 'string') { o.body = JSON.stringify(o.body); o.headers['Content-Type'] = 'application/json'; }
  if (o.body && !o.method) o.method = 'POST';
  const r = await fetch('/api/' + path.replace(/^\//, ''), o);
  let d = null; try { d = await r.json(); } catch (e) {}
  if (!r.ok) { const err = new Error((d && d.message) || r.statusText); err.status = r.status; err.code = d && d.error; throw err; }
  return d;
}

// ---------- toasts ----------
let tbox;
export function toast(msg, { title = '', kind = '', ms = 4200 } = {}) {
  if (!tbox) { tbox = el('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.appendChild(tbox); }
  const n = el('div', { class: 'toast ' + kind }, title ? el('b', { text: title }) : null, el('span', { text: msg }));
  tbox.appendChild(n); requestAnimationFrame(() => n.classList.add('on'));
  setTimeout(() => { n.classList.remove('on'); setTimeout(() => n.remove(), 500); }, ms);
}

// ---------- reticle cursor (own rAF loop) ----------
export function cursor() {
  if (matchMedia('(hover:none)').matches) return;
  const c = el('div', { class: 'cur', 'aria-hidden': 'true' }, el('i'), el('b', { text: '❦' }));
  document.body.appendChild(c);
  let x = innerWidth / 2, y = innerHeight / 2, cx = x, cy = y;
  let raf = 0;
  const loop = () => {      // runs only while the reticle is catching up with the pointer; idle = no work at all
    cx += (x - cx) * (RM ? 1 : .22); cy += (y - cy) * (RM ? 1 : .22);
    c.style.transform = `translate3d(${cx}px,${cy}px,0)`;
    raf = Math.abs(x - cx) + Math.abs(y - cy) > .3 ? requestAnimationFrame(loop) : 0;
  };
  addEventListener('pointermove', e => { x = e.clientX; y = e.clientY; if (!raf) raf = requestAnimationFrame(loop); }, { passive: true });
  addEventListener('pointerover', e => { c.classList.toggle('big', !!e.target.closest('a,button,input,select,textarea,[data-hot]')); });
  loop();
  return c;
}

export function magnetic(root = document) {
  if (RM || matchMedia('(hover:none)').matches) return;
  $$('.mag', root).forEach(b => {
    b.addEventListener('pointermove', e => {
      const r = b.getBoundingClientRect(), dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
      if (Math.hypot(dx, dy) < 95) b.style.transform = `translate(${dx * .22}px,${dy * .22}px)`;
    });
    b.addEventListener('pointerleave', () => { b.style.transform = ''; });
    b.addEventListener('pointerenter', () => Sound.sfx('hover'));
  });
}

const GLY = '0123456789ABCDEF#%°kg';
export function scramble(node, text) {
  const target = text ?? node.textContent;
  if (RM) { node.textContent = target; return; }
  let p = 0; clearInterval(node._sc);
  node._sc = setInterval(() => {
    p += 1.8;
    node.textContent = [...target].map((ch, i) => i < p || ch === ' ' ? ch : GLY[(Math.random() * GLY.length) | 0]).join('');
    if (p >= target.length) { clearInterval(node._sc); node.textContent = target; }
  }, 22);
}
export function scrambleOnView(root = document) {
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { scramble(e.target, e.target.textContent); io.unobserve(e.target); } }), { threshold: .4 });
  $$('[data-scramble]', root).forEach(n => io.observe(n));
}

// ---------- hold to approve (button or keyboard A) ----------
export function holdButton(btn, onDone, ms = 1000) {
  if (!btn.querySelector('.ring')) btn.prepend(el('span', { class: 'ring' }));
  let raf, t0;
  const stop = () => { cancelAnimationFrame(raf); btn.classList.remove('holding'); btn.style.setProperty('--p', 0); };
  const start = e => {
    if (e.type === 'keydown' && (e.repeat || (e.key !== ' ' && e.key !== 'Enter'))) return;
    e.preventDefault(); t0 = performance.now(); btn.classList.add('holding');
    const tick = () => {
      const p = Math.min(100, (performance.now() - t0) / ms * 100);
      btn.style.setProperty('--p', p);
      if (p >= 100) { stop(); Sound.csfx('ok'); onDone(); return; }
      raf = requestAnimationFrame(tick);
    };
    tick();
  };
  btn.addEventListener('pointerdown', start); btn.addEventListener('keydown', start);
  ['pointerup', 'pointerleave', 'keyup', 'blur'].forEach(ev => btn.addEventListener(ev, stop));
  btn.title = 'Hold to confirm';
}

// ---------- voice input (Web Speech API, follows the chosen language) ----------
export function voiceInput(onText, onState) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return null;
  let rec = null;
  return {
    start() {
      rec = new SR(); rec.lang = langInfo().sp; rec.interimResults = true; rec.maxAlternatives = 1;
      let final = '';
      rec.onresult = e => { let interim = ''; for (const r of e.results) (r.isFinal ? (final = r[0].transcript) : (interim += r[0].transcript)); onText(final || interim, !!final); };
      rec.onend = () => onState && onState(false); rec.onerror = () => onState && onState(false);
      rec.start(); onState && onState(true);
    },
    stop() { rec && rec.stop(); },
  };
}
export function speak(text) {
  if (!('speechSynthesis' in window) || !Sound.on) return;
  const u = new SpeechSynthesisUtterance(text); u.lang = langInfo().sp; u.rate = 1.02;
  speechSynthesis.cancel(); speechSynthesis.speak(u);
}

// ---------- VERMI robot ----------
const ROBOT = `<svg viewBox="0 0 80 92" aria-hidden="true"><defs><linearGradient id="sg" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#7CFF6B"/><stop offset=".6" stop-color="#D4FF5A"/><stop offset="1" stop-color="#7CFF6B"/></linearGradient>
<linearGradient id="sb" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#C98B5B"/><stop offset="1" stop-color="#7A4A2A"/></linearGradient></defs>
<g class="ant"><path d="M40 15 V6" stroke="#7CFF6B" stroke-width="2.2" stroke-linecap="round"/><path d="M40 8 c-1-4.4-4.6-7-9-6.6 .3 4.6 4 7.2 9 6.6z" fill="#7CFF6B"/><path d="M40 7 c.8-3.6 4-5.8 7.6-5.4-.4 3.8-3.6 6-7.6 5.4z" fill="#D4FF5A"/></g>
<rect x="13" y="14" width="54" height="40" rx="20" fill="#0d1a0b" stroke="url(#sg)" stroke-width="2.4"/>
<rect x="20" y="22" width="40" height="22" rx="11" fill="#030603"/>
<g class="pupils"><ellipse class="eye" cx="31" cy="33" rx="4.4" ry="5.2" fill="#7CFF6B"/><ellipse class="eye" cx="49" cy="33" rx="4.4" ry="5.2" fill="#7CFF6B"/></g>
<path d="M34 40 q6 3.6 12 0" stroke="#D4FF5A" stroke-width="2" fill="none" stroke-linecap="round"/>
<circle cx="22" cy="44" r="2.2" fill="#FF9F43" opacity=".7"/><circle cx="58" cy="44" r="2.2" fill="#FF9F43" opacity=".7"/>
<rect x="21" y="56" width="38" height="9" rx="4.5" fill="url(#sb)"/><rect x="24" y="66.5" width="32" height="8.5" rx="4.2" fill="url(#sb)" opacity=".92"/>
<rect x="28" y="76.5" width="24" height="8" rx="4" fill="url(#sb)" opacity=".84"/><path d="M30 60.5h20M32 70.8h16M35 80.5h10" stroke="#3A2616" stroke-width="1.4" stroke-linecap="round"/></svg>`;

export function createVermi({ ask, chips = [], greetKey = 'vermi_q', onOpen } = {}) {
  const bot = el('button', { class: 'vermi', 'aria-label': 'Open VERMI assistant', 'data-hot': '1' });
  bot.innerHTML = ROBOT; bot.appendChild(el('span', { class: 'tag', text: 'VERMI · ASK ME' }));
  const log = el('div', { class: 'log', role: 'log', 'aria-live': 'polite' });
  const inp = el('input', { class: 'inp', 'data-i18n-ph': 'cc_ask', placeholder: t('cc_ask'), 'aria-label': 'Message VERMI' });
  const mic = el('button', { class: 'mic', title: 'Speak (uses your selected language)', 'aria-label': 'Voice input' });
  mic.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
  const send = el('button', { class: 'btn sm pri', text: '→', 'aria-label': 'Send' });
  const panel = el('div', { class: 'chat', role: 'dialog', 'aria-label': 'VERMI assistant' },
    el('header', {}, el('div', { style: { width: '30px', height: '34px' }, html: '' }), el('div', {}, el('div', { style: { fontWeight: 700 } }, 'VERMI'),
      el('div', { class: 'k', style: { fontSize: '9.5px' } }, 'Compost robot · numbers from the engine')), el('button', { class: 'btn sm', style: { marginLeft: 'auto' }, text: '✕', 'aria-label': 'Close', onclick: () => toggle(false) })),
    log, el('div', { class: 'composer' }, inp, mic, send));
  panel.querySelector('header div').innerHTML = ROBOT;
  document.body.append(bot, panel);
  let open = false, greeted = false;
  const add = (text, who = 'bot', meta = '', actions = []) => {
    const m = el('div', { class: 'msg ' + who }, text, meta ? el('small', { text: meta }) : null);
    if (actions.length) m.appendChild(el('div', { class: 'chips', style: { marginTop: '8px' } }, actions.map(a => el('button', { class: 'chip', text: a.label, onclick: () => a.run ? a.run() : run(a.q) }))));
    log.appendChild(m); log.scrollTop = log.scrollHeight; return m;
  };
  async function run(q) {
    if (!q) return; add(q, 'me'); inp.value = ''; Sound.csfx('msg');
    const thinking = add('…', 'bot');
    try { const r = await ask(q); thinking.remove(); add(r.text, 'bot', r.meta || '', r.actions || []); if (r.speak) speak(r.text); }
    catch (e) { thinking.remove(); add('I could not reach the engine just now (' + e.message + '). Try again in a moment.', 'bot'); }
  }
  function toggle(v = !open) {
    open = v; panel.classList.toggle('on', open); Sound.sfx(open ? 'route' : 'click');
    if (open && !greeted) { greeted = true; add(t(greetKey), 'bot', '', chips); }
    if (open) { inp.focus(); onOpen && onOpen(); }
  }
  bot.addEventListener('click', () => toggle());
  send.addEventListener('click', () => run(inp.value.trim()));
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') run(inp.value.trim()); });
  const v = voiceInput((txt, fin) => { inp.value = txt; if (fin) run(txt); }, on => mic.classList.toggle('rec', on));
  if (!v) { mic.disabled = true; mic.title = 'Voice not supported in this browser - text works'; }
  mic.addEventListener('click', () => { if (!v) return; mic.classList.contains('rec') ? v.stop() : v.start(); });
  onLang(() => { inp.placeholder = t('cc_ask'); });
  // eyes glance at the pointer
  const pupils = bot.querySelector('.pupils');
  addEventListener('pointermove', e => {
    const r = bot.getBoundingClientRect(); const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    const d = Math.min(1, Math.hypot(dx, dy) / 400); const a = Math.atan2(dy, dx);
    pupils.style.transform = `translate(${Math.cos(a) * 3 * d}px,${Math.sin(a) * 2.4 * d}px)`;
  }, { passive: true });
  setTimeout(() => { bot.classList.add('nudge'); setTimeout(() => bot.classList.remove('nudge'), 3500); }, 4000);
  return { toggle, add, run, log };
}
