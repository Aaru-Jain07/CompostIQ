import { t, apply, langSelect, onLang } from './i18n.js';
import { Sound } from './audio.js';
import { el, $, $$, api, cursor, magnetic, toast, RM, LITE } from './core.js';

apply(); cursor(); magnetic();
$('#langSlot').appendChild(langSelect()); Sound.bindButton($('#snd'));
const next = new URLSearchParams(location.search).get('next') || '/app.html';
// nothing blocks the form: session check + config run in parallel, and the command centre is prefetched while you type
api('auth/me').then(m => { if (m.user) location.replace(next); }).catch(() => {});
let cfg = { providers: {} };
const cfgP = api('config').then(c => (cfg = c)).catch(() => cfg);
for (const [rel, href, as] of [['prefetch', '/app.html'], ['modulepreload', '/js/app.js'], ['modulepreload', '/js/core3d.js'], ['modulepreload', '/js/geo3d.js'], ['prefetch', '/css/app.css', 'style'], ['prefetch', '/css/cc.css', 'style'], ['prefetch', '/operator.html']]) {
  const l = document.createElement('link'); l.rel = rel; l.href = href; if (as) l.as = as; document.head.appendChild(l); }

// ---------- audit tape: the session prints its own trail (topic: every action logged) ----------
const tape = $('#tape'); let lines = 0;
function log(txt, bad = false) {
  const now = new Date().toLocaleTimeString('en-IN', { hour12: false });
  tape.prepend(el('div', { class: 'ln' + (bad ? ' bad' : '') }, `${now} `, el('b', { text: '›' }), ' ' + txt));
  if (++lines > 40) tape.lastChild.remove();
}
log('compost yard online · TLS session'); log('interlocks + audit chain armed');

