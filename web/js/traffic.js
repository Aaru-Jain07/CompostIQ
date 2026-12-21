// LIVING CITY LAYER for the God's-eye ad: cars, BEST buses, kaali-peeli taxis, autos and pedestrians moving on the REAL
// Mumbai road and footpath network (OpenStreetMap, read from the vector tiles already loaded for the 3D buildings).
// Traffic keeps left like India. Everything is one MapLibre custom layer: one dynamic vertex buffer, one draw call,
// depth-tested against the real 3D buildings, so a tower correctly hides the cars behind it.
// The agents are illustrative (positions are not live traffic data); the streets they drive on are real.
const VS = `
attribute vec3 p; attribute vec4 c; uniform mat4 u_m; varying vec4 vc;
void main(){ vc = c; gl_Position = u_m * vec4(p, 1.0); }`;
const FS = `precision mediump float; varying vec4 vc; void main(){ gl_FragColor = vc; }`;

const CAR_COLS = [[.95, .95, .93], [.78, .8, .82], [.18, .2, .24], [.62, .1, .12], [.15, .3, .55], [.85, .85, .8]];
const TAXI = [1, .82, .1], TAXI_ROOF = [.08, .08, .08], AUTO = [.15, .5, .22], AUTO_TOP = [1, .8, .1], BUS = [.82, .1, .1];
const PEOPLE = [[.95, .55, .3], [.3, .55, .95], [.95, .9, .4], [.9, .3, .55], [.4, .85, .6], [.98, .98, .98]];
const ROAD_W = { motorway: 5, trunk: 5, primary: 4, secondary: 3, tertiary: 2.4, minor: 1.2, service: .5 };

