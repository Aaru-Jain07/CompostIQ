// CompostIQ procedural sound: WebAudio only, no files, no licences.
// Landing/ad family = cinematic (sub drone, kicks, trail whooshes, ledger-stamp thumps, coin rings, UPI-success chime, impact, bell chord).
// Console family = soft marimba tones (distinct from the landing). Starts muted until a gesture; mute persists; suspends when hidden.
let ctx = null, bus = null, verb = null, noiseBuf = null, comp = null;
let enabled = (() => { try { return localStorage.getItem('compostiq_sound') !== '0'; } catch (e) { return true; } })();
const listeners = new Set();

function build() {
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -16; comp.ratio.value = 4;
  bus = ctx.createGain(); bus.gain.value = enabled ? 0.9 : 0;
  verb = ctx.createConvolver();
  const len = ctx.sampleRate * 2.6, ir = ctx.createBuffer(2, len, ctx.sampleRate);
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = rnd() * Math.pow(1 - i / len, 3.2); }
  verb.buffer = ir;
  const vg = ctx.createGain(); vg.gain.value = 0.32;
  verb.connect(vg); vg.connect(bus);
  bus.connect(comp); comp.connect(ctx.destination);
  noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const nd = noiseBuf.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = rnd();
  document.addEventListener('visibilitychange', () => { if (!ctx) return; document.hidden ? ctx.suspend() : (enabled && ctx.resume()); });
  return ctx;
}

export const Sound = {
  get on() { return enabled; },
  get ctx() { return ctx; },
  unlock() { build(); if (ctx && ctx.state === 'suspended' && enabled) ctx.resume(); return ctx; },
  set(v) {
    if (!v && activeScore) activeScore();          // muting during the ad silences the score immediately
    enabled = v; try { localStorage.setItem('compostiq_sound', v ? '1' : '0'); } catch (e) {}
    if (v) this.unlock();
    if (bus) bus.gain.setTargetAtTime(v ? 0.9 : 0, ctx.currentTime, 0.08);
    listeners.forEach(f => f(v));
  },
  toggle() { this.set(!enabled); return enabled; },
  onChange(f) { listeners.add(f); },
  bindButton(btn) {
    const sync = () => { btn.setAttribute('aria-pressed', String(enabled)); btn.dataset.on = enabled ? '1' : '0'; };
    btn.addEventListener('click', () => { this.toggle(); this.sfx('click'); }); this.onChange(sync); sync();
  },
  sfx(name, when = 0) { if (!enabled || !this.unlock()) return; const t = ctx.currentTime + when; (LAND[name] || LAND.click)(t); },
  csfx(name, when = 0) { if (!enabled || !this.unlock()) return; const t = ctx.currentTime + when; (CONS[name] || CONS.tap)(t); },
  now() { return ctx ? ctx.currentTime : 0; },
  latency() { return ctx ? (ctx.outputLatency || 0) + (ctx.baseLatency || 0) : 0; },
};

