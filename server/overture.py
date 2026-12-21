"""Overture Maps buildings, one vector tile at a time, read from Overture's public PMTiles archive with HTTP range requests.
Served through /api/public/ovtile/<z>/<x>/<y> so the browser gets a cached tile from our CDN in one request
(the archive lives in us-west-2; reading its directories from India takes several round trips of seconds each)."""
import gzip, json, os, struct, threading, urllib.request
from . import config as C

PMT = "https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/2026-12-16.0/buildings.pmtiles"
_lock = threading.Lock()
_head = None
_dirs = {}
CACHE = os.path.join(C.RW if C.SERVERLESS else os.path.join(C.ROOT, "data"), "ovtiles")


def _range(off, length):
    req = urllib.request.Request(PMT, headers={"Range": f"bytes={off}-{off + length - 1}", "User-Agent": "CompostIQ/1.0"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return r.read()


def _varints(b):
    pos = 0
    while pos < len(b):
        r = s = 0
        while True:
            x = b[pos]; pos += 1
            r |= (x & 0x7F) << s; s += 7
            if not x & 0x80:
                break
        yield r


def parse_dir(raw):
    it = _varints(raw)
    n = next(it)
    ids, acc = [], 0
    for _ in range(n):
        acc += next(it); ids.append(acc)
    runs = [next(it) for _ in range(n)]
    lens = [next(it) for _ in range(n)]
    offs = []
    for i in range(n):
        v = next(it)
        offs.append(offs[i - 1] + lens[i - 1] if v == 0 and i > 0 else v - 1)
    return list(zip(ids, runs, lens, offs))


def zxy_id(z, x, y):
    acc = (4 ** z - 1) // 3
    d, s = 0, 2 ** (z - 1) if z else 0
    while s >= 1:
        rx = 1 if x & s else 0
        ry = 1 if y & s else 0
        d += s * s * ((3 * rx) ^ ry)
        if ry == 0:
            if rx == 1:
                x, y = s - 1 - x, s - 1 - y
            x, y = y, x
        s //= 2
    return acc + d


def _head_info():
    global _head
    if _head is None:
        h = _range(0, 127)
        u = lambda o: struct.unpack_from("<Q", h, o)[0]
        _head = {"root": (u(8), u(16)), "leaf": u(40), "data": u(56)}
    return _head


def _dir(off, length):
    k = (off, length)
    if k not in _dirs:
        _dirs[k] = parse_dir(gzip.decompress(_range(off, length)))
        if len(_dirs) > 64:
            _dirs.pop(next(iter(_dirs)))
    return _dirs[k]


def tile(z, x, y):
    """MVT bytes (uncompressed) for z/x/y, or b'' when the tile is empty."""
    fn = os.path.join(CACHE, f"{z}-{x}-{y}.mvt")
    if os.path.exists(fn):
        return open(fn, "rb").read()
    with _lock:
        H = _head_info()
        tid = zxy_id(z, x, y)
        off, length = H["root"]
        data = b""
        for _ in range(4):
            E = _dir(off, length)
            lo, hi, e = 0, len(E) - 1, None
            while lo <= hi:
                m = (lo + hi) // 2
                if E[m][0] <= tid:
                    e = E[m]; lo = m + 1
                else:
                    hi = m - 1
            if not e:
                break
            if e[1] == 0:
                off, length = H["leaf"] + e[3], e[2]
                continue
            if tid - e[0] < e[1]:
                data = gzip.decompress(_range(H["data"] + e[3], e[2]))
            break
    try:
        os.makedirs(CACHE, exist_ok=True)
        open(fn, "wb").write(data)
    except OSError:
        pass
    return data


# ---------- one stop's worth of buildings, compact (what the ad's street twin needs) ----------
import math


def _pbf_layers(buf):
    def varint(b, p):
        r = s = 0
        while True:
            x = b[p]; p += 1
            r |= (x & 0x7F) << s; s += 7
            if not x & 0x80:
                return r, p

    def fields(b, start, end):
        p = start
        while p < end:
            key, p = varint(b, p)
            f, w = key >> 3, key & 7
            if w == 0:
                v, p = varint(b, p); yield f, w, v, None
            elif w == 2:
                ln, p = varint(b, p); yield f, w, p, p + ln; p += ln
            elif w == 1:
                yield f, w, struct.unpack_from("<d", b, p)[0], None; p += 8
            elif w == 5:
                yield f, w, struct.unpack_from("<f", b, p)[0], None; p += 4
            else:
                return

    def packed(b, s, e):
        out, p = [], s
        while p < e:
            v, p = varint(b, p); out.append(v)
        return out

    layers = {}
    for f, w, s, e in fields(buf, 0, len(buf)):
        if f != 3 or w != 2:
            continue
        L = {"name": "", "keys": [], "vals": [], "feats": [], "extent": 4096}
        for g, w2, s2, e2 in fields(buf, s, e):
            if g == 1:
                L["name"] = buf[s2:e2].decode()
            elif g == 3:
                L["keys"].append(buf[s2:e2].decode())
            elif g == 4:
                v = None
                for h, w3, s3, e3 in fields(buf, s2, e2):
                    if h == 1:
                        v = buf[s3:e3].decode()
                    elif h in (2, 3):
                        v = s3
                    elif h in (4, 5):
                        v = s3
                    elif h == 6:
                        v = (s3 >> 1) ^ -(s3 & 1)
                    elif h == 7:
                        v = bool(s3)
                L["vals"].append(v)
            elif g == 5:
                L["extent"] = s2
            elif g == 2:
                F = {"tags": [], "type": 0, "geom": []}
                for h, w3, s3, e3 in fields(buf, s2, e2):
                    if h == 2:
                        F["tags"] = packed(buf, s3, e3)
                    elif h == 3:
                        F["type"] = s3
                    elif h == 4:
                        F["geom"] = packed(buf, s3, e3)
                L["feats"].append(F)
        layers[L["name"]] = L
    return layers


def _rings(geom):
    out, x, y, cur, i = [], 0, 0, None, 0
    while i < len(geom):
        c = geom[i]; i += 1
        cid, n = c & 7, c >> 3
        if cid == 7:
            continue
        for _ in range(n):
            dx, dy = geom[i], geom[i + 1]; i += 2
            x += (dx >> 1) ^ -(dx & 1); y += (dy >> 1) ^ -(dy & 1)
            if cid == 1:
                cur = [(x, y)]; out.append(cur)
            else:
                cur.append((x, y))
    return out


def _h(n):
    v = math.sin(n * 12.9898 + 4.1414) * 43758.5453
    return v - math.floor(v)


def stop_buildings(lat, lon, radius=520, limit=4500):
    """Non-OSM (ML-traced) building footprints within `radius` m, local metres (x east, z south), with a height."""
    z, n = 14, 2 ** 14
    kx, ky = 111320 * math.cos(math.radians(lat)), 110574
    tx = lambda lo: (lo + 180) / 360 * n
    ty = lambda la: (1 - math.log(math.tan(math.radians(la)) + 1 / math.cos(math.radians(la))) / math.pi) / 2 * n
    xs = range(int(tx(lon - radius / kx)), int(tx(lon + radius / kx)) + 1)
    ys = range(int(ty(lat + radius / ky)), int(ty(lat - radius / ky)) + 1)
    out = []
    for X in xs:
        for Y in ys:
            raw = tile(z, X, Y)
            if not raw:
                continue
            L = _pbf_layers(raw).get("building")
            if not L:
                continue
            ext = L["extent"]
            for k, f in enumerate(L["feats"]):
                if f["type"] != 3:
                    continue
                pr = {L["keys"][f["tags"][i]]: L["vals"][f["tags"][i + 1]] for i in range(0, len(f["tags"]) - 1, 2)}
                if "openstreetmap" in str(pr.get("@geometry_source", "")).lower() or pr.get("is_underground"):
                    continue
                for r in _rings(f["geom"]):
                    if len(r) < 3:
                        continue
                    a = sum((r[j - 1][0] - r[j][0]) * (r[j - 1][1] + r[j][1]) for j in range(len(r)))
                    if a <= 0:
                        continue
                    cx = sum(p[0] for p in r) / len(r); cy = sum(p[1] for p in r) / len(r)
                    if not (0 <= cx <= ext and 0 <= cy <= ext):
                        continue
                    pts = []
                    for px, py in r:
                        lo = (X + px / ext) / n * 360 - 180
                        la = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (Y + py / ext) / n))))
                        pts.append([round((lo - lon) * kx, 1), round(-(la - lat) * ky, 1)])
                    mx = sum(p[0] for p in pts) / len(pts); mz = sum(p[1] for p in pts) / len(pts)
                    d = math.hypot(mx, mz)
                    if d > radius:
                        continue
                    area = abs(sum((pts[j - 1][0] - pts[j][0]) * (pts[j - 1][1] + pts[j][1]) for j in range(len(pts))) / 2)
                    seed = X * 7e5 + Y * 3e3 + k
                    fl = pr.get("num_floors") or (1 + int(_h(seed) * 2) if area < 60 else 2 + int(_h(seed) * 3) if area < 250 else 4 + int(_h(seed) * 6))
                    out.append((d, {"h": round(pr.get("height") or fl * 3.2, 1), "p": pts}))
    out.sort(key=lambda t: t[0])
    return [b for _, b in out[:limit]]