// ---------- living soil: worms gather to the cursor, roots grow, peels you "type" sink and compost ----------
const cv = $('#rain'), g = cv.getContext('2d');
let W, H, ground, mx = -999, my = -999, burst = 0, bg = null;
const grains = [], worms = [], peels = [], roots = [];
function paintBg() {           // soil strata drawn ONCE to an offscreen canvas (no per-frame cost)
  bg = document.createElement('canvas'); bg.width = W; bg.height = H; const b = bg.getContext('2d');
  const sky = b.createLinearGradient(0, 0, 0, ground); sky.addColorStop(0, '#040604'); sky.addColorStop(1, '#0b1409'); b.fillStyle = sky; b.fillRect(0, 0, W, ground);
  const bands = ['#2a1b10', '#3A2616', '#2f1f12', '#4a311c', '#24170d', '#1a110a'];
  let y = ground;
  bands.forEach((c, i) => { const hgt = (H - ground) / bands.length * (0.8 + (i % 3) * .2); b.fillStyle = c; b.beginPath(); b.moveTo(0, y);
    for (let x = 0; x <= W; x += 40) b.lineTo(x, y + Math.sin(x * .01 + i) * 6); b.lineTo(W, H); b.lineTo(0, H); b.fill(); y += hgt; });
  for (let i = 0; i < W * (H - ground) / 900; i++) { b.fillStyle = `rgba(${150 + Math.random() * 60},${100 + Math.random() * 40},${60 + Math.random() * 30},${.08 + Math.random() * .18})`; b.fillRect(Math.random() * W, ground + Math.random() * (H - ground), 2, 2); }
  b.strokeStyle = 'rgba(124,255,107,.55)'; b.lineWidth = 1.5; b.beginPath(); b.moveTo(0, ground); for (let x = 0; x <= W; x += 40) b.lineTo(x, ground + Math.sin(x * .01) * 6); b.stroke();
  for (let i = 0; i < W / 18; i++) { const x = Math.random() * W, h = 6 + Math.random() * 18; b.strokeStyle = `rgba(124,255,107,${.3 + Math.random() * .5})`; b.lineWidth = 1.2; b.beginPath(); b.moveTo(x, ground + 2); b.quadraticCurveTo(x + 3, ground - h * .6, x + (Math.random() - .5) * 8, ground - h); b.stroke(); }
}
function size() {
  W = cv.width = innerWidth; H = cv.height = innerHeight; ground = H * .52; paintBg();
  grains.length = 0; for (let i = 0; i < (LITE ? 90 : 180); i++) grains.push({ x: Math.random() * W, y: ground + Math.random() * (H - ground), vx: 0, vy: 0, r: 1 + Math.random() * 2.2, c: Math.random() < .12 ? '#7CFF6B' : '#C98B5B' });
  worms.length = 0; for (let k = 0; k < (LITE ? 3 : 6); k++) { const x = Math.random() * W, y = ground + 40 + Math.random() * (H - ground - 80); worms.push({ seg: Array.from({ length: 16 }, () => ({ x, y })), a: Math.random() * 6.28, sp: .6 + Math.random() * .5 }); }
  roots.length = 0; for (let k = 0; k < 7; k++) roots.push({ pts: [{ x: (k + .5) * W / 7, y: ground }], a: Math.PI / 2, done: false });
}
size(); addEventListener('resize', size);
addEventListener('pointermove', e => { mx = e.clientX; my = e.clientY; }, { passive: true });
function peelDrop() {
  if (RM) return;
  const v = $('#vault').getBoundingClientRect();
  peels.push({ x: v.left + v.width * (.15 + Math.random() * .7), y: v.top - 10, vy: 0, rot: Math.random() * 6, c: ['#FF9F43', '#7CFF6B', '#D4FF5A', '#C98B5B', '#FFB547'][(Math.random() * 5) | 0], s: 7 + Math.random() * 6, life: 1 });
}
(function soil() {
  g.drawImage(bg, 0, 0);
  for (const r of roots) {           // roots grow downward and bend toward the cursor when it is underground
    const p = r.pts[r.pts.length - 1];
    if (!r.done && !RM) {
      const want = my > ground ? Math.atan2(my - p.y, mx - p.x) : Math.PI / 2;
      r.a += Math.sin(performance.now() / 900 + p.x) * .05 + (want - r.a) * .02;
      r.pts.push({ x: p.x + Math.cos(r.a) * 1.2, y: p.y + Math.max(.2, Math.sin(r.a)) * 1.2 });
      if (r.pts.length > 340 || p.y > H) r.done = true;
    }
    g.strokeStyle = 'rgba(212,255,90,.32)'; g.lineWidth = 1.4; g.beginPath(); r.pts.forEach((q, i) => i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y)); g.stroke();
  }
  for (const s of grains) {          // grains are pushed by the cursor
    const dx = s.x - mx, dy = s.y - my, d2 = dx * dx + dy * dy;
    if (d2 < 14000) { const f = (14000 - d2) / 14000 * .6; s.vx += dx * f * .02; s.vy += dy * f * .02; }
    s.vx *= .9; s.vy *= .9; s.x += s.vx + (RM ? 0 : Math.sin((performance.now() + s.r * 999) / 1700) * .08); s.y += s.vy;
    if (s.y < ground + 4) s.y = ground + 4;
    g.fillStyle = s.c; g.globalAlpha = .55; g.fillRect(s.x, s.y, s.r, s.r); g.globalAlpha = 1;
  }
  for (const w of worms) {           // earthworms: smooth wander, steer toward the cursor, wriggle faster while you type
    const h = w.seg[0];
    if (!RM) {
      let want = w.a + Math.sin(performance.now() / 700 + w.sp * 9) * .08;
      if (my > ground && Math.hypot(mx - h.x, my - h.y) < 320) want = Math.atan2(my - h.y, mx - h.x);
      let da = ((want - w.a + Math.PI * 3) % (Math.PI * 2)) - Math.PI; w.a += da * .06;
      const v = w.sp * (1 + burst * 2.5);
      h.x += Math.cos(w.a) * v; h.y += Math.sin(w.a) * v;
      if (h.y < ground + 16) { h.y = ground + 16; w.a = Math.abs(w.a); } if (h.y > H - 10) { h.y = H - 10; w.a = -Math.abs(w.a); }
      if (h.x < -30) h.x = W + 30; if (h.x > W + 30) h.x = -30;
      for (let i = 1; i < w.seg.length; i++) { const a = w.seg[i - 1], b = w.seg[i], dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1; b.x = a.x + dx / d * 5; b.y = a.y + dy / d * 5; }
    }
    g.lineCap = 'round';
    for (let i = w.seg.length - 1; i > 0; i--) { const a = w.seg[i], b = w.seg[i - 1]; g.strokeStyle = i % 3 ? '#C98B5B' : '#a46b42'; g.lineWidth = 7 - i * .25; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke(); }
    g.fillStyle = '#e3a676'; g.beginPath(); g.arc(h.x, h.y, 3.6, 0, 6.3); g.fill();
  }
  for (const p of peels) {           // peels fall, hit the soil, sink and turn into a green compost bloom
    if (p.y < ground) { p.vy += .35; p.y += p.vy; p.rot += .12; } else { p.y += .4; p.life -= .012; if (p.life > .3 && Math.random() < .2) grains.push({ x: p.x + (Math.random() - .5) * 20, y: p.y, vx: 0, vy: 0, r: 1.6, c: '#7CFF6B' }); }
    g.save(); g.translate(p.x, p.y); g.rotate(p.rot); g.globalAlpha = Math.max(0, p.life); g.fillStyle = p.c; g.beginPath(); g.ellipse(0, 0, p.s, p.s * .45, 0, 0, 6.3); g.fill(); g.restore();
    if (p.y >= ground && p.life < .7) { g.strokeStyle = `rgba(124,255,107,${p.life * .6})`; g.lineWidth = 1.5; g.beginPath(); g.arc(p.x, p.y, (1 - p.life) * 40, 0, 6.3); g.stroke(); }
  }
  for (let i = peels.length - 1; i >= 0; i--) if (peels[i].life <= 0) peels.splice(i, 1);
  if (grains.length > 320) grains.splice(180, grains.length - 320);
  g.globalAlpha = 1;
  burst = Math.max(0, burst - .02);
  requestAnimationFrame(soil);
})();

