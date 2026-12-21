// God's-Eye-View style 3D map, keyless: dark Sentinel-2 satellite (EOX, CC BY 4.0), AWS terrain (Terrarium),
// OpenFreeMap vector tiles for neon 3D buildings + glowing roads. MapLibre GL is vendored on first run (CDN until then).
// Everything is optional: if WebGL or the network is missing, callers fall back to the CSS-3D photo tour / SVG India map.
let loading = null;
export function loadMapLibre(timeout = 6000) {
  if (window.maplibregl) return Promise.resolve(window.maplibregl);
  if (loading) return loading;
  loading = new Promise(res => {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = '/vendor/maplibre-gl.css'; document.head.appendChild(css);
    const s = document.createElement('script'); s.src = '/vendor/maplibre-gl.js'; s.async = true;
    const to = setTimeout(() => res(null), timeout);
    s.onload = () => { clearTimeout(to); res(window.maplibregl || null); };
    s.onerror = () => { clearTimeout(to); res(null); };
    document.head.appendChild(s);
  });
  return loading;
}
export function webglOK() { try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch (e) { return false; } }

export function gevStyle({ buildings = true, roads = true } = {}) {
  return {
    version: 8,
    sources: {
      sat: { type: 'raster', tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg'], tileSize: 256, maxzoom: 14,
        attribution: 'Sentinel-2 cloudless 2016 © <a href="https://s2maps.eu" target="_blank">EOX IT Services</a> (Copernicus data)' },
      dem: { type: 'raster-dem', tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 13, encoding: 'terrarium',
        attribution: 'Terrain: Mapzen/AWS Terrain Tiles' },
      omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: '© <a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © OpenStreetMap contributors' },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#020604' } },
      { id: 'sat', type: 'raster', source: 'sat', paint: { 'raster-saturation': -.55, 'raster-brightness-max': .62, 'raster-contrast': .18, 'raster-hue-rotate': 18, 'raster-fade-duration': 250 } },
      ...(roads ? [{ id: 'roads', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 9,
        filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'rail']]],
        paint: { 'line-color': ['match', ['get', 'class'], 'rail', '#FFB547', '#7CFF6B'], 'line-opacity': ['interpolate', ['linear'], ['zoom'], 9, .25, 14, .55],
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, .4, 16, 2.2], 'line-blur': .6 } }] : []),
      ...(buildings ? [{ id: 'bld', type: 'fill-extrusion', source: 'omt', 'source-layer': 'building', minzoom: 13,
        paint: { 'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 8], 0, '#0c2a17', 40, '#14532b', 120, '#7CFF6B'],
          'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 8], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
          'fill-extrusion-opacity': .78, 'fill-extrusion-vertical-gradient': true } }] : []),
    ],
  };
}

