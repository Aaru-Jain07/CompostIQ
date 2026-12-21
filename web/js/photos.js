// Real photos for the ad + hero, resolved IN THE BROWSER from Wikimedia Commons (its API allows cross-site reads with origin=*),
// so they load on any host (Vercel, Render, laptop) straight from Wikimedia's CDN. Same rules as the server picker:
// landscape, >= 1000 px wide, free licence (CC / public domain / GFDL), credited. Picks are cached for 7 days.
// Order: cached pick -> Commons search -> the server's /photos copy -> the caller's drawn fallback.
const API = 'https://commons.wikimedia.org/w/api.php';
const KEY = 'compostiq_photos_v3', TTL = 7 * 864e5;
let cache = {};
try { cache = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { cache = {}; }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch (e) {} };
const used = new Set(Object.values(cache).map(c => c && c.title));
const strip = s => String(s || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

async function commons(params, ms = 6000) {
  const q = new URLSearchParams({ action: 'query', format: 'json', origin: '*', prop: 'imageinfo|coordinates', colimit: 'max', iiprop: 'url|size|extmetadata', iiurlwidth: String(Math.min(2400, Math.max(1280, Math.round(innerWidth * Math.min(devicePixelRatio || 1, 1.5))))), ...params });
  const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(API + '?' + q, { signal: ctl.signal }); return (await r.json()).query?.pages || {}; } finally { clearTimeout(to); }
}
// Mumbai only: a photo counts as "taken here" only if Commons stores its camera position inside the city
const inMumbai = c => c && c.lat > 18.87 && c.lat < 19.32 && c.lon > 72.76 && c.lon < 73.05;
function pick(pages, needGeo) {
  for (const pg of Object.values(pages).sort((a, b) => (a.index ?? 99) - (b.index ?? 99))) {
    const ii = (pg.imageinfo || [])[0] || {}, m = ii.extmetadata || {}, lic = m.LicenseShortName?.value || '';
    if (used.has(pg.title) || !ii.thumburl || ii.width < 1000 || ii.height < 600 || ii.width / ii.height < 1.15) continue;
    if (!/CC|Public domain|PD|GFDL/i.test(lic) || !/\.jpe?g$/i.test(pg.title)) continue;
    const co = (pg.coordinates || [])[0], geo = co && inMumbai(co) ? { lat: +co.lat.toFixed(5), lon: +co.lon.toFixed(5) } : null;
    if (needGeo && !geo) continue;
    return { title: pg.title, ...(geo || {}), geo: !!geo, src: ii.thumburl, page: ii.descriptionurl, license: lic, artist: strip(m.Artist?.value).slice(0, 70) || 'Wikimedia Commons contributor' };
  }
  return null;
}
const inflight = {};
export function resolvePhoto(p) {
  if (inflight[p.slug]) return inflight[p.slug];
  return inflight[p.slug] = (async () => {
    const c = cache[p.slug];
    if (c && Date.now() - c.at < TTL) return c;
    try {
      let got = null;
      if (p.file) got = pick(await commons({ titles: 'File:' + p.file, redirects: '1' }));
      // 1) a photo GEOTAGGED in Mumbai that matches the shot (CirrusSearch nearcoord: = files whose camera position is near the spot)
      if (!got && p.near) for (const q of p.geoq || []) {
        got = pick(await commons({ generator: 'search', gsrnamespace: '6', gsrlimit: '20', gsrsearch: `${q} nearcoord:${p.near[2]}km,${p.near[0]},${p.near[1]}` }), true); if (got) break; }
      // 2) any geotagged photo taken within 700 m of the spot itself
      if (!got && p.lat != null) got = pick(await commons({ generator: 'geosearch', ggsnamespace: '6', ggslimit: '25', ggsradius: '700', ggscoord: `${p.lat}|${p.lon}` }), true);
      // 3) last resort: a matching photo from anywhere (then the card shows the place, not "taken here")
      for (const q of got ? [] : (p.search || [])) { got = pick(await commons({ generator: 'search', gsrnamespace: '6', gsrlimit: '12', gsrsearch: q + ' filetype:bitmap' })); if (got) break; }
      if (got) { used.add(got.title); cache[p.slug] = { ...got, at: Date.now() }; save(); return cache[p.slug]; }
    } catch (e) { /* offline or blocked: fall through */ }
    return { src: '/photos/' + p.slug + '.jpg', artist: '', license: '', local: true };
  })();
}
// load a resolved photo into an <img>; on failure try the server copy, then the drawn plate
export function loadInto(img, p, fallback) {
  return resolvePhoto(p).then(r => new Promise(done => {
    let stage = r.local ? 1 : 0;
    img.onerror = () => { if (stage === 0) { stage = 1; img.src = '/photos/' + p.slug + '.jpg'; } else { img.onerror = null; if (fallback) img.src = fallback(); done(null); } };
    img.onload = () => { (img.decode ? img.decode() : Promise.resolve()).catch(() => {}).then(() => { img.classList.add('ready'); done(r); }); };
    img.referrerPolicy = 'no-referrer'; img.src = r.src;
  }));
}
export const creditFor = slug => cache[slug] || null;
export function warmPhotos(list, n = 3) { list.slice(0, n).forEach(resolvePhoto); }