// ---------- the vault dial: rotates on every keystroke; colour = password strength ----------
const ring = $('#ring');
ring.innerHTML = '<circle cx="100" cy="100" r="92" fill="none" stroke="rgba(124,255,107,.12)" stroke-width="2"/>' +
  Array.from({ length: 60 }, (_, i) => { const a = i * 6 * Math.PI / 180, r0 = i % 5 ? 88 : 84; return `<line x1="${100 + Math.cos(a) * r0}" y1="${100 + Math.sin(a) * r0}" x2="${100 + Math.cos(a) * 96}" y2="${100 + Math.sin(a) * 96}" stroke="${i % 5 ? 'rgba(124,255,107,.3)' : '#7CFF6B'}" stroke-width="${i % 5 ? 1 : 2}"/>`; }).join('') +
  '<circle id="str" cx="100" cy="100" r="99" fill="none" stroke="#7CFF6B" stroke-width="2.5" stroke-dasharray="0 700" transform="rotate(-90 100 100)" style="transition:stroke-dasharray .4s,stroke .4s"/>';
let rot = 0;
function turn(dir = 1) { rot += 6 * dir; ring.style.transform = `rotate(${rot}deg)`; if (!RM) $('#auth').animate([{ boxShadow: '0 0 70px -8px rgba(124,255,107,.75)' }, { boxShadow: '0 0 60px -20px rgba(124,255,107,.45)' }], { duration: 320, easing: 'cubic-bezier(.22,1,.36,1)' }); }
function coinDrop() { peelDrop(); burst = Math.min(1, burst + .25); return;
  if (RM) return; const v = $('#vault').getBoundingClientRect(); const c = el('i', { class: 'coinf', text: '₹' }); document.body.appendChild(c);
  const sx = v.left + v.width * (.2 + Math.random() * .6), sy = v.top - 20, ex = v.left + v.width / 2 - 11, ey = v.bottom - 8;
  c.animate([{ transform: `translate(${sx}px,${sy}px) rotate(0)` }, { transform: `translate(${ex}px,${ey}px) rotate(540deg)`, opacity: .2 }], { duration: 700, easing: 'cubic-bezier(.55,0,.8,.3)' }).onfinish = () => c.remove();
}
const keyCount = {};
$$('input').forEach(i => {
  i.addEventListener('focus', () => log(`${i.id} field focused`));
  i.addEventListener('input', e => {
    keyCount[i.id] = (keyCount[i.id] || 0) + 1; turn(e.inputType && e.inputType.startsWith('delete') ? -1 : 1); Sound.sfx('key');
    
    if (i.id === 'pw' || i.id === 'email') coinDrop();
    if (keyCount[i.id] % 6 === 1) log(`${i.id}: ${i.type === 'password' ? '•'.repeat(Math.min(8, i.value.length)) : i.value.length + ' chars'}`);
  });
});
function strength(p) { let s = 0; if (p.length >= 8) s++; if (p.length >= 12) s++; if (/[A-Z]/.test(p) && /[a-z]/.test(p)) s++; if (/\d/.test(p)) s++; if (/[^A-Za-z0-9]/.test(p)) s++; return s; }
$('#pw').addEventListener('input', () => {
  const s = strength($('#pw').value), col = s <= 1 ? '#FF5A5F' : s <= 3 ? '#FFB547' : '#7CFF6B';
  const st = $('#str'); st.setAttribute('stroke', col); st.setAttribute('stroke-dasharray', `${s / 5 * 622} 700`);
  $$('#meter i').forEach((m, k) => { m.style.background = k < s ? col : ''; });
});
$('#pw').addEventListener('keyup', e => { const on = e.getModifierState && e.getModifierState('CapsLock'); if (on !== $('#caps').classList.contains('on')) log('caps lock ' + (on ? 'ON' : 'off'), on); $('#caps').classList.toggle('on', on); });
$('#eye').addEventListener('click', () => { const p = $('#pw'); p.type = p.type === 'password' ? 'text' : 'password'; $('#eye').textContent = p.type === 'password' ? 'SHOW' : 'HIDE'; });