// ---------- primitives ----------
// while the ad score is being scheduled, every voice goes through the score's own bus, so a skip can silence all of it at once
let route = null, activeScore = null;
function out(node, dry = 1, wet = 0) {
  const g = ctx.createGain(); g.gain.value = dry; node.connect(g); g.connect(route ? route.dry : bus);
  if (wet) { const w = ctx.createGain(); w.gain.value = wet; node.connect(w); w.connect(route ? route.wet : verb); }
}
function voice(t, { type = 'sine', f0 = 440, f1, dur = .2, a = .005, gain = .3, r = .15, filter, q = 1, wet = 0, pan = 0, dest }) {
  const o = ctx.createOscillator(), g = ctx.createGain(); o.type = type;
  o.frequency.setValueAtTime(f0, t); if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + a);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur + r);
  let n = o; o.connect(g); n = g;
  if (filter) { const b = ctx.createBiquadFilter(); b.type = filter.type; b.frequency.value = filter.f; b.Q.value = q; n.connect(b); n = b; }
  if (pan && ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = pan; n.connect(p); n = p; }
  dest ? n.connect(dest) : out(n, 1, wet);
  o.start(t); o.stop(t + dur + r + .05);
}
function noise(t, { dur = .2, gain = .3, type = 'bandpass', f = 1000, f1, q = 1, a = .005, wet = 0, pan0 = 0, pan1 }) {
  const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
  const b = ctx.createBiquadFilter(); b.type = type; b.frequency.setValueAtTime(f, t); b.Q.value = q;
  if (f1) b.frequency.exponentialRampToValueAtTime(f1, t + dur);
  const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + a);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(b); b.connect(g); let n = g;
  if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.setValueAtTime(pan0, t); if (pan1 !== undefined) p.pan.linearRampToValueAtTime(pan1, t + dur); n.connect(p); n = p; }
  out(n, 1, wet); s.start(t, Math.random()); s.stop(t + dur + .05);
}
// physical-ish models
function coin(t, base = 1850, gain = .16) {           // struck metal disc: inharmonic partials, fast click + ringing decay
  [1, 2.76, 5.40, 8.93, 13.34].filter(r => base * r < 16000).forEach((r, i) => voice(t, { f0: base * r * (1 + (Math.random() - .5) * .004), dur: .05, r: 1.1 - i * .17, gain: gain / (i + 1.3), wet: .25, pan: .15 }));
  noise(t, { dur: .02, gain: .12, type: 'highpass', f: 5000 });
}
function stamp(t, gain = .5) {                          // rubber ledger stamp on paper: low thud + paper slap
  voice(t, { f0: 130, f1: 46, dur: .14, gain: gain, r: .1 });
  noise(t, { dur: .05, gain: gain * .55, type: 'bandpass', f: 1400, q: .8 });
  noise(t + .004, { dur: .12, gain: gain * .25, type: 'lowpass', f: 420 });
}
function whoosh(t, dur = 1, gain = .22, dir = 1) {
  noise(t, { dur, gain, type: 'bandpass', f: 280, f1: 3200, q: 1.4, a: dur * .55, pan0: -.7 * dir, pan1: .7 * dir, wet: .2 });
}
function kick(t, g = .8) { voice(t, { f0: 150, f1: 42, dur: .13, gain: g, r: .08 }); }
function hat(t, g = .08) { noise(t, { dur: .035, gain: g, type: 'highpass', f: 7500 }); }
function bell(t, f, g = .14, d = 2.2) {                  // FM bell
  const c = ctx.createOscillator(), m = ctx.createOscillator(), mg = ctx.createGain(), g2 = ctx.createGain();
  c.frequency.value = f; m.frequency.value = f * 3.5; mg.gain.setValueAtTime(f * 2.2, t); mg.gain.exponentialRampToValueAtTime(1, t + d);
  m.connect(mg); mg.connect(c.frequency); c.connect(g2);
  g2.gain.setValueAtTime(0.0001, t); g2.gain.exponentialRampToValueAtTime(g, t + .01); g2.gain.exponentialRampToValueAtTime(0.0001, t + d);
  out(g2, 1, .45); c.start(t); m.start(t); c.stop(t + d + .1); m.stop(t + d + .1);
}
function upiChime(t, g = .22) { voice(t, { type: 'triangle', f0: 1318.5, dur: .08, r: .9, gain: g, wet: .3 }); voice(t + .13, { type: 'triangle', f0: 1975.5, dur: .1, r: 1.3, gain: g, wet: .35 }); bell(t + .13, 987.8, .06, 1.6); }
function impact(t) {
  voice(t, { f0: 70, f1: 28, dur: 1.4, gain: .9, r: .6 });
  noise(t, { dur: .7, gain: .35, type: 'lowpass', f: 900, f1: 120, wet: .6 });
  noise(t, { dur: .05, gain: .3, type: 'highpass', f: 3000 });
}

const LAND = {
  click: t => voice(t, { type: 'square', f0: 1200, f1: 600, dur: .03, gain: .06, filter: { type: 'lowpass', f: 3000 } }),
  hover: t => voice(t, { type: 'sine', f0: 1800, dur: .02, gain: .03 }),
  tick: t => voice(t, { type: 'square', f0: 2400, dur: .012, gain: .03, filter: { type: 'highpass', f: 1500 } }),
  ok: t => { voice(t, { type: 'sine', f0: 640, f1: 170, dur: .1, gain: .16 }); marimba(t + .05, 1046.5, .06); },
  bad: t => { voice(t, { type: 'sawtooth', f0: 180, f1: 120, dur: .18, gain: .14, filter: { type: 'lowpass', f: 900 } }); stamp(t + .05, .35); },
  stamp: t => stamp(t), coin: t => coin(t), whoosh: t => whoosh(t, .8), upi: t => upiChime(t), impact: t => impact(t),
  route: t => { whoosh(t, .5, .14); coin(t + .45, 1600, .1); },
  key: t => voice(t, { type: 'sine', f0: 900 + Math.random() * 500, dur: .015, gain: .035 }),
};
// console family: soft marimba
function marimba(t, f, g = .12) { voice(t, { f0: f, dur: .02, r: .45, gain: g }); voice(t, { f0: f * 4, dur: .01, r: .08, gain: g * .25 }); }
const CONS = {
  tap: t => marimba(t, 784, .06), nav: t => marimba(t, 659, .07),
  ok: t => { marimba(t, 784); marimba(t + .09, 1175); },
  alert: t => { marimba(t, 220, .16); marimba(t + .16, 165, .16); },
  pay: t => { marimba(t, 880); marimba(t + .08, 1109); marimba(t + .16, 1319, .14); },
  msg: t => marimba(t, 1047, .07),
  boot: t => { [523, 659, 784, 1047].forEach((f, i) => marimba(t + i * .07, f, .07)); },
};

