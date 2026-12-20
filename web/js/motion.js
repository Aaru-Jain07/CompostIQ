// Scroll-linked motion for the landing: word-mask heading reveals, staggered card entrances (0.05 s, power3-out),
// count-up numbers, cursor tilt + spotlight on cards, gentle parallax and a scroll-driven marquee. transform/opacity only.
import { $$, RM } from './core.js';

export function initMotion() {
  // 1. headings: split into masked words (before any scramble effect runs on them)
  $$('h2.hx').forEach(h => { h.removeAttribute('data-scramble'); const words = h.textContent.trim().split(/\s+/);
    h.textContent = ''; words.forEach((w, i) => { const o = document.createElement('span'); o.className = 'w'; const s = document.createElement('span'); s.textContent = w; s.style.setProperty('--i', i); o.appendChild(s); h.append(o, ' '); }); });
  // 2. staggered reveals
  const groups = new Map();
  $$('main .sec .card, main .sec .fact, main .sec .lead, main .sec .tag, .feat, .pstep2, .rstep, #faqList details, main .sec table').forEach(n => {
    if (n.closest('.journey')) return; const par = n.parentElement; const k = (groups.get(par) || 0); groups.set(par, k + 1);
    n.classList.add('rv'); n.style.setProperty('--i', Math.min(k, 10)); });
  const io = new IntersectionObserver(es => es.forEach(e => { if (!e.isIntersecting) return; e.target.classList.add('in'); io.unobserve(e.target); if (e.target.matches('.fact,.card')) countUp(e.target); }), { threshold: .15, rootMargin: '0px 0px -8% 0px' });
  $$('.rv, h2.hx').forEach(n => io.observe(n));
  // 3. count-up: every number inside .num in a revealed card climbs from 0 to its value, keeping its format
  function countUp(card) {
    if (RM) return;
    card.querySelectorAll('b.num, .num.disp').forEach(n => { if (n.dataset.counted || n.id) return; n.dataset.counted = 1;
      const src = n.textContent, toks = src.split(/(\d[\d,]*\.?\d*)/); if (toks.length < 2) return;
      const t0 = performance.now(), D = 1100;
      const step = now => { const u = Math.min(1, (now - t0) / D), e = 1 - Math.pow(1 - u, 3);
        n.textContent = toks.map((tk, i) => { if (i % 2 === 0) return tk; const v = parseFloat(tk.replace(/,/g, '')), dec = (tk.split('.')[1] || '').length;
          return (v * e).toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec }); }).join('');
        if (u < 1) requestAnimationFrame(step); else n.textContent = src; };
      requestAnimationFrame(step); });
  }
  if (RM) return;
  // 4. tilt + spotlight
  $$('.feat, .fact, main .sec .card').forEach(c => { c.classList.add('spot');
    c.addEventListener('pointermove', e => { const r = c.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      c.style.setProperty('--mx', x * 100 + '%'); c.style.setProperty('--my', y * 100 + '%');
      if (r.width < 520) c.style.transform = `perspective(800px) rotateX(${((.5 - y) * 6).toFixed(2)}deg) rotateY(${((x - .5) * 7).toFixed(2)}deg) translateZ(0)`; });
    c.addEventListener('pointerleave', () => { c.style.transform = ''; }); });
  // 5. parallax + marquee, one rAF on scroll
  const par = $$('main .sec .tag'), band = document.getElementById('band');
  let ticking = false;
  const upd = () => { ticking = false; const vh = innerHeight;
    par.forEach(n => { const r = n.parentElement.getBoundingClientRect(); if (r.bottom < 0 || r.top > vh) return; n.style.transform = `translate3d(${((r.top - vh / 2) * -.04).toFixed(1)}px,0,0)`; });
  };
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(upd); } }, { passive: true }); upd();
  // conveyor belt: runs on its own; scrolling (either way) speeds it up, then it eases back to its idle pace
  if (band) {
    const strip = band.parentElement, rl = document.getElementById('rollL'), rr = document.getElementById('rollR');
    let off = 0, v = 70, boost = 0, lastY = scrollY, last = performance.now(), on = false, half = 0;
    const measure = () => { half = band.scrollWidth / 2; }; measure(); addEventListener('resize', measure);
    const crates = [...band.children];
    const step = now => { const dt = Math.min(.05, (now - last) / 1000); last = now;
      const dy = scrollY - lastY; lastY = scrollY; boost += (Math.min(900, Math.abs(dy) / Math.max(dt, .001) * .5) - boost) * .08;
      off = (off + (v + boost) * dt) % (half || 1);
      band.style.transform = `translate3d(${(-off).toFixed(1)}px,0,0)`; strip.style.setProperty('--bp', (-off).toFixed(1) + 'px');
      const rot = (off / 28 * 57.3) % 360 + 'deg'; rl.style.setProperty('--rot', rot); rr.style.setProperty('--rot', rot);
      const wob = Math.min(6, boost / 90); crates.forEach((c, i) => { c.style.transform = wob > .3 ? `rotate(${(Math.sin(now / 120 + i) * wob * .5).toFixed(2)}deg)` : ''; });
      if (on) requestAnimationFrame(step); };
    new IntersectionObserver(es => { const was = on; on = es[0].isIntersecting; if (on && !was) { last = performance.now(); requestAnimationFrame(step); } }).observe(strip);
  }
}
