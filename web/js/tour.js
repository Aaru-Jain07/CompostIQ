// HERO CAMERA TOUR - real Wikimedia photos hung in CSS-3D space (no WebGL, so they always render and stay fully visible).
// The camera glides photo -> photo (pull back to reveal depth, then push in and hold), while a neon "case trail" is drawn
// through every photo it has visited. First pass = the ~25 s intro film (kinetic words + beat-locked score, tap for sound);
// then it keeps touring slower behind the hero copy. Shots are DATA; one sampler drives every frame.
import { t, onLang, langSelect } from './i18n.js';
import { Sound, scheduleAdScore, BEAT } from './audio.js';
import { el, RM } from './core.js';
import { loadInto, creditFor, warmPhotos } from './photos.js';
import { geoStage } from './geotour.js';

const ease = u => u < .5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
const BPS = 8, ARRIVE = 3, STAT_BEATS = 3;   // 8 beats per shot: 3 to fly there, 5 to hold on the photo (~2.7 s on screen, readable)
const GLIDE = ARRIVE / BPS;

function plate(p, i) {   // drawn fallback so the hero is never blank if a photo cannot load
  const c = document.createElement('canvas'); c.width = 1280; c.height = 800; const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 0, 800); gr.addColorStop(0, '#04140a'); gr.addColorStop(1, '#0d2f19'); g.fillStyle = gr; g.fillRect(0, 0, 1280, 800);
  let s = 7 + i * 13; const r = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  for (let x = 0; x < 1280;) { const w = 30 + r() * 90, h = 140 + r() * 400; g.fillStyle = '#020803'; g.fillRect(x, 800 - h, w, h);
    for (let k = 0; k < h / 20; k++) if (r() > .6) { g.fillStyle = k % 4 ? 'rgba(124,255,107,.5)' : 'rgba(255,181,71,.55)'; g.fillRect(x + 6 + r() * (w - 14), 800 - h + 10 + k * 20, 5, 7); }
    x += w + 4; }
  return c.toDataURL('image/jpeg', .82);
}