export function addTraffic(map, { cars = 260, people = 340, radiusKm = 1.6 } = {}) {
  const ML = window.maplibregl;
  const st = { roads: [], walks: [], agents: [], center: null, harvestedAt: 0, last: performance.now(), on: true };
  const toM = (lng, lat) => { const m = ML.MercatorCoordinate.fromLngLat([lng, lat], 0); return [m.x, m.y]; };
  let mpm = 1;     // mercator units per metre at the current centre

  // ---- read the real road network out of the loaded vector tiles around the camera ----
  function harvest() {
    const c = map.getCenter(); st.center = [c.lng, c.lat]; st.harvestedAt = performance.now();
    mpm = ML.MercatorCoordinate.fromLngLat(c, 0).meterInMercatorCoordinateUnits();
    let feats = []; try { feats = map.querySourceFeatures('omt', { sourceLayer: 'transportation' }); } catch (e) { return; }
    const R2 = (radiusKm / 111) ** 2, roads = [], walks = [];
    for (const f of feats) {
      const cls = f.properties.class, g = f.geometry; if (!g) continue;
      const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
      const walk = cls === 'path' || f.properties.subclass === 'footway' || f.properties.subclass === 'pedestrian';
      if (!walk && !(cls in ROAD_W)) continue;
      for (const ln of lines) {
        if (ln.length < 2) continue;
        const a = ln[0], dx = a[0] - c.lng, dy = a[1] - c.lat; if (dx * dx + dy * dy > R2) continue;
        const pts = ln.map(q => toM(q[0], q[1])), cum = [0];
        for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
        if (cum[cum.length - 1] < 25 * mpm) continue;                       // skip stubs under 25 m
        const item = { pts, cum, len: cum[cum.length - 1], w: walk ? 1 : ROAD_W[cls], cls };
        (walk ? walks : roads).push(item);
        if (!walk && cls !== 'motorway' && cls !== 'trunk') walks.push({ ...item, w: .35, side: true });   // pavements along streets
      }
    }
    if (roads.length) st.roads = roads; if (walks.length) st.walks = walks;
  }
  const pick = arr => { let tot = 0; for (const r of arr) tot += r.w * r.len; let x = Math.random() * tot; for (const r of arr) { x -= r.w * r.len; if (x <= 0) return r; } return arr[arr.length - 1]; };
  function spawn(a) {
    const pool = a.walker ? st.walks : st.roads; if (!pool.length) { a.path = null; return; }
    a.path = pick(pool); a.s = Math.random() * a.path.len; a.dir = Math.random() < .5 ? 1 : -1;
    a.lane = a.walker ? (a.path.side ? 7 : 1.2) * (Math.random() < .5 ? 1 : -1) : (a.path.w >= 4 ? 2 + Math.floor(Math.random() * 2) * 3.4 : 2.2);
  }
  function makeAgents() {
    st.agents = [];
    for (let i = 0; i < cars; i++) {
      const r = Math.random(); let kind = 'car';
      if (r < .1) kind = 'bus'; else if (r < .32) kind = 'taxi'; else if (r < .5) kind = 'auto';
      const dims = { car: [4.6, 1.9], taxi: [4.2, 1.7], auto: [2.9, 1.4], bus: [11.5, 2.6] }[kind];
      const speed = { car: 11, taxi: 10, auto: 7.5, bus: 8 }[kind] * (.75 + Math.random() * .5);
      st.agents.push({ walker: false, kind, L: dims[0] * 3.4, W: dims[1] * 3.4, speed, col: kind === 'car' ? CAR_COLS[i % CAR_COLS.length] : null });
    }
    for (let i = 0; i < people; i++) st.agents.push({ walker: true, kind: 'person', L: 4.2, W: 4.2, speed: 1.6 + Math.random() * 1.6, col: PEOPLE[i % PEOPLE.length] });
    st.agents.forEach(spawn);
  }

  // ---- geometry: each agent = body quad (+ roof quad for taxis/autos, + head/tail lights for vehicles) ----
  const MAXQ = (cars * 4 + people) + 8, F = 7, data = new Float32Array(MAXQ * 6 * F);
  let n = 0;
  const quad = (cx, cy, tx, ty, L, W, z, r, g, b, a) => {
    const nx = -ty, ny = tx, hl = L / 2, hw = W / 2;
    const P = [[cx - tx * hl - nx * hw, cy - ty * hl - ny * hw], [cx + tx * hl - nx * hw, cy + ty * hl - ny * hw], [cx + tx * hl + nx * hw, cy + ty * hl + ny * hw], [cx - tx * hl + nx * hw, cy - ty * hl + ny * hw]];
    for (const k of [0, 1, 2, 0, 2, 3]) { const o = n * F; data[o] = P[k][0]; data[o + 1] = P[k][1]; data[o + 2] = z; data[o + 3] = r; data[o + 4] = g; data[o + 5] = b; data[o + 6] = a; n++; }
  };
  function step(dt) {
    n = 0; const zc = 1.2 * mpm;
    for (const a of st.agents) {
      if (!a.path) { if (Math.random() < .02) spawn(a); continue; }
      a.s += a.dir * a.speed * mpm * dt;
      if (a.s < 0 || a.s > a.path.len) { if (Math.random() < .5) { a.dir *= -1; a.s = Math.max(0, Math.min(a.path.len, a.s)); } else spawn(a); if (!a.path) continue; }
      const P = a.path.pts, C = a.path.cum; let i = 1; while (i < C.length - 1 && C[i] < a.s) i++;
      const seg = C[i] - C[i - 1] || 1e-9, u = (a.s - C[i - 1]) / seg;
      let tx = (P[i][0] - P[i - 1][0]) / seg, ty = (P[i][1] - P[i - 1][1]) / seg;
      let x = P[i - 1][0] + (P[i][0] - P[i - 1][0]) * u, y = P[i - 1][1] + (P[i][1] - P[i - 1][1]) * u;
      if (a.dir < 0) { tx = -tx; ty = -ty; }
      // keep LEFT (India): offset to the left of the direction of travel. In mercator y grows south, so left = (ty, -tx)
      const off = a.lane * mpm; x += ty * off; y += -tx * off;
      const L = a.L * mpm, W = a.W * mpm;
      if (a.walker) { quad(x, y, tx, ty, L, W, zc * .5, a.col[0], a.col[1], a.col[2], .95); continue; }
      if (a.kind === 'bus') quad(x, y, tx, ty, L, W, zc, ...BUS, 1);
      else if (a.kind === 'taxi') { quad(x, y, tx, ty, L, W, zc, ...TAXI, 1); quad(x, y, tx, ty, L * .45, W * .8, zc * 1.4, ...TAXI_ROOF, 1); }
      else if (a.kind === 'auto') { quad(x, y, tx, ty, L, W, zc, ...AUTO, 1); quad(x - tx * L * .1, y - ty * L * .1, tx, ty, L * .55, W * .95, zc * 1.4, ...AUTO_TOP, 1); }
      else quad(x, y, tx, ty, L, W, zc, ...a.col, 1);
      // headlights ahead (warm white) and tail-lights behind (red)
      quad(x + tx * L * .56, y + ty * L * .56, tx, ty, L * .12, W * .9, zc * 1.1, 1, .97, .8, .95);
      quad(x - tx * L * .55, y - ty * L * .55, tx, ty, L * .08, W * .9, zc * 1.1, 1, .15, .12, .95);
    }
  }

  let prog, buf, aP, aC, uM;
  const layer = {
    id: 'traffic', type: 'custom', renderingMode: '3d',
    onAdd(m, gl) {
      const sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); return s; };
      prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog);
      aP = gl.getAttribLocation(prog, 'p'); aC = gl.getAttribLocation(prog, 'c'); uM = gl.getUniformLocation(prog, 'u_m');
      buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
    },
    render(gl, args) {
      if (!st.on || map.getZoom() < 13.6) return;          // agents only read at street level
      const now = performance.now(), dt = Math.min(.05, (now - st.last) / 1000); st.last = now;
      step(dt); if (!n) return;
      const M = args && args.defaultProjectionData ? args.defaultProjectionData.mainMatrix : args;   // MapLibre v5 passes an object, v3/4 the matrix
      gl.useProgram(prog); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, n * F));
      gl.enableVertexAttribArray(aP); gl.vertexAttribPointer(aP, 3, gl.FLOAT, false, F * 4, 0);
      gl.enableVertexAttribArray(aC); gl.vertexAttribPointer(aC, 4, gl.FLOAT, false, F * 4, 12);
      gl.uniformMatrix4fv(uM, false, M);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
      gl.drawArrays(gl.TRIANGLES, 0, n);
      map.triggerRepaint();                                // keep the street alive even while the camera holds still
    },
  };
  // re-read the street network when the camera has settled somewhere new (each photo stop), and keep the agents there
  const reharvest = () => {
    if (map.getZoom() < 13.6) return;
    const c = map.getCenter(); const far = !st.center || Math.hypot(c.lng - st.center[0], c.lat - st.center[1]) > .006;
    if (!far && st.roads.length) return;
    harvest(); if (!st.agents.length) makeAgents(); else st.agents.forEach(spawn);
  };
  map.on('idle', reharvest);
  const poke = setInterval(reharvest, 900);          // tiles stream in during a dive; pick the streets up as soon as they exist
  try { map.addLayer(layer); } catch (e) { console.warn('[traffic]', e); }
  return { stop() { st.on = false; clearInterval(poke); map.off('idle', reharvest); try { map.removeLayer('traffic'); } catch (e) {} }, get count() { return st.agents.length; } };
}