// ---------- the ad score (112 BPM, beat-locked to the picture) ----------
export const BPM = 112, BEAT = 60 / BPM;
/** plan = {shots:N, beatsPerShot:4, statBeats, endBeats}. elapsed = seconds into the ad when sound starts (join in sync). */
export function scheduleAdScore(plan, elapsed = 0) {
  if (!enabled || !Sound.unlock()) return null;
  const t0 = ctx.currentTime + 0.05 - elapsed;
  const at = b => t0 + b * BEAT;
  const totalShotBeats = plan.shots * plan.beatsPerShot;
  const endB = totalShotBeats + plan.statBeats;
  const live = t => t >= ctx.currentTime - 0.01;
  const nodes = [];
  const sDry = ctx.createGain(), sWet = ctx.createGain(); sDry.connect(bus); sWet.connect(verb);
  route = { dry: sDry, wet: sWet };
  try {
  // sub drone with side-chain pump
  const dr = ctx.createGain(); dr.gain.value = 0.0001; const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 240;
  dr.connect(lp); out(lp, 1, .1);
  [55, 82.4, 55.3].forEach((f, i) => { const o = ctx.createOscillator(); o.type = i === 1 ? 'triangle' : 'sawtooth'; o.frequency.value = f; o.connect(dr); o.start(Math.max(ctx.currentTime, t0)); o.stop(at(endB) + .2); nodes.push(o); });
  dr.gain.setValueAtTime(0.0001, Math.max(ctx.currentTime, t0));
  dr.gain.exponentialRampToValueAtTime(0.16, Math.max(ctx.currentTime + .3, at(2)));
  for (let b = 0; b < endB; b++) {
    const t = at(b);
    if (!live(t)) continue;
    kick(t, b < totalShotBeats && (b % plan.beatsPerShot) === (plan.arriveBeats ?? plan.beatsPerShot / 2) ? .9 : .6);   // accent on the beat each photo lands
    dr.gain.setValueAtTime(0.05, t); dr.gain.linearRampToValueAtTime(0.16, t + BEAT * .8);
    hat(t + BEAT / 2);
    if (b % 2) hat(t + BEAT * .75, .04);
  }
  for (let s = 0; s < plan.shots; s++) {                   // per cut: trail whoosh during the glide, stamp + coin when the word lands
    const b = s * plan.beatsPerShot;
    const arr = plan.arriveBeats ?? plan.beatsPerShot / 2;   // the beat the photo lands (and its word slams)
    if (live(at(b))) whoosh(at(b), BEAT * (arr - .1), .2, s % 2 ? -1 : 1);
    if (live(at(b + arr))) { stamp(at(b + arr), .42); marimba(at(b + arr) + .02, [392, 440, 523.3, 587.3, 659.3][s % 5], .16); if (s >= 4) marimba(at(b + arr) + .14, [784, 880, 1046.5][s % 3], .07); }
  }
  // riser into the stat slam + end card
  const rs = Math.max(at(totalShotBeats - 8), ctx.currentTime);
  if (rs < at(endB)) {
    noise(rs, { dur: at(endB) - rs, gain: .16, type: 'bandpass', f: 300, f1: 6000, q: 2, a: at(endB) - rs - .05, wet: .3 });
    voice(rs, { type: 'sawtooth', f0: 110, f1: 880, dur: at(endB) - rs, a: at(endB) - rs - .05, gain: .05, filter: { type: 'lowpass', f: 2400 } });
  }
  for (let k = 0; k < plan.statBeats; k++) if (live(at(totalShotBeats + k))) { marimba(at(totalShotBeats + k), 523.3 * (1 + k * .25), .14); }
  // the drop: half a beat of silence, impact, UPI-success chime while the name writes, bright bell chord
  const tEnd = at(endB) + BEAT * .5;
  if (live(tEnd)) {
    dr.gain.setValueAtTime(0.0001, at(endB));
    impact(tEnd); upiChime(tEnd + BEAT * 1.5, .2);
    [440, 554.4, 659.3, 987.8].forEach((f, i) => bell(tEnd + BEAT * 2.5 + i * .04, f, .09, 3.2));
  }
  } finally { route = null; }
  // skip = a 120 ms fade on the score's bus (no click), then every queued note is cut loose
  let stopped = false;
  const stop = () => { if (stopped) return; stopped = true; const n = ctx.currentTime;
    for (const g of [sDry, sWet]) { try { g.gain.cancelScheduledValues(n); g.gain.setValueAtTime(g.gain.value, n); g.gain.linearRampToValueAtTime(0, n + .12); } catch (e) {} }
    nodes.forEach(o => { try { o.stop(n + .15); } catch (e) {} });
    setTimeout(() => { try { sDry.disconnect(); sWet.disconnect(); } catch (e) {} }, 300); };
  stop.t0 = t0;
  activeScore = () => { stop(); activeScore = null; };
  return stop;
}