// ---------- views ----------
let mode = 'in';
const show = id => { $$('.view').forEach(v => v.classList.toggle('on', v.id === id)); Sound.sfx('whoosh'); log('view: ' + id.slice(2)); };
$$('[data-back]').forEach(b => b.addEventListener('click', () => show('v-main')));
addEventListener('keydown', e => { if (e.key === 'Escape') { show('v-main'); $('#sheet').classList.remove('on'); } });
$$('.tabs button').forEach(b => b.addEventListener('click', () => {
  mode = b.dataset.tab; $$('.tabs button').forEach(x => x.classList.toggle('on', x === b)); $$('.up-only').forEach(n => n.hidden = mode !== 'up');
  $('#go').dataset.i18n = mode === 'up' ? 'si_create' : 'si_signin'; $('#go').textContent = t($('#go').dataset.i18n); $('#pw').autocomplete = mode === 'up' ? 'new-password' : 'current-password';
  Sound.sfx('click'); log('mode: ' + (mode === 'up' ? 'create account' : 'sign in'));
}));
$('#toForgot').addEventListener('click', () => { $('#femail').value = $('#email').value; show('v-forgot'); });
$('#toPhone').addEventListener('click', () => show('v-phone'));

function denied(msg) { $('#auth').classList.remove('shake'); void $('#auth').offsetWidth; $('#auth').classList.add('shake'); Sound.sfx('bad'); log('DENIED · ' + msg, true); }
function enter(r) {
  Sound.sfx('upi'); burst = 1; log(`ACCESS GRANTED · ${r.user.role.replace('_', ' ')}`);
  $('#doors').classList.add('close');
  document.body.appendChild(el('div', { class: 'grantw' }, el('span', { class: 'stamp on', text: 'access granted' })));
  const phone = matchMedia('(max-width: 820px)').matches;
  setTimeout(() => location.href = r.user.role === 'BUYER' ? '/buyer.html' : r.user.role === 'OPERATOR' && (phone || next === '/operator.html') ? '/operator.html' : (r.new ? '/app.html?tour=1' : next), RM ? 0 : 380);
}
$('#f-main').addEventListener('submit', async e => {
  e.preventDefault(); $('#err').textContent = '';
  const body = { email: $('#email').value.trim(), password: $('#pw').value };
  if (!body.email || body.password.length < (mode === 'up' ? 8 : 1)) { $('#err').textContent = mode === 'up' ? 'Use a valid email and an 8+ character password.' : 'Enter your email and password.'; denied('incomplete form'); return; }
  log('verifying credentials…');
  try { enter(mode === 'up' ? await api('auth/signup', { body: { ...body, name: $('#name').value.trim(), role: $('#role').value } }) : await api('auth/login', { body })); }
  catch (err) { $('#err').textContent = err.message; denied(err.code || 'error'); }
});
$('#f-forgot').addEventListener('submit', async e => {
  e.preventDefault(); $('#ferr').textContent = '';
  try { const r = await api('auth/forgot', { body: { email: $('#femail').value.trim() } }); log('reset code requested'); $('#f-reset').hidden = false;
    $('#fdemo').replaceChildren(el('p', { style: { color: 'var(--neon)', fontSize: '13px' }, text: r.message }), r.demo_code ? el('div', { class: 'democode', text: `DEMO CODE (email not configured): ${r.demo_code}` }) : null); }
  catch (err) { $('#ferr').textContent = err.message; }
});
$('#f-reset').addEventListener('submit', async e => {
  e.preventDefault();
  try { await api('auth/reset', { body: { email: $('#femail').value.trim(), code: $('#fcode').value.trim(), password: $('#fpw').value } }); toast('Password updated — sign in'); log('password reset ✓'); show('v-main'); $('#email').value = $('#femail').value; }
  catch (err) { $('#ferr').textContent = err.message; denied('bad code'); }
});
$('#f-phone').addEventListener('submit', async e => {
  e.preventDefault(); $('#perr').textContent = '';
  try { const r = await api('auth/phone/start', { body: { phone: $('#phone').value } }); log('OTP sent'); $('#f-otp').hidden = false;
    $('#pdemo').replaceChildren(r.demo_code ? el('div', { class: 'democode', text: `DEMO CODE (SMS not configured): ${r.demo_code}` }) : el('p', { text: 'Code sent by SMS.' })); }
  catch (err) { $('#perr').textContent = err.message; }
});
$('#f-otp').addEventListener('submit', async e => { e.preventDefault(); try { enter(await api('auth/phone/verify', { body: { phone: $('#phone').value, code: $('#otp').value.trim() } })); } catch (err) { $('#perr').textContent = err.message; denied('bad OTP'); } });