// A REAL city map (OpenStreetMap vector data via OpenFreeMap, keyless): water, parks, every road, real 3D building
// footprints with their real heights, rail lines and neighbourhood names. Dark + neon so overlays read. No raster, no terrain = light.
export function cityStyle() {
  const name = ['coalesce', ['get', 'name:en'], ['get', 'name_en'], ['get', 'name']];
  return {
    version: 8, glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: { omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: '© <a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors' } },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#07120b' } },
      { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': '#031a26' } },
      { id: 'park', type: 'fill', source: 'omt', 'source-layer': 'park', paint: { 'fill-color': '#0b2a16', 'fill-opacity': .8 } },
      { id: 'green', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['in', ['get', 'class'], ['literal', ['wood', 'grass', 'wetland']]], paint: { 'fill-color': '#0a2414', 'fill-opacity': .7 } },
      { id: 'air', type: 'fill', source: 'omt', 'source-layer': 'aeroway', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#10201a' } },
      { id: 'minor', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 12.5, filter: ['in', ['get', 'class'], ['literal', ['minor', 'service', 'tertiary']]],
        paint: { 'line-color': '#1d4a2c', 'line-width': ['interpolate', ['linear'], ['zoom'], 12.5, .4, 16, 2.4] } },
      { id: 'major', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary']]],
        paint: { 'line-color': ['match', ['get', 'class'], ['motorway', 'trunk'], '#7CFF6B', '#2a9a52'], 'line-width': ['interpolate', ['linear'], ['zoom'], 9, .6, 16, 4], 'line-opacity': .8 } },
      { id: 'rail', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 10, filter: ['==', ['get', 'class'], 'rail'],
        paint: { 'line-color': '#FFB547', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, .5, 16, 1.8], 'line-opacity': .55, 'line-dasharray': [3, 2] } },
      { id: 'bld', type: 'fill-extrusion', source: 'omt', 'source-layer': 'building', minzoom: 13.2,
        paint: { 'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 8], 0, '#163a24', 30, '#1f6b3b', 90, '#7CFF6B', 200, '#D4FF5A'],
          'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 13.2, 0, 14, ['coalesce', ['get', 'render_height'], 8]], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0], 'fill-extrusion-opacity': .82 } },
      { id: 'places', type: 'symbol', source: 'omt', 'source-layer': 'place', minzoom: 9.5, filter: ['in', ['get', 'class'], ['literal', ['suburb', 'neighbourhood', 'quarter', 'town', 'city']]],
        layout: { 'text-field': name, 'text-font': ['Noto Sans Bold'], 'text-size': ['match', ['get', 'class'], 'city', 15, ['town', 'suburb'], 12.5, 11], 'text-transform': 'uppercase', 'text-letter-spacing': .12, 'text-max-width': 8, 'text-padding': 6 },
        paint: { 'text-color': '#cfeedd', 'text-halo-color': '#040604', 'text-halo-width': 1.6, 'text-opacity': .85 } },
    ],
  };
}

// SATELLITE + REAL 3D BUILDINGS (keyless): Esri World Imagery (sharp to street level) under OpenStreetMap building
// footprints extruded to their real heights (OpenFreeMap), plus area and road names for orientation.
export function satelliteCityStyle({ dim = false, labels = true, roads = true } = {}) {
  const name = ['coalesce', ['get', 'name:en'], ['get', 'name_en'], ['get', 'name']];
  return {
    version: 8, glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      sat: { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, maxzoom: 18,
        attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' },
      // a coarse copy of the same imagery, capped at zoom 11: a handful of tiles cover all of Mumbai and stay loaded,
      // so while the sharp tiles stream in during a fly-over you see slightly soft imagery, never a black hole
      satlo: { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, maxzoom: 11 },
      omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: '© <a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors' },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#1c2a22' } },
      { id: 'satlo', type: 'raster', source: 'satlo', paint: { 'raster-fade-duration': 0, 'raster-brightness-max': dim ? .78 : .92, 'raster-saturation': dim ? -.2 : -.1 } },
      { id: 'sat', type: 'raster', source: 'sat', paint: { 'raster-fade-duration': 0, 'raster-brightness-max': dim ? .78 : .92, 'raster-saturation': dim ? -.2 : -.1, 'raster-contrast': dim ? .1 : 0 } },
      { id: 'bld', type: 'fill-extrusion', source: 'omt', 'source-layer': 'building', minzoom: 14,
        paint: { 'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 8], 0, '#cfc8bb', 60, '#e9e4da', 150, '#f6f3ee'],
          'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 14, 0, 14.6, ['coalesce', ['get', 'render_height'], 8]],
          'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0], 'fill-extrusion-opacity': .9, 'fill-extrusion-vertical-gradient': true } },
      ...(labels && roads ? [{ id: 'roadnames', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 14,
        filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary']]],
        layout: { 'symbol-placement': 'line', 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': 11 },
        paint: { 'text-color': '#ffffff', 'text-halo-color': 'rgba(0,0,0,.8)', 'text-halo-width': 1.4 } }] : []),
      ...(labels ? [{ id: 'places', type: 'symbol', source: 'omt', 'source-layer': 'place', minzoom: 10, filter: ['in', ['get', 'class'], ['literal', ['suburb', 'neighbourhood', 'quarter', 'town']]],
        layout: { 'text-field': name, 'text-font': ['Noto Sans Bold'], 'text-size': 12.5, 'text-transform': 'uppercase', 'text-letter-spacing': .1, 'text-max-width': 8, 'text-padding': 8 },
        paint: { 'text-color': '#ffffff', 'text-halo-color': 'rgba(0,0,0,.85)', 'text-halo-width': 1.8 } }] : []),
    ],
  };
}

// warm the browser cache with the coarse Mumbai imagery (zoom 9-11, ~16 tiles) before the camera moves
export function warmMumbai() { const t = (lon, lat, z) => { const n = 2 ** z, r = lat * Math.PI / 180; return [Math.floor((lon + 180) / 360 * n), Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n)]; };
  for (const z of [9, 10, 11]) { const [x0, y0] = t(72.76, 19.3, z), [x1, y1] = t(73.02, 18.88, z); for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) new Image().src = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`; } }
export async function makeMap(container, opts = {}) {
  if (!webglOK()) return null;
  const ml = await loadMapLibre(); if (!ml) return null;
  let map;
  try {
    map = new ml.Map({ container, style: opts.style || gevStyle(opts), center: opts.center || [79.5, 22], zoom: opts.zoom || 3.6, pitch: opts.pitch || 0, bearing: 0,
      interactive: !!opts.interactive, attributionControl: { compact: true }, renderWorldCopies: false, maxTileCacheSize: 400, maxPitch: 80, fadeDuration: 0, antialias: false, preserveDrawingBuffer: false,
      pixelRatio: Math.min(devicePixelRatio || 1, opts.maxDpr || 1.25) });
  } catch (e) { return null; }
  const ok = await new Promise(res => { const to = setTimeout(() => res(false), opts.loadTimeout || 8000); map.once('load', () => { clearTimeout(to); res(true); }); map.once('error', () => {}); });
  if (!ok) { try { map.remove(); } catch (e) {} return null; }
  if (opts.terrain !== false) try { map.setTerrain({ source: 'dem', exaggeration: opts.exaggeration || 1.6 }); } catch (e) {}
  return map;
}

// ---- camera maths shared by the tour and the story (absolute states, one sampler) ----
export const ease = u => u < .5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
const lerp = (a, b, u) => a + (b - a) * u;
const angle = (a, b, u) => a + ((((b - a + 540) % 360) + 360) % 360 - 180) * u;
export function km(a, b) { const R = 6371, r = Math.PI / 180, dLa = (b[1] - a[1]) * r, dLo = (b[0] - a[0]) * r; const h = Math.sin(dLa / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); }
/** fly between two absolute camera states: the camera climbs for long hops (God's-Eye-View arc), dips pitch mid-flight, turns the short way */
export function flight(A, B, u) {
  const e = ease(u), d = km(A.center, B.center);
  const top = d < 2 ? 0 : Math.min(Math.max(A.zoom, B.zoom) - 4.2, Math.log2(1 + d / 3) * .9);
  const lng = A.center[0] + ((((B.center[0] - A.center[0]) + 540) % 360) - 180) * e;
  return { center: [lng, lerp(A.center[1], B.center[1], e)], zoom: lerp(A.zoom, B.zoom, e) - top * Math.sin(Math.PI * e),
    pitch: Math.max(0, lerp(A.pitch, B.pitch, e) - (top > .5 ? 28 : 8) * Math.sin(Math.PI * e)), bearing: angle(A.bearing, B.bearing, e) };
}
export function lerpCam(A, B, u) { return { center: [lerp(A.center[0], B.center[0], u), lerp(A.center[1], B.center[1], u)], zoom: lerp(A.zoom, B.zoom, u), pitch: lerp(A.pitch, B.pitch, u), bearing: angle(A.bearing, B.bearing, u) }; }