// FLAT PHOTO FILM (default, zero-lag): every photo full-screen and sharp, one GPU transform per frame on at most two
// <img> layers (cross-dissolve + slow Ken Burns push), nothing else animating. A small India inset pins where each
// photo was taken. No WebGL, no 3D world, no canvas trail: smooth on any laptop or phone.
function flatStage(root, shots) {
  const box = el('div', { class: 'film' }); root.prepend(box);
  const items = shots.map((p, i) => {
    const img = el('img', { alt: p.caption, decoding: 'async', draggable: 'false', fetchpriority: i < 2 ? 'high' : 'low' });
    box.appendChild(img);
    return { p, img, i, on: false, dir: i % 2 ? 1 : -1, loading: null };
  });
  const load = k => { const it = items[k]; if (it && !it.loading) it.loading = loadInto(it.img, it.p, () => plate(it.p, it.i)); return it && it.loading; };
  load(0); load(1);
  // location inset: a real satellite mini-map (Esri World Imagery, 3x3 tiles) centred on where the photo was taken
  const SAT = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
  const loc = el('div', { class: 't-loc', translate: 'no' }), locTxt = el('span'), mini = el('div', { class: 'lp-map' }), tiles = el('div', { class: 'lp-tiles' });
  mini.append(tiles, el('i', { class: 'lp-pin' })); loc.append(mini, locTxt); root.appendChild(loc);
  const Z = 15, T = 256, BOX = 132;
  let locFor = -1;
  const setLoc = i => { if (i === locFor) return; locFor = i; const p = shots[i];
    if (p.lat == null || !p.place) { loc.classList.remove('on'); return; }
    const n = 2 ** Z, fx = (p.lon + 180) / 360 * n, r = p.lat * Math.PI / 180, fy = (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n;
    const tx = Math.floor(fx), ty = Math.floor(fy), imgs = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) imgs.push(el('img', { src: SAT(Z, tx + dx, ty + dy), alt: '', style: `left:${(dx + 1) * T}px;top:${(dy + 1) * T}px`, decoding: 'async' }));
    tiles.replaceChildren(...imgs);
    const B = mini.clientWidth || BOX; tiles.style.transform = `translate(${(B / 2 - (fx - tx + 1) * T).toFixed(1)}px,${(B / 2 - (fy - ty + 1) * T).toFixed(1)}px)`;
    locTxt.replaceChildren(el('b', { text: '📍 ' + p.place }), el('small', { text: `${p.lat.toFixed(4)}°N  ${p.lon.toFixed(4)}°E · satellite: Esri` }));
    loc.classList.remove('on'); void loc.offsetWidth; loc.classList.add('on'); };
  const preLoc = k => { const p = shots[k]; if (!p || p.lat == null) return; const n = 2 ** Z, fx = Math.floor((p.lon + 180) / 360 * n), r = p.lat * Math.PI / 180, fy = Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n); new Image().src = SAT(Z, fx, fy); };
  const show = (it, v) => { if (it.on !== v) { it.on = v; it.img.style.visibility = v ? 'visible' : 'hidden'; } };
  function sample(i, local, glide, loop) {
    load(i); load((i + 1) % items.length);
    const cur = items[i], prev = i ? items[i - 1] : loop ? items[items.length - 1] : null;
    const u = local < glide ? ease(local / glide) : 1, h = local < glide ? 0 : (local - glide) / (1 - glide);
    items.forEach(it => { if (it !== cur && it !== prev) show(it, false); });
    show(cur, true);
    // settle in (1.10 -> 1.0) during the dissolve, then a slow push + drift while the photo holds
    const sc = 1.10 - .10 * u + .05 * h, tx = cur.dir * (1.6 * h - 1.2 * (1 - u));
    cur.img.style.transform = `translate3d(${tx.toFixed(3)}%,0,0) scale(${sc.toFixed(4)})`; cur.img.style.opacity = u.toFixed(3); cur.img.style.zIndex = 2;
    if (prev) { if (u < 1) { show(prev, true); prev.img.style.zIndex = 1; prev.img.style.opacity = 1; prev.img.style.transform = `translate3d(${(prev.dir * 1.6).toFixed(3)}%,0,0) scale(${(1.05 + .06 * u).toFixed(4)})`; } else show(prev, false); }
    if (local >= glide * .6) setLoc(i);
    if (local > .5) preLoc(i + 1);
  }
  return { kind: 'flat', first: load(0), sample, layout() {}, overview: u => { sample(shots.length - 1, 1, .4); items[shots.length - 1].img.style.opacity = (1 - .55 * Math.min(1, u)).toFixed(3); loc.classList.remove('on'); locFor = -1; } };
}