// ---------- providers: real when keys exist, honest sheet otherwise ----------
let P = {};
cfgP.then(() => { P = { ...(cfg.oauth || {}), google: !!cfg.google_client_id }; initGoogle(); });
function sheet(name) {
  $('#shK').textContent = name.toUpperCase() + ' SIGN-IN'; $('#shH').textContent = 'Not configured on this server';
  $('#shP').textContent = name === 'apple' ? 'Sign in with Apple needs a paid Apple developer key. Add it in production.' : `Add ${name === 'google' ? 'GOOGLE_CLIENT_ID' : name === 'github' ? 'GITHUB_CLIENT_ID + GITHUB_CLIENT_SECRET' : 'MICROSOFT_CLIENT_ID + MICROSOFT_CLIENT_SECRET'} to .env and restart.`;
  $('#sheet').classList.add('on'); log(name + ' sign-in: not configured');
}
$('#shClose').addEventListener('click', () => $('#sheet').classList.remove('on'));
$('#shDemo').addEventListener('click', () => { $('#sheet').classList.remove('on'); typeIn(DEMO[1]); });
$$('.soc button').forEach(b => b.addEventListener('click', () => {
  const p = b.dataset.p;
  if (p === 'google' && P.google && window.google) { google.accounts.id.prompt(); return; }
  if ((p === 'github' || p === 'microsoft') && P[p]) { location.href = `/api/auth/oauth/${p}/start`; return; }
  sheet(p);
}));
function initGoogle() { if (!(P.google && cfg.google_client_id)) return;
  const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
  s.onload = () => { google.accounts.id.initialize({ client_id: cfg.google_client_id, callback: async r => { try { enter(await api('auth/google', { body: { credential: r.credential } })); } catch (e) { $('#err').textContent = e.message; } } });
    google.accounts.id.renderButton($('#gsi'), { theme: 'filled_black', size: 'large', width: 340 }); };
  document.head.appendChild(s);
}

// ---------- demo role cards: they TYPE themselves in (so judges see the real form work) ----------
const DEMO = [['🏢', 'Society admin', 'society@compostiq.demo', 'Neelkanth Heights · approves listings, sees the whole society'], ['🧑‍🌾', 'Operator', 'operator@compostiq.demo', 'Sensors, stirring, intake, inspections · phone app'],
  ['✅', 'Second operator (checker)', 'operator2@compostiq.demo', 'Approves harvests the first operator inspected · maker-checker'], ['🌱', 'Compost buyer', 'buyer@compostiq.demo', 'Green Leaf Nursery · marketplace + own orders'],
  ['🛰️', 'Platform admin', 'admin@compostiq.demo', 'All six societies · fleet map · audit']];
let typing = false;
async function typeIn([, label, email]) {
  if (typing) return; typing = true; show('v-main'); if (mode !== 'in') $('.tabs button[data-tab="in"]').click();
  log(`demo login: ${label}`); $('#email').value = ''; $('#pw').value = '';
  const wait = ms => new Promise(r => setTimeout(r, RM ? 0 : ms));
  for (const [inp, txt] of [[$('#email'), email], [$('#pw'), 'Compost@2026']]) {
    inp.focus();
    for (const ch of txt) { inp.value += ch; inp.dispatchEvent(new Event('input', { bubbles: true })); await wait(7); }
  }
  await wait(60); typing = false; $('#f-main').requestSubmit();
}
$('#demo').replaceChildren(...DEMO.map(d => el('button', { class: 'rc', type: 'button', onclick: e => { e.currentTarget.classList.add('typing'); typeIn(d); } },
  el('span', { class: 'av', text: d[0] }), el('div', {}, el('b', { text: d[1] }), el('span', { text: d[3] }), el('div', { class: 'k', style: { marginTop: '4px' }, text: d[2] })))));
onLang(() => { $('#go').textContent = t($('#go').dataset.i18n || 'si_signin'); });
