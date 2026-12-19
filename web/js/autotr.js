// Whole-page translation. The hand-written dictionary (data-i18n / t()) wins; every OTHER visible English string on the
// page - including content rendered later (tables, toasts, case drawers, the robot) - is translated automatically:
// 1) the browser's own on-device Translator (Chrome), 2) the server (/api/translate: cache -> LLM key -> Google).
// Originals are kept so switching back to English is exact. Numbers, amounts, codes and emails are never sent.
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'CODE', 'PRE', 'TEXTAREA', 'SVG', 'CANVAS', 'KBD']);
const ATTRS = ['placeholder', 'title', 'aria-label'];
const orig = new WeakMap();          // text node -> English original
const origAttr = new WeakMap();      // element -> {attr: English}
let cur = 'en', mo = null, busy = false, pending = new Set(), timer = 0, onDevice = null;
const memo = {};                     // lang -> {en: translated}

const worth = s => {
  const v = s.trim();
  if (v.length < 2 || v.length > 600) return false;
  if (!/[A-Za-z]{2}/.test(v)) return false;                              // numbers, ₹, dates, symbols
  if (/^[A-Z0-9]{2,}[-_][A-Z0-9-]+$/.test(v) || /^[\w.+-]+@[\w-]+\.[\w.]+$/.test(v) || /^https?:\/\//.test(v)) return false;   // codes, emails, links
  if (/^(XXXX|RIQ-|order_|evt_|pay_|sbx_)/.test(v)) return false;
  return true;
};
function skipEl(el) {
  for (let e = el; e && e !== document.body; e = e.parentElement) {
    if (SKIP_TAGS.has(e.tagName) || e.isContentEditable || e.getAttribute('translate') === 'no' || e.classList.contains('notranslate') || e.hasAttribute('data-i18n')) return true;
  }
  return false;
}
function collect(root) {
  const nodes = [], els = [];
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const src = orig.has(n) ? orig.get(n) : n.nodeValue;
    if (!worth(src) || !n.parentElement || skipEl(n.parentElement)) continue;
    if (!orig.has(n)) orig.set(n, n.nodeValue);
    nodes.push(n);
  }
  (root.querySelectorAll ? root.querySelectorAll('[placeholder],[title],[aria-label]') : []).forEach(e => {
    if (skipEl(e) && !(e.tagName === 'INPUT' || e.tagName === 'TEXTAREA')) return;
    const o = origAttr.get(e) || {};
    ATTRS.forEach(a => { if (e.hasAttribute(a) && !(a in o) && worth(e.getAttribute(a))) o[a] = e.getAttribute(a); });
    if (Object.keys(o).length) { origAttr.set(e, o); els.push(e); }
  });
  return { nodes, els };
}
const within = (p, ms) => Promise.race([p, new Promise(r => setTimeout(() => r(null), ms))]);
async function deviceTranslator(lang) {     // never let the on-device model block the page: a short time budget, else use the server
  try {
    if (!('Translator' in self)) return false;
    const a = await within(self.Translator.availability({ sourceLanguage: 'en', targetLanguage: lang }), 400);
    if (a !== 'available') return false;
    return (await within(self.Translator.create({ sourceLanguage: 'en', targetLanguage: lang }), 800)) || false;
  } catch (e) { return false; }
}
async function fetchMissing(lang, list) {
  const m = memo[lang] || (memo[lang] = loadCache(lang));
  const miss = [...new Set(list.map(s => s.trim()))].filter(s => !(s in m));
  if (!miss.length) return m;
  if (onDevice === null) onDevice = await deviceTranslator(lang);
  if (onDevice) { for (const s of miss) { try { const v = await within(onDevice.translate(s), 2000); if (v) m[s] = v; } catch (e) {} } }
  const left = miss.filter(s => !(s in m));
  for (let i = 0; i < left.length; i += 120) {
    const batch = left.slice(i, i + 120);
    try {
      const r = await fetch('/api/translate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang, texts: batch }) }).then(r => r.json());
      batch.forEach((s, k) => { if (r.translations && r.translations[k]) m[s] = r.translations[k]; });
      if (r.via === 'offline') badge('Some text stays in English — translation needs internet once (then it is cached).');
    } catch (e) { badge('Some text stays in English — translation service unreachable.'); break; }
  }
  saveCache(lang, m);
  return m;
}
const loadCache = lang => { try { return JSON.parse(localStorage.getItem('compostiq_tr_' + lang) || '{}'); } catch (e) { return {}; } };
const saveCache = (lang, m) => { try { localStorage.setItem('compostiq_tr_' + lang, JSON.stringify(m)); } catch (e) {} };
function badge(msg) {
  let b = document.getElementById('trBadge');
  if (!b) { b = document.createElement('div'); b.id = 'trBadge'; b.className = 'tr-badge'; document.body.appendChild(b); }
  b.textContent = msg; b.classList.add('on'); clearTimeout(b._t); b._t = setTimeout(() => b.classList.remove('on'), 5000);
}
const keepSpace = (srcFull, tr) => (srcFull.match(/^\s*/)[0]) + tr + (srcFull.match(/\s*$/)[0]);

async function run(root = document.body) {
  if (busy) { pending.add(root); return; }
  busy = true;
  try {
    const lang = cur, { nodes, els } = collect(root);
    if (lang === 'en') {
      nodes.forEach(n => { const o = orig.get(n); if (o != null && n.nodeValue !== o) n.nodeValue = o; });
      els.forEach(e => { const o = origAttr.get(e); for (const a in o) e.setAttribute(a, o[a]); });
    } else {
      const want = [...nodes.map(n => orig.get(n)), ...els.flatMap(e => Object.values(origAttr.get(e)))];
      const m = await fetchMissing(lang, want);
      if (lang !== cur) return;
      mo && mo.disconnect();
      nodes.forEach(n => { const o = orig.get(n), tr = m[o.trim()]; if (tr && n.nodeValue !== keepSpace(o, tr)) n.nodeValue = keepSpace(o, tr); });
      els.forEach(e => { const o = origAttr.get(e); for (const a in o) { const tr = m[o[a].trim()]; if (tr) e.setAttribute(a, tr); } });
      observe();
    }
  } finally {
    busy = false;
    if (pending.size) { const p = [...pending]; pending.clear(); p.forEach(r => r.isConnected && run(r)); }
  }
}
function observe() {
  if (!mo) mo = new MutationObserver(muts => {
    if (cur === 'en') return;
    for (const m of muts) {
      if (m.type === 'characterData') { const n = m.target; if (orig.has(n) && n.nodeValue !== orig.get(n) && !Object.values(memo[cur] || {}).includes(n.nodeValue.trim())) orig.set(n, n.nodeValue); pending.add(n.parentElement || document.body); }
      m.addedNodes.forEach(n => pending.add(n.nodeType === 1 ? n : n.parentElement || document.body));
    }
    clearTimeout(timer); timer = setTimeout(() => { const p = [...pending].filter(x => x && x.isConnected); pending.clear(); p.forEach(r => run(r)); }, 220);
  });
  mo.observe(document.body, { childList: true, subtree: true, characterData: true });
}
export function autoTranslate(lang) {
  if (lang !== cur) onDevice = null;
  cur = lang;
  document.body && run(document.body);
  if (lang !== 'en') observe(); else if (mo) mo.disconnect();
}