function cssStage(root, shots) {
  const world = el('div', { class: 'world' });
  const trail = document.createElement('canvas'); trail.className = 'trail'; const tg = trail.getContext('2d');
  root.prepend(world, trail);
  // ----- photos placed along a 3D path -----
  let W = innerWidth, H = innerHeight;
  const items = shots.map((p, i) => {
    const img = el('img', { alt: p.caption, decoding: 'async', loading: i < 3 ? 'eager' : 'lazy', draggable: 'false' });
    img.onerror = () => { img.onerror = null; img.src = plate(p, i); };
    img.onload = () => { (img.decode ? img.decode() : Promise.resolve()).catch(() => {}).then(() => img.classList.add('ready')); };
    img.src = '/photos/' + p.slug + '.jpg';
    const fig = el('figure', { class: 'ph' }, img, el('figcaption', {}, el('b', { text: String(i + 1).padStart(2, '0') }), ' ' + p.caption));
    world.appendChild(fig);
    return { p, fig, img, op: .2 };
  });
  const PERSP = 1000;
  function layout() {
    W = root.clientWidth || innerWidth; H = root.clientHeight || innerHeight;
    items.forEach((it, i) => {
      it.x = Math.sin(i * 1.15) * W * .78; it.y = Math.cos(i * .85) * H * .2; it.z = -i * W * 1.2; it.ry = -Math.sin(i * 1.15) * 24;
      it.fig.style.width = W * 1.2 + 'px'; it.fig.style.height = H * 1.2 + 'px';
      it.fig.style.marginLeft = -W * .6 + 'px'; it.fig.style.marginTop = -H * .6 + 'px';
      it.fig.style.transform = `translate3d(${it.x}px,${it.y}px,${it.z}px) rotateY(${it.ry}deg)`;
    });
    const dpr = Math.min(1.5, devicePixelRatio || 1); trail.width = W * dpr; trail.height = H * dpr; tg.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  layout(); addEventListener('resize', layout);

  // ----- camera: pose(i, push) faces photo i; glide = pull back then push in -----
  const pose = (i, push = 0, drift = 0) => { const it = items[i]; return { x: it.x + drift * W * .012, y: it.y, z: it.z + W * (.025 + .06 * (1 - push)), ry: it.ry }; };
  const cam = { x: 0, y: 0, z: W * .9, ry: 0 };
  const apply = () => { world.style.transform = `rotateY(${-cam.ry}deg) translate3d(${-cam.x}px,${-cam.y}px,${-cam.z}px)`; };
  function sample(i, local, glide) {
    const from = i ? pose(i - 1, 1, 1) : { x: items[0].x - W * .3, y: items[0].y + H * .2, z: items[0].z + W * 1.4, ry: 8 };
    const arrive = pose(i, 0, -1), hold = pose(i, 1, 1);
    if (local < glide) {
      const u = ease(local / glide), pull = Math.sin(Math.PI * u) * W * .85;
      cam.x = from.x + (arrive.x - from.x) * u; cam.y = from.y + (arrive.y - from.y) * u - Math.sin(Math.PI * u) * H * .12;
      cam.z = from.z + (arrive.z - from.z) * u + pull; cam.ry = from.ry + (arrive.ry - from.ry) * u;
    } else {
      const u = ease((local - glide) / (1 - glide));
      cam.x = arrive.x + (hold.x - arrive.x) * u; cam.y = arrive.y; cam.z = arrive.z + (hold.z - arrive.z) * u; cam.ry = arrive.ry;
    }
    apply();
    // depth cues + hide photos already behind the camera
    items.forEach((it, k) => {
      const behind = it.z > cam.z - W * .012;
      const tgt = behind ? 0 : k === i ? 1 : Math.abs(k - i) === 1 ? .55 : .22;
      it.op += (tgt - it.op) * .16;
      const show = it.op >= .02;
      if (show !== it.shown) { it.shown = show; it.fig.style.display = show ? '' : 'none'; }   // off-screen photos leave the compositor entirely
      if (show) it.fig.style.opacity = it.op.toFixed(3);
      it.fig.classList.toggle('on', k === i && local >= glide * .7);
    });
    drawTrail(i, local < glide ? ease(local / glide) : 1);
  }
  function drawTrail(i, u) {        // screen-space neon trail through every visited photo (the case trail)
    // project with the same perspective maths CSS uses - no getBoundingClientRect, so no forced layout every frame
    const pts = [], th = -cam.ry * Math.PI / 180, c = Math.cos(th), sn = Math.sin(th);
    for (let k = Math.max(0, i - 3); k <= Math.min(items.length - 1, i + 1); k++) {
      const it = items[k]; if (!it.shown) continue;
      const qx = it.x - cam.x, qy = it.y + H * .384 - cam.y, qz = it.z - cam.z;
      const x1 = qx * c + qz * sn, z1 = -qx * sn + qz * c;
      if (z1 > PERSP * .92) continue;
      const f = PERSP / (PERSP - z1);
      pts.push({ k, x: W / 2 + x1 * f, y: H / 2 + qy * f });
    }
    const vis = pts.filter(p => p.k <= i); const next = pts.find(p => p.k === i + 1);
    tg.clearRect(0, 0, W, H);
    if (!vis.length) return;
    tg.beginPath(); tg.moveTo(vis[0].x, vis[0].y);
    for (let n = 1; n < vis.length; n++) { const a = vis[n - 1], b = vis[n]; tg.quadraticCurveTo((a.x + b.x) / 2, Math.min(a.y, b.y) - 60, b.x, b.y); }
    const last = vis[vis.length - 1];
    let hx = last.x, hy = last.y;
    if (next && u < 1) { hx = last.x + (next.x - last.x) * u; hy = last.y + (next.y - last.y) * u - Math.sin(Math.PI * u) * 60; tg.lineTo(hx, hy); }
    tg.lineCap = tg.lineJoin = 'round';
    tg.strokeStyle = 'rgba(124,255,107,.22)'; tg.lineWidth = 12; tg.stroke();
    tg.strokeStyle = '#7CFF6B'; tg.lineWidth = 3; tg.stroke();
    tg.fillStyle = 'rgba(124,255,107,.2)'; tg.beginPath(); tg.arc(hx, hy, 16, 0, 7); tg.fill();
    tg.fillStyle = '#D4FF5A'; tg.beginPath(); tg.arc(hx, hy, 6, 0, 7); tg.fill();
  }
  return { kind: 'css', sample, layout, overview: () => sample(shots.length - 1, 1, .5) };
}

export function createTour(root, photos, { film = true, facts = [], onFilmEnd } = {}) {
  const shots = photos.slice(0, 10);
  const word = el('div', { class: 't-word', 'aria-live': 'polite', translate: 'no' }), credit = el('div', { class: 't-credit', translate: 'no' });
  const stat = el('div', { class: 't-stat' }), endc = el('div', { class: 't-end', translate: 'no' });
  endc.innerHTML = `<svg viewBox="0 0 900 260" role="img" aria-label="CompostIQ"><defs><linearGradient id="eg" x1="0" x2="1"><stop offset="0" stop-color="#7CFF6B"/><stop offset="1" stop-color="#D4FF5A"/></linearGradient></defs>
    <g class="e-lock"><g transform="translate(70 120)"><circle r="58" class="e-ring"/><path class="e-tick" d="M0 34 V-6 M0 2 C-3 -20 -20 -32 -40 -30 C-38 -10 -22 2 0 2 Z M0 -8 C3 -26 18 -36 36 -34 C34 -16 20 -6 0 -8 Z"/></g>
    <text class="e-wm" x="150" y="150">Compost<tspan class="e-iq">IQ</tspan></text></g>
    <text class="e-tag" x="450" y="222" text-anchor="middle"></text></svg>`;
  const fitEnd = () => { try {   // centre the one-word lock-up "CompostIQ" (+ mark) and the tagline under it, whatever the font metrics
    const bb = endc.querySelector('.e-lock').getBBox(), svg = endc.querySelector('svg'), pad = 24;
    svg.setAttribute('viewBox', `${bb.x - pad} 0 ${bb.width + pad * 2} 260`); endc.querySelector('.e-tag').setAttribute('x', bb.x + bb.width / 2);
  } catch (e) {} };
  const ui = el('div', { class: 't-ui', translate: 'no' }, el('span', { class: 't-lang' }), el('button', { class: 't-skip', type: 'button' }));
  const chip = el('button', { class: 't-sound', type: 'button' });
  root.append(word, stat, endc, credit, ui, chip);
  ui.querySelector('.t-lang').appendChild(langSelect('lang'));
  // stage: the God's-Eye-View 3D map when WebGL + tiles are available (3.5 s budget), else the CSS-3D photo tour
  let stage = null, W = innerWidth;
  root.classList.add('staging');
  const ready = (async () => {
    await null;   // let the film state below initialise first
    // THE AD: a God's-eye camera tour over real Mumbai (satellite + real 3D buildings) diving onto each spot, where the real photo
    // stands up. AFTER the ad the map is destroyed and the hero gets a light full-screen photo loop, so the page never pays for it.
    warmPhotos(shots, 4);
    if (mode === 'film' && !RM) { try { stage = await geoStage(root, shots, 4500); } catch (e) { stage = null; } }
    if (!stage) stage = flatStage(root, shots);
    await Promise.race([stage.first, new Promise(r => setTimeout(r, 2500))]);   // start the film on a decoded photo, never on black
    root.classList.remove('staging'); root.classList.add('stage-' + stage.kind);
    t0 = performance.now();
    if (navigator.userActivation && navigator.userActivation.hasBeenActive && Sound.on) startSound();
  })();
  addEventListener('resize', () => { W = innerWidth; stage && stage.layout(); });
  // ----- film layer: kinetic words, facts slam, written end card, beat-locked score -----
  let mode = film && !RM ? 'film' : 'loop', t0 = performance.now(), stopScore = null, curWord = -1, statShown = -1, ended = false, raf = 0;
  const FILM_T = (shots.length * BPS + STAT_BEATS) * BEAT, END_T = FILM_T + 4.2;
  const relabel = () => { ui.querySelector('.t-skip').textContent = t('ad_skip') + ' →'; chip.textContent = '♪ ' + t('ad_sound'); endc.querySelector('.e-tag').textContent = `${t('hero_t1')} ${t('hero_t2')} ${t('hero_t3')}`; };
  relabel(); onLang(relabel);
  // ONE clock: once the score is playing, the picture reads the audio clock (minus the device's output latency),
  // so cuts, words and hits land together even if a frame is dropped or the tab stutters.
  let audioT0 = null;
  const filmTime = now => audioT0 != null ? Math.max(0, Sound.now() - audioT0 - Sound.latency()) : Math.max(0, (now - t0) / 1000);
  const startSound = () => {
    if (stopScore || mode !== 'film' || !Sound.on || !stage) return;   // the score starts with the picture, never before it
    const el_ = filmTime(performance.now());
    stopScore = scheduleAdScore({ shots: shots.length, beatsPerShot: BPS, arriveBeats: ARRIVE, statBeats: STAT_BEATS }, el_);
    if (stopScore && stopScore.t0 != null) audioT0 = stopScore.t0;
    chip.classList.add('off');
  };
  root.addEventListener('pointerdown', e => { if (e.target.closest('.t-skip,.t-lang')) return; if (mode === 'film') { if (!Sound.on) Sound.set(true); startSound(); } });
  ui.querySelector('.t-skip').addEventListener('click', () => endFilm(true));
  const onKey = e => { if (mode !== 'film') return; if (e.key === 'Escape') endFilm(true); else { if (!Sound.on) Sound.set(true); startSound(); } };
  addEventListener('keydown', onKey);
  addEventListener('scroll', () => { if (mode === 'film' && scrollY > 40) endFilm(true); }, { passive: true });
  function showWord(i) {
    if (i === curWord) return; curWord = i;
    const old = word.querySelector('span:not(.out)'); if (old) { old.classList.add('out'); setTimeout(() => old.remove(), 240); }
    const sp = el('span', { class: i === shots.length - 1 ? 'acc' : '' }, t(shots[i].word));
    setTimeout(() => { word.appendChild(sp); const max = W * .86; if (sp.scrollWidth > max) sp.style.fontSize = (parseFloat(getComputedStyle(sp).fontSize) * max / sp.scrollWidth) + 'px'; requestAnimationFrame(() => sp.classList.add('in')); }, old ? 200 : 0);
  }
  function endFilm(skipped) {
    if (mode !== 'film') return;
    mode = 'loop'; t0 = performance.now(); root.classList.add('looping'); root.classList.remove('filming');
    if (skipped && stopScore) stopScore();
    if (stage && stage.kind === 'geo') { const old = stage; stage = flatStage(root, shots); root.classList.remove('stage-geo'); root.classList.add('stage-flat');
      // keep the map on screen until the first hero photo has decoded, then fade it: no black frame in between
      Promise.race([stage.first, new Promise(r => setTimeout(r, 2500))]).then(() => { root.classList.add('swap'); setTimeout(() => { old.destroy(); root.classList.remove('swap'); }, 700); }); }
    word.classList.add('gone'); stat.classList.add('gone'); endc.classList.remove('on'); chip.classList.add('off'); ui.classList.add('off');
    removeEventListener('keydown', onKey);
    onFilmEnd && onFilmEnd();
  }
  if (mode === 'film') root.classList.add('filming'); else { root.classList.add('looping'); ui.classList.add('off'); chip.classList.add('off'); setTimeout(() => onFilmEnd && onFilmEnd(), 50); }

  let lastCredit = '';
  const setCredit = (c, slug) => { const cr = creditFor(slug), key = c + (cr ? cr.title : ''); if (key !== lastCredit) { lastCredit = key;
    credit.replaceChildren(el('b', { text: c }), el('small', {}, cr ? el('a', { href: cr.page, target: '_blank', rel: 'noopener', text: `Photo: ${cr.artist} · ${cr.license} · Wikimedia Commons` }) : 'Photo: Wikimedia Commons (free licence)', ' · satellite © Esri · streets © OpenStreetMap')); } };
  // only animate while the hero is on screen
  let visible = true;
  new IntersectionObserver(es => { visible = es[0].isIntersecting; }, { threshold: 0 }).observe(root);
  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (document.hidden || !stage || (!visible && mode !== 'film')) return;
    if (mode !== 'film') { if (now - (frame.last || 0) < (stage.kind === 'geo' ? 42 : 33)) return; }   // background loop behind the hero: 24-30 fps is plenty
    const dtf = now - (frame.last || now); frame.last = now; if (stage.watch && dtf > 0 && dtf < 200) stage.watch(mode === 'film' ? dtf : dtf - 25);
    try {
      const s = mode === 'film' ? filmTime(now) : Math.max(0, (now - t0) / 1000);
      if (mode === 'film') {
        const b = s / BEAT, i = Math.max(0, Math.min(shots.length - 1, Math.floor(b / BPS))), local = Math.min(1, Math.max(0, (b - i * BPS) / BPS));
        if (b < shots.length * BPS) {
          stage.sample(i, local, GLIDE);
          if (local >= GLIDE) showWord(i);
          if (local > .3) setCredit(shots[i].caption, shots[i].slug);
        } else {
          stage.overview(Math.min(1, (b - shots.length * BPS) / STAT_BEATS));
          const k = Math.floor(b - shots.length * BPS);
          if (k < STAT_BEATS && k > statShown && facts[k]) { statShown = k; word.classList.add('gone'); stat.classList.add('on');
            const row = el('div', { class: 'srow' }, el('b', { text: facts[k][0] }), el('span', { text: facts[k][1] })); stat.appendChild(row); requestAnimationFrame(() => row.classList.add('in')); }
          if (s >= FILM_T && !ended) { ended = true; stat.classList.add('gone'); fitEnd(); endc.classList.add('on'); setTimeout(() => endc.classList.add('write'), 250); setTimeout(() => endc.classList.add('fill'), 1500); }
          if (s >= END_T) endFilm(false);
        }
      } else if (!RM) {
        const per = stage.kind === 'geo' ? 9 : 6.5, n = shots.length, cyc = s / per, i = Math.floor(cyc) % n, local = cyc - Math.floor(cyc);
        stage.sample(i, local, stage.kind === 'geo' ? .3 : .2, true);
        setCredit(shots[i].caption, shots[i].slug);
      } else { stage.sample(0, 1, .45); setCredit(shots[0].caption, shots[0].slug); }
    } catch (e) { console.warn('[tour]', e); }
  }
  raf = requestAnimationFrame(frame);
  return { endFilm: () => endFilm(true), get mode() { return mode; } };
}
