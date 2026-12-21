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
