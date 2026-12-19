// SCROLL JOURNEY - one batch, peel to soil. A pinned 3D drum (the same CompostIQ Core, camera driven by scroll) while six
// chapters scrub its physics: intake fills it, microbes heat it, a measured spray fixes a dry pile, the auger turns, it cures,
// it's harvested. Every chapter is an ABSOLUTE state, so scrolling backwards or jumping lands on the exact same frame.
import { el, $, RM } from './core.js';
import { createCore, tempColor } from './core3d.js';
import { Sound } from './audio.js';

const CH = [
  { k: 'DAY 0 · INTAKE', h: 'Peels go in, every gram weighed', p: 'Wing bins feed the drum. The load cell logs each deposit to a wing and to batch MT-0006; plastic was already kept out at the bin.',
    a: { day: 0, temp: 29, moist: 63, weight: 6, fill: .12 }, b: { day: 1, temp: 31, moist: 60, weight: 38, fill: .92 }, v0: { yaw: -1.0, pitch: .42, dist: 8.2 }, v1: { yaw: -.7, pitch: .3, dist: 7.2 }, fx: 'peel' },
  { k: 'DAY 2 · THERMOPHILIC', h: 'Microbes light it up', p: 'The DS18B20 watches the core climb past 55 °C, hot enough to kill pathogens and weed seeds. Steam rises; the engine logs hours above 45 and 55 °C.',
    a: { day: 1, temp: 32, moist: 58, weight: 38, fill: .92 }, b: { day: 3, temp: 63, moist: 47, weight: 37, fill: .92 }, v0: { yaw: -.55, pitch: .18, dist: 6.6 }, v1: { yaw: -.2, pitch: .08, dist: 5.4 } },
  { k: 'DAY 4 · TOO DRY', h: 'Measured water, never a flood', p: 'Moisture fell to 41 %. Mass balance says 1.9 L to reach 52 %, capped at 400 ml a spray. Each spray needs a fresh reading and is refused at 55 % and above.',
    a: { day: 4, temp: 61, moist: 41, weight: 37, fill: .92 }, b: { day: 4.2, temp: 60, moist: 52, weight: 38.9, fill: .92 }, v0: { yaw: .1, pitch: .34, dist: 5.6 }, v1: { yaw: .4, pitch: .26, dist: 5.0 }, fx: 'spray' },
  { k: 'DAY 6 · TURN', h: 'Stirred only when it is safe', p: 'Lid closed, motor current normal, 20 minutes since the last turn, under 8 turns today. The device repeats every check before the relay closes.',
    a: { day: 6, temp: 62, moist: 51, weight: 36, fill: .9 }, b: { day: 6.1, temp: 55, moist: 50, weight: 36, fill: .9 }, v0: { yaw: .9, pitch: .1, dist: 6.4 }, v1: { yaw: 1.25, pitch: .02, dist: 5.8 }, fx: 'stir' },
  { k: 'DAY 7 → 30 · CURING', h: 'Cooling, settling, ripening', p: 'Temperature falls toward ambient and stays there after turning. Mass drops as water and CO₂ leave. Maturity is shown as an estimate with six reasons, never as a fact.',
    a: { day: 7, temp: 55, moist: 50, weight: 36, fill: .9 }, b: { day: 30, temp: 33, moist: 45, weight: 21, fill: .58 }, v0: { yaw: .2, pitch: .5, dist: 6.8 }, v1: { yaw: -.6, pitch: .44, dist: 7.0 } },
  { k: 'DAY 35 · HARVEST', h: 'Inspected, approved, sold', p: 'An inspection, then a second person approves with a one-time code. 17.4 kg is weighed out, packed into lots with a QR passport, and paid for only when the gateway confirms.',
    a: { day: 35, temp: 31, moist: 42, weight: 21, fill: .58 }, b: { day: 36, temp: 30, moist: 40, weight: 17.4, fill: .46 }, v0: { yaw: -.9, pitch: .28, dist: 7.4 }, v1: { yaw: -1.5, pitch: .22, dist: 8.6 } },
];
const ease = u => u < .5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
const mix = (a, b, u) => Object.fromEntries(Object.keys(a).map(k => [k, a[k] + (b[k] - a[k]) * u]));

export function initJourney() {
  const root = $('#journey'); if (!root) return;
  const text = $('#jText'), rail = $('#jRail');
  const chaps = CH.map((c, i) => { const n = el('div', { class: 'chap' + (i ? '' : ' on') }, el('div', { class: 'k', text: `${String(i + 1).padStart(2, '0')} / 06 · ${c.k}` }), el('h3', { text: c.h }), el('p', { text: c.p })); text.appendChild(n); return n; });
  const dots = CH.map(() => rail.appendChild(el('i')));
  const core = createCore($('#jCv'), { controlled: true, labels: { temp: $('#jT'), moist: $('#jM'), weight: $('#jW') } });
  const hud = { day: $('#jhDay'), t: $('#jhT'), m: $('#jhM'), w: $('#jhW') };
  let cur = -1, lastFx = 0, tick = 0;
  function frame() {
    const r = root.getBoundingClientRect(), span = root.offsetHeight - innerHeight;
    const p = Math.max(0, Math.min(.9999, -r.top / Math.max(1, span)));
    const f = p * CH.length, i = Math.floor(f), u = f - i, c = CH[i], e = ease(Math.min(1, u * 1.25));
    const st = mix(c.a, c.b, e), v = mix(c.v0, c.v1, ease(u));
    core.set({ temp: st.temp, moist: st.moist, weight: st.weight }); core.view({ ...v, fill: st.fill, speed: c.fx === 'stir' ? 1 : 0 });
    hud.day.textContent = 'Day ' + Math.round(st.day); hud.t.textContent = st.temp.toFixed(1) + ' °C'; hud.m.textContent = st.moist.toFixed(0) + ' %'; hud.w.textContent = st.weight.toFixed(1) + ' kg';
    $('#jT b').textContent = st.temp.toFixed(1) + ' °C'; $('#jM b').textContent = st.moist.toFixed(0) + ' %'; $('#jW b').textContent = st.weight.toFixed(1) + ' kg';
    const tc = tempColor(st.temp).map(x => Math.round(x * 255)).join(',');
    $('#jT').style.setProperty('--c', `rgb(${tc})`); root.style.setProperty('--jglow', `rgba(${tc},.2)`);
    $('#jBar').style.width = (p * 100).toFixed(2) + '%';
    if (i !== cur) { chaps.forEach((n, k) => { n.classList.toggle('on', k === i); n.classList.toggle('past', k < i); }); dots.forEach((d, k) => d.classList.toggle('on', k === i)); if (cur >= 0) Sound.sfx('tick'); cur = i; }
    const now = performance.now(), inView = r.top < innerHeight && r.bottom > 0;
    if (inView && !RM && now - lastFx > 650) { lastFx = now;
      if (c.fx === 'peel' && u < .85) core.peel(4);
      if (c.fx === 'spray' && u > .1 && u < .9) core.spray(700);
      if (c.fx === 'stir') core.stir(700);
    }
  }
  let on = false, raf = 0;
  const loop = () => { frame(); raf = on ? requestAnimationFrame(loop) : 0; };
  new IntersectionObserver(es => { on = es[0].isIntersecting; if (on && !raf) raf = requestAnimationFrame(loop); }, { rootMargin: '200px 0px' }).observe(root);
  frame();
}
