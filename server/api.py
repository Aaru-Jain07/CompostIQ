"""HTTP API + static files. stdlib ThreadingHTTPServer, JSON in/out, SSE for live updates.
Least-privilege RBAC on every route (platform admin / society admin / operator / buyer); every mutation is audited.
Devices authenticate with an HMAC-SHA256 signature over the exact body bytes - no session, no password on the ESP32."""
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from datetime import timedelta
from http.server import BaseHTTPRequestHandler

from . import assistant, bus, docs, engine, integrations, jobs, mqtt, ops, qr, seed, sim, testlab
from . import config as C
from .db import get_setting, q, q1, scalar, set_setting, tx
from .ops import OpError
from .security import audit, check_password, enc, hash_password, iso, mask_phone, new_token, now, parse, sha, verify_audit

ROLES = ("PLATFORM_ADMIN", "SOCIETY_ADMIN", "OPERATOR", "BUYER")
STAFF = ("PLATFORM_ADMIN", "SOCIETY_ADMIN", "OPERATOR")
MIME = {".glb": "model/gltf-binary", ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json",
        ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json",
        ".ico": "image/x-icon", ".md": "text/plain; charset=utf-8", ".woff2": "font/woff2", ".wav": "audio/wav", ".ino": "text/plain; charset=utf-8",
        ".txt": "text/plain; charset=utf-8"}
PHOTOS = json.load(open(os.path.join(C.DATA, "photos.json"), encoding="utf-8")) if os.path.exists(os.path.join(C.DATA, "photos.json")) else []
PHOTO_META = os.path.join(C.RW, "photo_credits.json")
PHOTO_DIR = os.path.join(C.RW, "photos") if C.SERVERLESS else os.path.join(C.WEB, "photos")
STARTED = time.time()


class ApiError(Exception):
    def __init__(self, status, code, msg=""):
        super().__init__(msg)
        self.status, self.code, self.msg = status, code, msg


def need(user, *roles):
    if not user:
        raise ApiError(401, "AUTH_REQUIRED", "Sign in first")
    if roles and user["role"] not in roles:
        raise ApiError(403, "FORBIDDEN", f"Your role ({user['role']}) cannot do this")


def in_scope(user, society_id):
    if user["role"] == "PLATFORM_ADMIN":
        return True
    if user["role"] in ("SOCIETY_ADMIN", "OPERATOR") and user.get("society_id") == society_id:
        return True
    raise ApiError(403, "OUT_OF_SCOPE", "This belongs to another society")


def unit_scoped(user, uid):
    u = q1("SELECT * FROM units WHERE id=?", (uid,))
    if not u:
        raise ApiError(404, "NOT_FOUND", "No such unit")
    in_scope(user, u["society_id"])
    return u


def batch_scoped(user, bid):
    b = q1("SELECT * FROM batches WHERE id=?", (bid,))
    if not b:
        raise ApiError(404, "NOT_FOUND", "No such batch")
    if user["role"] == "BUYER":
        if not q1("SELECT 1 FROM listings WHERE batch_id=? AND status='OPEN'", (bid,)) and not q1(
                "SELECT 1 FROM orders o JOIN lots l ON l.id=o.lot_id WHERE l.batch_id=? AND o.buyer_id=?", (bid, user["buyer_id"])):
            raise ApiError(403, "OUT_OF_SCOPE", "Buyers see listed batches and their own orders only")
        return b
    in_scope(user, b["society_id"])
    return b


# ---------------- auth helpers ----------------
def _skey():
    return hashlib.sha256((C.env("COMPOSTIQ_SESSION_KEY") or "compostiq-demo-session-key|" + C.ROOT).encode()).digest()


def signed_session(uid):
    exp = int(time.time()) + 7 * 86400
    body = f"{uid}.{exp}"
    return body + "." + hmac.new(_skey(), body.encode(), hashlib.sha256).hexdigest()[:32]


def check_signed(tok):
    try:
        uid, exp, sig = tok.split(".")
        ok = hmac.compare_digest(hmac.new(_skey(), f"{uid}.{exp}".encode(), hashlib.sha256).hexdigest()[:32], sig) and int(exp) > time.time()
        return int(uid) if ok else None
    except Exception:
        return None


def make_session(uid):
    if C.SERVERLESS:
        return signed_session(uid)      # any serverless instance can verify it (no shared session table)
    tok = new_token()
    with tx() as c:
        c.execute("INSERT INTO sessions VALUES(?,?,?)", (sha(tok), uid, iso(now() + timedelta(days=7))))
    return tok


def user_public(u):
    s = q1("SELECT name, area FROM societies WHERE id=?", (u.get("society_id"),)) if u.get("society_id") else None
    return {**{k: u.get(k) for k in ("id", "email", "name", "role", "society_id", "buyer_id", "tour_seen", "provider", "phone")}, "society": s}


def issue_code(purpose, target):
    recent = scalar("SELECT COUNT(*) FROM auth_codes WHERE target=? AND created_at>=?", (target, iso(now() - timedelta(hours=1))))
    if recent >= 6:
        raise ApiError(429, "RATE_LIMITED", "Too many codes requested - try again in an hour")
    code = f"{secrets.randbelow(1000000):06d}"
    with tx() as c:
        c.execute("UPDATE auth_codes SET used=1 WHERE target=? AND purpose=? AND used=0", (target, purpose))
        c.execute("INSERT INTO auth_codes(purpose,target,code_hash,expires_at,created_at) VALUES(?,?,?,?,?)",
                  (purpose, target, sha(code + target), iso(now() + timedelta(minutes=10)), iso()))
    return code


def check_code(purpose, target, code):
    row = q1("SELECT * FROM auth_codes WHERE target=? AND purpose=? AND used=0 ORDER BY id DESC LIMIT 1", (target, purpose))
    if not row or parse(row["expires_at"]) < now():
        raise ApiError(400, "CODE_EXPIRED", "Code expired or not found - request a new one")
    with tx() as c:
        if row["tries"] >= 4:
            c.execute("UPDATE auth_codes SET used=1 WHERE id=?", (row["id"],))
            raise ApiError(400, "CODE_BURNED", "Too many wrong tries - request a new code")
        if not secrets.compare_digest(sha(str(code) + target), row["code_hash"]):
            c.execute("UPDATE auth_codes SET tries=tries+1 WHERE id=?", (row["id"],))
            raise ApiError(400, "CODE_WRONG", "Wrong code")
        c.execute("UPDATE auth_codes SET used=1 WHERE id=?", (row["id"],))


def upsert_social(email, name, provider):
    u = q1("SELECT * FROM users WHERE email=?", (email,))
    new = False
    if not u:
        with tx() as c:
            c.execute("INSERT INTO users(email,name,role,provider,society_id,created_at) VALUES(?,?,?,?,?,?)", (email, name, "SOCIETY_ADMIN", provider, "S01", iso()))
            audit(c, email, "SOCIETY_ADMIN", "SIGNUP", "user", email, {"provider": provider})
        u, new = q1("SELECT * FROM users WHERE email=?", (email,)), True
    return u, new


_RL = {}


def rate_limit(key, n, per_s):
    t = time.time()
    arr = [x for x in _RL.get(key, []) if t - x < per_s]
    if len(arr) >= n:
        raise ApiError(429, "RATE_LIMITED", "Slow down - too many requests")
    arr.append(t)
    _RL[key] = arr


# ---------------- photos (Wikimedia Commons, free licences, cached locally with credits) ----------------
UA = {"User-Agent": "CompostIQ-demo/1.0 (hackathon prototype by team Table For Two; photo cache)"}
_PHOTO_LOCK = threading.Lock()
_PHOTO_MISS = {}


def _credits():
    try:
        return json.load(open(PHOTO_META, encoding="utf-8"))
    except Exception:
        return {}


def _commons(params):
    url = "https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode({"format": "json", "action": "query", **params})
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=12) as r:
        return json.loads(r.read().decode()).get("query", {}).get("pages", {})


def _pick(pages, used):
    best = None
    for pg in sorted(pages.values(), key=lambda p: p.get("index", 99)):
        ii = (pg.get("imageinfo") or [{}])[0]
        meta = ii.get("extmetadata") or {}
        lic = (meta.get("LicenseShortName") or {}).get("value", "")
        w, h = ii.get("width", 0), ii.get("height", 0)
        if pg.get("title") in used or not ii.get("thumburl") or w < 1000 or h < 600 or w / max(1, h) < 1.15:
            continue
        if not re.search(r"CC|Public domain|PD|GFDL", lic, re.I):
            continue
        art = re.sub("<[^>]+>", "", (meta.get("Artist") or {}).get("value", "")).strip()[:80]
        best = {"title": pg["title"], "url": ii["thumburl"], "page": ii.get("descriptionurl"), "license": lic, "artist": art or "Wikimedia Commons contributor"}
        break
    return best


def fetch_photo(p, dest):
    if os.path.exists(dest):
        return True
    if time.time() - _PHOTO_MISS.get(p["slug"], 0) < 90:
        return False
    with _PHOTO_LOCK:
        if os.path.exists(dest):
            return True
        cr = _credits()
        used = {v.get("title") for k, v in cr.items() if k != p["slug"]}
        try:
            cand = None
            for f in ([p["file"]] if p.get("file") else []):
                pages = _commons({"prop": "imageinfo", "iiprop": "url|size|extmetadata", "iiurlwidth": 1920, "titles": "File:" + f, "redirects": 1})
                cand = _pick(pages, used)
                if cand:
                    break
            for qtxt in ([] if cand else p.get("search", [])):
                pages = _commons({"generator": "search", "gsrnamespace": 6, "gsrlimit": 12, "gsrsearch": qtxt + " filetype:bitmap",
                                  "prop": "imageinfo", "iiprop": "url|size|extmetadata", "iiurlwidth": 1920})
                cand = _pick(pages, used)
                if cand:
                    break
            if not cand:
                _PHOTO_MISS[p["slug"]] = time.time()
                return False
            with urllib.request.urlopen(urllib.request.Request(cand["url"], headers=UA), timeout=25) as r:
                data = r.read()
            if len(data) < 15000 or data[:2] != b"\xff\xd8":
                _PHOTO_MISS[p["slug"]] = time.time()
                return False
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            with open(dest + ".part", "wb") as fh:
                fh.write(data)
            os.replace(dest + ".part", dest)
            cr[p["slug"]] = cand
            with open(PHOTO_META, "w", encoding="utf-8") as fh:
                json.dump(cr, fh, indent=1, ensure_ascii=False)
            return True
        except Exception as e:
            _PHOTO_MISS[p["slug"]] = time.time()
            print("[photos]", p["slug"], type(e).__name__)
            return False


def prefetch_photos():
    def run():
        for p in PHOTOS:
            try:
                fetch_photo(p, os.path.join(PHOTO_DIR, p["slug"] + ".jpg"))
            except Exception:
                pass
    threading.Thread(target=run, daemon=True).start()


def photos_cfg():
    cr = _credits()
    return [{**p, "credit": cr.get(p["slug"])} for p in PHOTOS]


# ---------------- handler ----------------
class Handler(BaseHTTPRequestHandler):
    server_version = "CompostIQ/1.0"

    def log_message(self, fmt, *args):
        pass

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 5_000_000:
            raise ApiError(413, "TOO_LARGE")
        self._raw = self.rfile.read(n) if n else b""
        return self._raw

    def jbody(self):
        raw = self.body()
        if not raw:
            return {}
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            raise ApiError(400, "BAD_JSON", "Body is not valid JSON")

    def sec_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        self.send_header("Permissions-Policy", "camera=(self), microphone=(self), geolocation=(self)")

    def send_json(self, obj, status=200, headers=None):
        data = json.dumps(obj, ensure_ascii=False, default=str).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.sec_headers()
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def send_bytes(self, data, ctype, name=None, status=200):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.sec_headers()
        if name:
            self.send_header("Content-Disposition", f'attachment; filename="{name}"')
        self.end_headers()
        self.wfile.write(data)

    def redirect(self, url, headers=None):
        self.send_response(302)
        self.send_header("Location", url)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()

    def user(self):
        tok = None
        auth = self.headers.get("Authorization", "")
        if auth.startswith("Bearer "):
            tok = auth[7:]
        else:
            for part in (self.headers.get("Cookie") or "").split(";"):
                if part.strip().startswith("compostiq_s="):
                    tok = part.strip()[len("compostiq_s="):]
        if not tok:
            return None
        if C.SERVERLESS:
            uid = check_signed(tok)
            return q1("SELECT * FROM users WHERE id=?", (uid,)) if uid else None
        s = q1("SELECT * FROM sessions WHERE token_hash=?", (sha(tok),))
        if not s or parse(s["expires_at"]) < now():
            return None
        return q1("SELECT * FROM users WHERE id=?", (s["user_id"],))

    def cookie(self, tok, clear=False):
        return {"Set-Cookie": f"compostiq_s={'' if clear else tok}; Path=/; HttpOnly; SameSite=Lax; Max-Age={0 if clear else 604800}"}

    def do_GET(self):
        self.route("GET")

    def do_POST(self):
        self.route("POST")

    def do_HEAD(self):
        self.route("GET")

    def route(self, method):
        url = urllib.parse.urlparse(self.path)
        path, qs = url.path, dict(urllib.parse.parse_qsl(url.query))
        try:
            if path.startswith("/api/"):
                return self.api(method, path, qs)
            if path.startswith("/v1/3dtiles/"):
                return self.tiles3d(url)
            return self.static(path)
        except (ApiError, OpError) as e:
            self.send_json({"error": e.code, "message": e.msg}, e.status)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except PermissionError as e:
            self.send_json({"error": "FORBIDDEN", "message": str(e)}, 403)
        except ValueError as e:
            self.send_json({"error": "INVALID", "message": str(e)}, 400)
        except Exception as e:
            traceback.print_exc()
            self.send_json({"error": "SERVER", "message": type(e).__name__}, 500)

    # -- Google Photorealistic 3D Tiles, proxied so the API key never reaches the browser --
    def tiles3d(self, url):
        if not C.GOOGLE_MAPS_API_KEY:
            return self.send_bytes(b"3D tiles not configured", "text/plain", status=404)
        if ".." in url.path or not re.fullmatch(r"/v1/3dtiles/[A-Za-z0-9_\-./]+", url.path):
            return self.send_bytes(b"bad path", "text/plain", status=400)
        rate_limit("t3:" + self.client_address[0], 4000, 60)
        params = [(k, v) for k, v in urllib.parse.parse_qsl(url.query) if k in ("session",)]
        upstream = "https://tile.googleapis.com" + url.path + "?" + urllib.parse.urlencode(params + [("key", C.GOOGLE_MAPS_API_KEY)])
        try:
            req = urllib.request.Request(upstream, headers={"User-Agent": "CompostIQ/1.0", "Referer": C.PUBLIC_URL or "https://compostiq.local"})
            with urllib.request.urlopen(req, timeout=20) as r:
                data, ctype, cc = r.read(), r.headers.get("Content-Type", "application/octet-stream"), r.headers.get("Cache-Control", "private, max-age=3600")
        except urllib.error.HTTPError as e:
            return self.send_bytes(("upstream %d" % e.code).encode(), "text/plain", status=e.code if e.code in (400, 403, 404, 429) else 502)
        except Exception:
            return self.send_bytes(b"upstream unavailable", "text/plain", status=502)
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cc)
        self.end_headers()
        self.wfile.write(data)

    # -- static --
    def static(self, path):
        alias = {"/": "/index.html", "": "/index.html", "/guide": "/guide.html", "/status": "/status.html", "/app": "/app.html", "/operator": "/operator.html"}
        path = alias.get(path, path)
        if path.startswith("/p/"):
            path = "/passport.html"
        if path.startswith("/b/"):
            path = "/buyer.html"
        if path == "/credits":
            cr = _credits()
            txt = "CompostIQ photo credits (Wikimedia Commons, free licences)\n\n" + "\n".join(
                f"{k}: {v['title']} - {v['artist']} - {v['license']} - {v['page']}" for k, v in cr.items()) if cr else "Photos not fetched yet (needs internet once)."
            return self.send_bytes(txt.encode(), "text/plain; charset=utf-8")
        if path.startswith("/photos/"):
            fn = os.path.join(PHOTO_DIR, os.path.basename(path))
            if not os.path.exists(fn) and os.path.exists(os.path.join(C.WEB, path.lstrip("/"))):
                fn = os.path.join(C.WEB, path.lstrip("/"))
            if not os.path.exists(fn):
                slug = os.path.splitext(os.path.basename(path))[0]
                p = next((x for x in PHOTOS if x["slug"] == slug), None)
                if not p or C.SERVERLESS or not fetch_photo(p, fn):    # serverless: the browser loads photos from Wikimedia directly
                    return self.send_bytes(b"photo unavailable", "text/plain", status=404)
        base = C.WEB
        if path.startswith("/firmware/") or path.startswith("/docs/"):
            base = C.ROOT                       # the ESP32 sketch and docs are readable from the site (no secrets live there)
        fn = os.path.normpath(os.path.join(base, path.lstrip("/")))
        if not fn.startswith(base) or not os.path.isfile(fn) or os.path.basename(fn) in ("secrets.h", ".env"):
            return self.send_bytes(b"Not found", "text/plain", status=404)
        ext = os.path.splitext(fn)[1].lower()
        with open(fn, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(ext, "application/octet-stream"))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache" if ext in (".html", ".js", ".css", ".json") else "max-age=86400")
        self.sec_headers()
        if fn.endswith("sw.js"):
            self.send_header("Service-Worker-Allowed", "/")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    # -- API --
    def api(self, m, path, qs):
        ip = self.client_address[0]
        seg = path[5:].strip("/").split("/")
        if C.SERVERLESS:
            jobs.catch_up()
        if seg[0] == "stream":
            if C.SERVERLESS:                    # no long-lived connections on serverless: 204 tells the browser to stop and poll instead
                self.send_response(204)
                self.end_headers()
                return
            return self.stream()
        if seg[0] == "device":
            return self.device(m, seg[1:], qs)
        if seg[0] == "payments" and seg[1:] == ["webhook"] and m == "POST":
            raw = self.body()
            return self.send_json(ops.handle_webhook(raw, self.headers.get("X-CompostIQ-Signature") or self.headers.get("X-Razorpay-Signature"), "webhook"))
        u = self.user()
        if seg[0] == "auth":
            return self.auth(m, seg[1:], qs, u, ip)
        if seg[0] in ("public", "config", "qr", "translate", "selftest", "b"):
            return self.public(m, seg, qs, u, ip)
        need(u)
        role, actor = u["role"], u["email"] or u.get("phone") or f"user{u['id']}"
        p = "/".join(seg)

        if p == "overview":
            return self.send_json({**(ops.overview(u) if role != "BUYER" else {}), "user": user_public(u), "weather": self.weather(u)})
        if p == "units" and m == "GET":
            need(u, *STAFF)
            return self.send_json({"units": ops.overview(u)["units"]})
        if seg[0] == "units" and len(seg) >= 2:
            unit = unit_scoped(u, seg[1])
            sub = seg[2] if len(seg) > 2 else ""
            if sub == "readings":
                hours = min(24 * 60, float(qs.get("hours", 24)))
                ch = qs.get("chamber", "DRUM").upper()
                rows = q("SELECT at, temp_c, moisture_pct, weight_kg, source, flags FROM readings WHERE unit_id=? AND chamber=? AND at>=? ORDER BY at",
                         (unit["id"], ch, iso(now() - timedelta(hours=hours))))
                step = max(1, len(rows) // 720)
                return self.send_json({"unit": unit["id"], "chamber": ch, "rows": rows[::step], "total": len(rows)})
            if sub == "lock":
                return self.send_json({k: engine.interlocks(k, ops.lock_state(unit), a) for k, a in (("STIR", unit["stir_seconds"]), ("SPRAY", 200))})
            if sub == "settings" and m == "POST":
                need(u, "PLATFORM_ADMIN", "SOCIETY_ADMIN", "OPERATOR")
                b = self.jbody()
                allowed = {"stir_interval_h": (1, 24), "stir_seconds": (5, 120), "auto_stir": (0, 1), "auto_spray": (0, 1), "spray_max_ml": (50, 800),
                           "water_day_max_ml": (200, 4000), "report_s": (10, 600), "moist_dry_raw": (2000, 4000), "moist_wet_raw": (500, 2500)}
                sets = {k: b[k] for k in allowed if k in b}
                for k, v in sets.items():
                    lo, hi = allowed[k]
                    if not isinstance(v, (int, float)) or not lo <= v <= hi:
                        raise ApiError(400, "OUT_OF_RANGE", f"{k} must be between {lo} and {hi}")
                if not sets:
                    raise ApiError(400, "NOTHING", "No valid settings")
                with tx() as c:
                    c.execute("UPDATE units SET " + ", ".join(f"{k}=?" for k in sets) + " WHERE id=?", list(sets.values()) + [unit["id"]])
                    audit(c, actor, role, "UNIT_SETTINGS", "unit", unit["id"], sets, ip)
                return self.send_json({"ok": True})
            if sub == "rotate-key" and m == "POST":
                need(u, "PLATFORM_ADMIN", "SOCIETY_ADMIN")
                secret = new_token(24)
                with tx() as c:
                    c.execute("UPDATE units SET secret_enc=?, key_hint=? WHERE id=?", (enc(secret), secret[-4:], unit["id"]))
                    audit(c, actor, role, "DEVICE_KEY_ROTATED", "unit", unit["id"], {"hint": secret[-4:]}, ip)
                return self.send_json({"unit": unit["id"], "secret": secret, "note": "Shown once. Paste into firmware/compostiq_unit/secrets.h as DEVICE_SECRET."})
            if sub == "inject" and m == "POST":
                need(u, *STAFF)
                if not C.DEMO_MODE:
                    raise ApiError(403, "DEMO_ONLY")
                kind = self.jbody().get("kind")
                if kind == "offline":
                    sim.STATE[(unit["id"], "OFFLINE")] = True
                    with tx() as c:
                        c.execute("UPDATE units SET last_seen=? WHERE id=?", (iso(now() - timedelta(minutes=16)), unit["id"]))
                        ops.raise_alert(c, unit["id"], None, "DEVICE_OFFLINE", "CRITICAL", f"{unit['id']} has not reported for 16 min - check power / Wi-Fi")
                elif kind == "online":
                    sim.STATE.pop((unit["id"], "OFFLINE"), None)
                elif kind in ("lid", "unlid"):
                    sim.STATE.setdefault((unit["id"], "DRUM"), {"m": None, "last_stir": None, "inj": {}})["inj"]["lid"] = kind == "lid"
                else:
                    sim.inject(unit["id"], kind)
                with tx() as c:
                    audit(c, actor, role, "DEMO_INJECT", "unit", unit["id"], {"kind": kind}, ip)
                return self.send_json({"ok": True, "kind": kind, "note": "Demo injection on a SIMULATED unit - the next readings show it."})
            if sub == "commands":
                return self.send_json({"actions": q("SELECT * FROM actions WHERE unit_id=? ORDER BY id DESC LIMIT 60", (unit["id"],))})
            return self.send_json({"unit": {k: v for k, v in unit.items() if k != "secret_enc"}, **ops.unit_status(unit)})
        if p == "actions" and m == "POST":
            need(u, *STAFF)
            b = self.jbody()
            unit_scoped(u, b.get("unit_id"))
            r = ops.request_action(b["unit_id"], b.get("kind", ""), float(b.get("amount") or 0) or None, actor, role, reason=b.get("reason", "operator request"),
                                   idem=b.get("idem"), ip=ip)
            return self.send_json(r, 200 if not r.get("refused") and (r.get("action") or {}).get("status") != "REFUSED" else 409)
        if p == "recommend":
            need(u, *STAFF)
            unit = unit_scoped(u, qs.get("unit"))
            lr = ops.last_reading(unit["id"])
            b = ops.current_batch(unit["id"], "DRUM")
            age = (now() - parse(b["collected_at"])).total_seconds() / 86400 if b else None
            return self.send_json({"latest": lr, "recommendations": engine.recommend({
                "mass_kg": (lr or {}).get("weight_kg") or 20, "moisture": (lr or {}).get("moisture_pct"), "temp": (lr or {}).get("temp_c"), "ambient": sim.ambient(now()),
                "minutes_since_stir": ops.minutes_since(unit["id"], "STIR"), "stir_interval_h": unit["stir_interval_h"], "stage": "ACTIVE", "age_days": age,
                "spray_max_ml": unit["spray_max_ml"]}), "lock": {k: engine.interlocks(k, ops.lock_state(unit), a) for k, a in (("STIR", unit["stir_seconds"]), ("SPRAY", 200))}})
        if p == "batches" and m == "GET":
            sw, sa = ops.society_filter(u, "b")
            if role == "BUYER":
                rows = q("SELECT b.* FROM batches b JOIN listings l ON l.batch_id=b.id AND l.status='OPEN'")
            else:
                rows = q("SELECT b.*, s.name society, s.area FROM batches b JOIN societies s ON s.id=b.society_id WHERE 1=1" + sw + " ORDER BY b.id DESC", sa)
            return self.send_json({"batches": rows})
        if p == "batches" and m == "POST":
            need(u, *STAFF)
            b = self.jbody()
            unit_scoped(u, b.get("unit_id"))
            return self.send_json({"batch": ops.new_batch(b["unit_id"], b.get("source"), actor, role, ip)})
        if seg[0] == "batches" and len(seg) >= 2:
            bid = int(seg[1]) if seg[1].isdigit() else (q1("SELECT id FROM batches WHERE code=?", (seg[1].upper(),)) or {}).get("id")
            if not bid:
                raise ApiError(404, "NOT_FOUND")
            b = batch_scoped(u, bid)
            sub = seg[2] if len(seg) > 2 else ""
            if sub == "" and m == "GET":
                d = ops.batch_detail(bid)
                d["passport_url"] = C.PUBLIC_URL + "/p/" + b["code"]
                return self.send_json(d)
            if sub == "report":
                d = ops.batch_detail(bid)
                url = C.PUBLIC_URL + "/p/" + b["code"]
                fmt = qs.get("fmt", "html")
                if fmt == "docx":
                    return self.send_bytes(docs.report_docx(d, url), "application/vnd.openxmlformats-officedocument.wordprocessingml.document", f"CompostIQ-{b['code']}.docx")
                if fmt == "csv":
                    return self.send_bytes(docs.report_csv(d).encode(), "text/csv; charset=utf-8", f"CompostIQ-{b['code']}-readings.csv")
                return self.send_bytes(docs.report_html(d, url).encode(), "text/html; charset=utf-8")
            need(u, *STAFF)
            body = self.jbody() if m == "POST" else {}
            if sub == "intake":
                return self.send_json(ops.add_intake(bid, body, actor, role, ip))
            if sub == "close-intake":
                return self.send_json(ops.close_intake(bid, actor, role, ip))
            if sub == "stage":
                return self.send_json(ops.move_stage(bid, body.get("to", ""), actor, role, body.get("why", ""), ip))
            if sub == "inspect":
                return self.send_json(ops.inspect(bid, body, actor, role, ip))
            if sub == "request-approval":
                return self.send_json(ops.request_approval(bid, int(body.get("inspection_id") or 0), actor, role, ip))
            if sub == "harvest":
                return self.send_json(ops.harvest(bid, body.get("final_kg"), body.get("via", "load cell (tray)"), actor, role, ip))
            if sub == "pack":
                return self.send_json({"lot": ops.pack_lot(bid, body.get("bag_kg", 5), actor, role, ip)})
            if sub == "note":
                return self.send_json(ops.add_note(bid, b["unit_id"], body.get("text", ""), body.get("lang", "en"), actor, role))
            raise ApiError(404, "NOT_FOUND")
        if p == "note" and m == "POST":
            need(u, *STAFF)
            body = self.jbody()
            unit = unit_scoped(u, body.get("unit_id") or "U01")
            b = ops.current_batch(unit["id"], "DRUM")
            return self.send_json(ops.add_note(b["id"] if b else None, unit["id"], body.get("text", ""), body.get("lang", "en"), actor, role))
        if p == "approvals":
            need(u, *STAFF)
            sw, sa = ops.society_filter(u, "b")
            return self.send_json({"approvals": q("SELECT ap.*, b.code, b.society_id, i.grade, i.result, i.inspector, i.checks FROM approvals ap JOIN batches b ON b.id=ap.batch_id "
                                                  "LEFT JOIN inspections i ON i.id=ap.inspection_id WHERE 1=1" + sw + " ORDER BY ap.id DESC LIMIT 60", sa)})
        if seg[0] == "approvals" and len(seg) == 3 and seg[2] == "code" and m == "POST":
            need(u, "SOCIETY_ADMIN", "OPERATOR", "PLATFORM_ADMIN")
            target = f"approval:{seg[1]}:{u['id']}"
            code = issue_code("approve", target)
            res = integrations.send_email(u["email"], "CompostIQ approval code", f"Your one-time code to approve is {code} (10 min).") if u.get("email") and C.SMTP_USER else {"status": "SANDBOX"}
            return self.send_json({"ok": True, "demo_code": code if res.get("status") != "SENT" else None, "delivery": integrations.email_status()})
        if seg[0] == "approvals" and len(seg) == 3 and seg[2] == "decide" and m == "POST":
            need(u, "SOCIETY_ADMIN", "OPERATOR", "PLATFORM_ADMIN")
            body = self.jbody()
            ap = q1("SELECT ap.*, b.society_id FROM approvals ap JOIN batches b ON b.id=ap.batch_id WHERE ap.id=?", (int(seg[1]),))
            if not ap:
                raise ApiError(404, "NOT_FOUND")
            in_scope(u, ap["society_id"])
            if body.get("decision") == "APPROVED":
                check_code("approve", f"approval:{seg[1]}:{u['id']}", body.get("code", ""))
            return self.send_json(ops.decide_approval(int(seg[1]), body.get("decision"), body.get("note", ""), actor, role, ip))
        if p == "alerts":
            need(u, *STAFF)
            sw, sa = ops.society_filter(u)
            return self.send_json({"alerts": q("SELECT a.* FROM alerts a JOIN units u ON u.id=a.unit_id WHERE 1=1" + sw + " ORDER BY a.at DESC LIMIT 120", sa)})
        if seg[0] == "alerts" and len(seg) == 3 and m == "POST":
            need(u, *STAFF)
            st = {"ack": "ACK", "resolve": "RESOLVED"}.get(seg[2])
            if not st:
                raise ApiError(404, "NOT_FOUND")
            with tx() as c:
                c.execute("UPDATE alerts SET state=?, resolved_at=?, by_user=? WHERE id=?", (st, iso() if st == "RESOLVED" else None, actor, int(seg[1])))
                audit(c, actor, role, "ALERT_" + st, "alert", seg[1], {}, ip)
            return self.send_json({"ok": True})
        if p == "inventory":
            need(u, *STAFF)
            sw, sa = ops.society_filter(u, "b")
            return self.send_json({"lots": q("SELECT l.*, b.code batch, b.society_id, s.name society FROM lots l JOIN batches b ON b.id=l.batch_id JOIN societies s ON s.id=b.society_id WHERE 1=1"
                                             + sw + " ORDER BY l.id DESC", sa),
                                   "reuse": q("SELECT r.*, l.code lot FROM reuse r JOIN lots l ON l.id=r.lot_id JOIN batches b ON b.id=l.batch_id WHERE 1=1" + sw + " ORDER BY r.at DESC", sa),
                                   "harvestable": q("SELECT b.id, b.code, b.final_kg FROM batches b WHERE stage='HARVESTED' AND NOT EXISTS(SELECT 1 FROM lots WHERE batch_id=b.id)" + sw, sa)})
        if seg[0] == "lots" and len(seg) == 3 and m == "POST":
            need(u, *STAFF)
            lot = q1("SELECT l.*, b.society_id FROM lots l JOIN batches b ON b.id=l.batch_id WHERE l.id=?", (int(seg[1]),))
            if not lot:
                raise ApiError(404, "NOT_FOUND")
            in_scope(u, lot["society_id"])
            body = self.jbody()
            if seg[2] == "reuse":
                return self.send_json(ops.record_reuse(lot["id"], body.get("kg"), body.get("purpose"), actor, role, ip))
            if seg[2] == "list":
                need(u, "SOCIETY_ADMIN", "PLATFORM_ADMIN")
                return self.send_json(ops.create_listing(lot["id"], body.get("price"), actor, role, ip))
            if seg[2] == "matches":
                soc = q1("SELECT * FROM societies WHERE id=?", (lot["society_id"],))
                rec = {r["buyer_id"]: 1 for r in q("SELECT DISTINCT buyer_id FROM orders")}
                return self.send_json({"matches": engine.match_buyers(lot, soc, q("SELECT * FROM buyers"), rec)})
        if p == "market":
            listings = q("SELECT li.*, l.code lot, l.bag_kg, b.code batch, b.society_id, s.name society, s.area, s.lat, s.lon FROM listings li JOIN lots l ON l.id=li.lot_id "
                         "JOIN batches b ON b.id=li.batch_id JOIN societies s ON s.id=b.society_id WHERE li.status='OPEN' AND li.kg_listed>0.4 ORDER BY li.id DESC")
            if role == "BUYER":
                orders = q("SELECT o.*, l.code lot FROM orders o JOIN lots l ON l.id=o.lot_id WHERE buyer_id=? ORDER BY o.id DESC", (u["buyer_id"],))
                buyers = q("SELECT id, name, kind, area, lat, lon FROM buyers WHERE id=?", (u["buyer_id"],))
            else:
                sw, sa = ops.society_filter(u, "b")
                orders = q("SELECT o.*, l.code lot, bu.name buyer, bu.area buyer_area, p.status pay_status, p.receipt_no FROM orders o JOIN lots l ON l.id=o.lot_id JOIN batches b ON b.id=l.batch_id "
                           "JOIN buyers bu ON bu.id=o.buyer_id LEFT JOIN payments p ON p.order_id=o.id AND p.status='VERIFIED' WHERE 1=1" + sw + " ORDER BY o.id DESC", sa)
                buyers = q("SELECT id, name, kind, area, lat, lon, demand_kg_month, max_price, min_grade, contact_masked, lang, synthetic, token_hint FROM buyers ORDER BY id")
                for bb in buyers:
                    bb["link"] = "/b/" + bb.pop("token_hint")
            return self.send_json({"listings": listings, "orders": orders, "buyers": buyers, "price_table": engine.PRICE_TABLE})
        if p == "orders" and m == "POST":
            body = self.jbody()
            buyer = u["buyer_id"] if role == "BUYER" else body.get("buyer_id")
            if role != "BUYER":
                need(u, "SOCIETY_ADMIN", "PLATFORM_ADMIN", "OPERATOR")
            return self.send_json(ops.place_order(int(body.get("listing_id") or 0), buyer, body.get("kg"), (f"buyer:{buyer}" if role == "BUYER" else actor), body.get("idem"), ip))
        if seg[0] == "orders" and len(seg) == 3 and m == "POST":
            o = q1("SELECT o.*, b.society_id FROM orders o JOIN lots l ON l.id=o.lot_id JOIN batches b ON b.id=l.batch_id WHERE o.id=?", (int(seg[1]),))
            if not o:
                raise ApiError(404, "NOT_FOUND")
            if seg[2] == "pay":
                if role == "BUYER" and o["buyer_id"] != u["buyer_id"]:
                    raise ApiError(403, "FORBIDDEN")
                r = ops.start_payment(o["id"], self.jbody().get("method", "UPI"), actor)
                if not r.get("razorpay_url"):
                    ops.sandbox_checkout(r["payment"]["gateway_order"])
                return self.send_json(r)
            need(u, *STAFF)
            in_scope(u, o["society_id"])
            return self.send_json(ops.order_status(o["id"], self.jbody().get("to", seg[2].upper()), actor, role, ip))
        if p == "buyers" and m == "POST":
            need(u, "SOCIETY_ADMIN", "PLATFORM_ADMIN")
            b = self.jbody()
            if not b.get("name") or b.get("lat") is None:
                raise ApiError(400, "INVALID", "Name and location needed")
            bid = "B" + f"{(scalar('SELECT COUNT(*) FROM buyers') or 0) + 1:02d}"
            tok = new_token(16)
            with tx() as c:
                c.execute("""INSERT INTO buyers(id,name,kind,area,lat,lon,demand_kg_month,max_price,min_grade,contact_masked,email,token_hash,token_hint,lang,created_at)
                             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (bid, b["name"][:80], b.get("kind", "Buyer"), b.get("area", ""), float(b["lat"]), float(b["lon"]),
                                                                       float(b.get("demand_kg_month") or 50), float(b.get("max_price") or 12), b.get("min_grade", "C"),
                                                                       mask_phone(b.get("phone", "")), b.get("email"), sha(tok), tok, b.get("lang", "en"), iso()))
                audit(c, actor, role, "BUYER_ADDED", "buyer", bid, {"name": b["name"]}, ip)
            return self.send_json({"id": bid, "link": "/b/" + tok})
        if p == "impact":
            return self.send_json(ops.impact_numbers(u if role != "BUYER" else None))
        if p == "wings":                  # society admin view: who segregates well (wing leaderboard) + BMC on-site processing check
            need(u, *STAFF)
            sw, sa = ops.society_filter(u, "b")
            since = iso(now() - timedelta(days=7))
            rows = q("SELECT b.society_id soc, i.wing, COUNT(*) deposits, ROUND(SUM(i.kg),1) kg, ROUND(SUM(i.accepted_kg),1) accepted, ROUND(SUM(i.rejected_kg),2) rejected "
                     "FROM intakes i JOIN batches b ON b.id=i.batch_id WHERE i.at>=? AND i.wing IS NOT NULL" + sw + " GROUP BY b.society_id, i.wing ORDER BY accepted DESC", [since] + sa)
            for r in rows:
                r["contamination_pct"] = round(100 * (r["rejected"] or 0) / max(0.01, r["kg"] or 0), 1)
            socs = q("SELECT b.society_id soc, s.name, s.flats, ROUND(SUM(i.accepted_kg)/7.0,1) kg_day FROM intakes i JOIN batches b ON b.id=i.batch_id JOIN societies s ON s.id=b.society_id "
                     "WHERE i.at>=?" + sw + " GROUP BY b.society_id", [since] + sa)
            return self.send_json({"wings": rows, "societies": socs, "bmc_threshold_kg_day": 100, "window_days": 7})
        if p == "fleet":
            sw, sa = ops.society_filter(u, "s")
            socs = q("SELECT s.* FROM societies s WHERE 1=1" + sw.replace("s.society_id", "s.id"), sa)
            for s in socs:
                s["units"] = [x for x in ops.overview(u)["units"] if x["society"] == s["name"]] if role != "BUYER" else []
                s["processed_kg"] = scalar("SELECT COALESCE(SUM(i.accepted_kg),0) FROM intakes i JOIN batches b ON b.id=i.batch_id WHERE b.society_id=?", (s["id"],))
                s["produced_kg"] = scalar("SELECT COALESCE(SUM(final_kg),0) FROM batches WHERE society_id=? AND stage='HARVESTED'", (s["id"],))
            return self.send_json({"societies": socs, "buyers": q("SELECT id, name, kind, area, lat, lon, demand_kg_month FROM buyers")})
        if p == "audit":
            need(u, "PLATFORM_ADMIN", "SOCIETY_ADMIN")
            rows = q("SELECT * FROM audit ORDER BY id DESC LIMIT 300")
            return self.send_json({"rows": rows, "verify": verify_audit(q("SELECT * FROM audit ORDER BY id"))})
        if p == "audit.csv":
            need(u, "PLATFORM_ADMIN", "SOCIETY_ADMIN")
            rows = q("SELECT id, at, actor, role, action, entity, entity_id, detail, prev_hash, hash FROM audit ORDER BY id")
            out = "id,at,actor,role,action,entity,entity_id,detail,prev_hash,hash\n" + "\n".join(
                ",".join('"' + str(r[k]).replace('"', '""') + '"' for k in ("id", "at", "actor", "role", "action", "entity", "entity_id", "detail", "prev_hash", "hash")) for r in rows)
            return self.send_bytes(out.encode(), "text/csv; charset=utf-8", "compostiq-audit.csv")
        if p == "testlab":
            need(u, *STAFF)
            return self.send_json(testlab.run())
        if p == "assistant" and m == "POST":
            rate_limit("ai:" + str(u["id"]), 20, 60)
            b = self.jbody()
            return self.send_json(assistant.answer(u, b.get("q", ""), b.get("lang", "en")))
        if p == "users" and m == "GET":
            need(u, "PLATFORM_ADMIN", "SOCIETY_ADMIN")
            sw, sa = (" WHERE society_id=?", [u["society_id"]]) if role == "SOCIETY_ADMIN" else ("", [])
            return self.send_json({"users": q("SELECT id, email, name, role, society_id, buyer_id, provider, created_at FROM users" + sw, sa)})
        if p == "users" and m == "POST":
            need(u, "PLATFORM_ADMIN", "SOCIETY_ADMIN")
            b = self.jbody()
            r2 = b.get("role", "OPERATOR")
            if r2 not in ROLES or (role == "SOCIETY_ADMIN" and r2 == "PLATFORM_ADMIN"):
                raise ApiError(403, "FORBIDDEN", "You cannot create that role")
            email = (b.get("email") or "").lower().strip()
            if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email) or len(b.get("password", "")) < 8:
                raise ApiError(400, "INVALID", "Valid email and an 8+ character password")
            h, s = hash_password(b["password"])
            with tx() as c:
                c.execute("INSERT INTO users(email,name,role,pwd_hash,salt,society_id,created_at) VALUES(?,?,?,?,?,?,?)",
                          (email, b.get("name") or email, r2, h, s, u["society_id"] if role == "SOCIETY_ADMIN" else b.get("society_id"), iso()))
                audit(c, actor, role, "USER_CREATED", "user", email, {"role": r2}, ip)
            return self.send_json({"ok": True})
        if p == "settings":
            need(u, *STAFF)
            return self.send_json({"rules": engine.RULES, "rules_version": engine.RULES_VERSION, "price_table": engine.PRICE_TABLE, "impact_factors": engine.IMPACT_FACTORS,
                                   "retention_days": C.RETAIN_RAW_DAYS, "accepted": engine.ACCEPTED, "rejected": engine.REJECTED, "checks": engine.INSPECTION_CHECKS})
        if seg[0] == "demo" and m == "POST":
            need(u, "PLATFORM_ADMIN", "SOCIETY_ADMIN", "OPERATOR")
            if not C.DEMO_MODE:
                raise ApiError(403, "DEMO_ONLY")
            if seg[1:] == ["clear"]:
                for k in list(sim.STATE):
                    if k[1] == "OFFLINE":
                        sim.STATE.pop(k, None)
                    else:
                        sim.STATE[k]["inj"] = {}
                return self.send_json({"ok": True})
        raise ApiError(404, "NOT_FOUND", path)

    def weather(self, u):
        s = q1("SELECT * FROM societies WHERE id=?", (u.get("society_id") or "S01",)) or q1("SELECT * FROM societies LIMIT 1")
        if not s:
            return None
        cache = getattr(Handler, "_wx", {})
        hit = cache.get(s["id"])
        if hit and time.time() - hit[0] < 600:
            return hit[1]
        try:
            d = integrations.http_json(f"https://api.open-meteo.com/v1/forecast?latitude={s['lat']}&longitude={s['lon']}&current=temperature_2m,relative_humidity_2m,"
                                       "precipitation,weather_code,wind_speed_10m&daily=precipitation_sum,temperature_2m_max&forecast_days=3&timezone=Asia%2FKolkata", timeout=6)
            cur = d.get("current", {})
            rain3 = sum(d.get("daily", {}).get("precipitation_sum", [0]) or [0])
            hum = cur.get("relative_humidity_2m")
            tip = ("Rain expected - keep the lid shut, hold spraying, have dry leaves ready" if rain3 > 5 else
                   "Hot and dry - expect faster drying; check moisture twice today" if (cur.get("temperature_2m") or 0) > 33 and (hum or 60) < 45 else
                   "Normal conditions - follow the recommendations")
            out = {"place": f"{s['area']}, Mumbai", "temp": cur.get("temperature_2m"), "humidity": hum, "rain_mm": cur.get("precipitation"),
                   "rain_3d_mm": round(rain3, 1), "wind": cur.get("wind_speed_10m"), "desc": integrations.WMO.get(cur.get("weather_code", 0), "Weather"),
                   "tip": tip, "source": "Open-Meteo (live)"}
        except Exception as e:
            out = {"place": f"{s['area']}, Mumbai", "error": f"offline ({type(e).__name__}) - using the simulated ambient {sim.ambient(now())} C", "source": "fallback"}
        cache[s["id"]] = (time.time(), out)
        Handler._wx = cache
        return out

    # -- devices (ESP32): signed HTTP --
    def device(self, m, seg, qs):
        p = "/".join(seg)
        uid = self.headers.get("X-Device-Id") or qs.get("unit")
        if p == "readings" and m == "POST":
            raw = self.body()
            rate_limit("dev:" + str(uid), 120, 60)
            ops.verify_device(uid, raw, self.headers.get("X-Signature"))
            body = json.loads(raw.decode())
            res = [ops.ingest(uid, r.get("chamber", "DRUM"), r, "REAL") for r in (body.get("readings") or [body])]
            return self.send_json({"ok": True, "results": [{k: x.get(k) for k in ("seq", "duplicate", "flags")} for x in res],
                                   "commands": ops.pending_commands(uid, mark_sent=True), "server_time": iso()})
        if p == "commands" and m == "GET":
            ts = qs.get("ts", "")
            ops.verify_device(uid, f"{uid}|{ts}".encode(), self.headers.get("X-Signature"))
            try:
                if abs((now() - parse(ts)).total_seconds()) > 300:
                    raise ApiError(401, "STALE_REQUEST", "Timestamp too old - replay refused")
            except ApiError:
                raise
            except Exception:
                raise ApiError(400, "BAD_TS", "ts must be ISO-8601")
            return self.send_json({"commands": ops.pending_commands(uid, mark_sent=True)})
        if p == "ack" and m == "POST":
            raw = self.body()
            ops.verify_device(uid, raw, self.headers.get("X-Signature"))
            b = json.loads(raw.decode())
            return self.send_json(ops.device_ack(uid, int(b["action_id"]), b.get("status", "DONE"), {k: v for k, v in b.items() if k not in ("action_id", "status")}))
        raise ApiError(404, "NOT_FOUND")

    # -- public (no sign-in) --
    def public(self, m, seg, qs, u, ip):
        if seg[0] == "config":
            demo_users = [] if not C.DEMO_MODE else [{"email": e, "name": n, "role": r} for e, n, r, *_ in seed.DEMO_USERS]
            return self.send_json({"demo": C.DEMO_MODE, "photos": photos_cfg(), "google_client_id": C.GOOGLE_CLIENT_ID, "oauth": integrations.oauth_providers(),
                                   "llm": integrations.llm_status(), "email": integrations.email_status(), "mqtt": mqtt.STATUS, "demo_users": demo_users,
                                   "public_url": C.PUBLIC_URL, "photoreal3d": bool(C.GOOGLE_MAPS_API_KEY),
                                   "demo_buyer_link": ("/b/" + (get_setting("demo_buyer_tokens", {}) or {}).get("B01", "")) if C.DEMO_MODE and get_setting("demo_buyer_tokens") else None})
        if seg[0] == "public" and len(seg) == 2 and seg[1] == "ovbuild":     # one ad stop's ML-traced buildings, compact JSON, CDN-cached
            from . import overture
            lat, lon = round(float(qs.get("lat", "x")), 4), round(float(qs.get("lon", "x")), 4)
            if not (18.8 < lat < 19.4 and 72.7 < lon < 73.1):
                raise ApiError(400, "MUMBAI_ONLY")
            body = json.dumps({"buildings": overture.stop_buildings(lat, lon)}, separators=(",", ":")).encode()
            gz = "gzip" in (self.headers.get("Accept-Encoding") or "")
            if gz:
                import gzip as _gz
                body = _gz.compress(body, 6)
            self.send_response(200)
            if gz:
                self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "public, max-age=86400, s-maxage=2592000")
            self.end_headers()
            self.wfile.write(body)
            return
        if seg[0] == "public" and len(seg) == 5 and seg[1] == "ovtile":             # Overture buildings tile (see server/overture.py), CDN-cached for 30 days
            from . import overture
            z, x, y = (int(v) for v in seg[2:5])
            if z != 14 or not (0 <= x < 2 ** z and 0 <= y < 2 ** z):
                raise ApiError(400, "BAD_TILE")
            data = overture.tile(z, x, y)
            gz = "gzip" in (self.headers.get("Accept-Encoding") or "")
            if gz:
                import gzip as _gz
                data = _gz.compress(data, 6)
            self.send_response(200)
            if gz:
                self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
            self.send_header("Content-Type", "application/vnd.mapbox-vector-tile")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "public, max-age=86400, s-maxage=2592000")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(data)
            return
        if seg[0] == "qr":
            return self.send_bytes(qr.svg(qs.get("d", "CompostIQ")[:200], int(qs.get("s", 6))).encode(), "image/svg+xml")
        if seg[0] == "translate" and m == "POST":
            rate_limit("tr:" + ip, 40, 60)
            from . import translate
            b = self.jbody()
            return self.send_json(translate.translate(b.get("lang", "en"), b.get("texts", [])))
        if seg[0] == "selftest":
            return self.send_json(selftest())
        if seg[0] == "b" and len(seg) >= 2:                    # buyer's private link: no account needed
            buyer = q1("SELECT * FROM buyers WHERE token_hash=?", (sha(seg[1]),))
            if not buyer:
                raise ApiError(404, "BAD_LINK", "This buyer link is not valid")
            rate_limit("bl:" + ip, 60, 60)
            sub = seg[2] if len(seg) > 2 else ""
            if sub == "" and m == "GET":
                listings = q("SELECT li.*, l.code lot, l.bag_kg, b.code batch, s.name society, s.area, s.lat, s.lon FROM listings li JOIN lots l ON l.id=li.lot_id "
                             "JOIN batches b ON b.id=li.batch_id JOIN societies s ON s.id=b.society_id WHERE li.status='OPEN' AND li.kg_listed>0.4 ORDER BY li.id DESC")
                for li in listings:
                    li["km"] = round(engine.haversine(buyer["lat"], buyer["lon"], li["lat"], li["lon"]), 1)
                orders = q("SELECT o.*, p.receipt_no, p.status pay_status FROM orders o LEFT JOIN payments p ON p.order_id=o.id AND p.status='VERIFIED' WHERE buyer_id=? ORDER BY o.id DESC", (buyer["id"],))
                return self.send_json({"buyer": {k: buyer[k] for k in ("id", "name", "kind", "area", "lang", "demand_kg_month", "min_grade", "synthetic")},
                                       "listings": listings, "orders": orders})
            if sub == "order" and m == "POST":
                b = self.jbody()
                return self.send_json(ops.place_order(int(b.get("listing_id") or 0), buyer["id"], b.get("kg"), f"buyer:{buyer['id']}", b.get("idem"), ip))
            if sub == "pay" and m == "POST":
                b = self.jbody()
                o = q1("SELECT * FROM orders WHERE id=? AND buyer_id=?", (int(b.get("order_id") or 0), buyer["id"]))
                if not o:
                    raise ApiError(404, "NOT_FOUND")
                r = ops.start_payment(o["id"], b.get("method", "UPI"), f"buyer:{buyer['id']}")
                if not r.get("razorpay_url"):
                    ops.sandbox_checkout(r["payment"]["gateway_order"], "fail" if b.get("simulate") == "fail" else "success")
                return self.send_json(r)
            raise ApiError(404, "NOT_FOUND")
        sub = "/".join(seg[1:])
        if sub == "stats":
            return self.send_json(public_stats())
        if sub == "live":
            unit = q1("SELECT u.*, s.name society, s.area FROM units u JOIN societies s ON s.id=u.society_id WHERE s.pilot=1 LIMIT 1")
            if not unit:
                return self.send_json({"unit": None})
            lr = ops.last_reading(unit["id"], "DRUM")
            b = ops.current_batch(unit["id"], "DRUM")
            series = q("SELECT at, temp_c t, moisture_pct m FROM readings WHERE unit_id=? AND chamber='DRUM' AND at>=? ORDER BY at", (unit["id"], iso(now() - timedelta(hours=36))))
            return self.send_json({"unit": unit["id"], "society": unit["society"], "area": unit["area"], **ops.unit_status(unit), "latest": lr,
                                   "batch": b and {"code": b["code"], "start_kg": b["start_kg"], "age_days": round((now() - parse(b["collected_at"])).total_seconds() / 86400, 1)},
                                   "series": series[::max(1, len(series) // 120)], "minutes_since_stir": ops.minutes_since(unit["id"], "STIR"),
                                   "phase": engine.temp_phase(lr["temp_c"] if lr else None), "moisture_state": engine.moisture_state(lr["moisture_pct"] if lr else None)})
        if sub == "interlock" and m == "POST":           # landing demo: pure engine, nothing touches a device
            b = self.jbody()
            kind = b.get("kind", "SPRAY")
            s = {"online": b.get("online", True), "moisture": b.get("moisture"), "stale_s": b.get("stale_s", 60), "lid_open": b.get("lid_open", 0),
                 "motor_fault": b.get("motor_fault", 0), "minutes_since_stir": b.get("minutes_since_stir", 400), "stirs_today": b.get("stirs_today", 1),
                 "water_today_ml": b.get("water_today_ml", 0), "spray_max_ml": 400, "water_day_max_ml": 1500}
            mass = float(b.get("mass_kg") or 30)
            rec = engine.recommend({"mass_kg": mass, "moisture": b.get("moisture"), "temp": b.get("temp", 55), "stage": "ACTIVE",
                                    "minutes_since_stir": s["minutes_since_stir"], "stir_interval_h": 6})
            return self.send_json({"lock": engine.interlocks(kind, s, b.get("amount")), "recommendations": rec,
                                   "water_ml": engine.water_needed_ml(mass, b.get("moisture") or 50), "dry_kg": engine.dry_material_kg(mass, b.get("moisture") or 50)})
        if sub == "maturity" and m == "POST":
            b = self.jbody()
            return self.send_json(engine.maturity({k: b.get(k) for k in ("age_days", "hours_ge_45", "hours_ge_55_run", "temp_recent_mean", "temp_recent_sd", "ambient",
                                                                         "moist_recent_mean", "mass_loss_ratio", "reheated_after_stir")}))
        if sub == "note" and m == "POST":
            return self.send_json(engine.parse_note(self.jbody().get("text", "")))
        if sub.startswith("batch/"):
            code = sub.split("/", 1)[1].upper()
            b = q1("SELECT * FROM batches WHERE code=?", (code,))
            if not b:
                raise ApiError(404, "NOT_FOUND", "No batch with that code")
            d = ops.batch_detail(b["id"])
            safe_events = [{k: e[k] for k in ("at", "kind", "detail")} for e in d["events"]]
            return self.send_json({"batch": {k: b[k] for k in ("code", "stage", "stage_at", "start_kg", "final_kg", "grade", "collected_at", "intake_closed_at", "waste_types",
                                                               "approved_at", "synthetic", "predicted_kg", "predicted_lo", "predicted_hi")},
                                   "society": {k: d["society"][k] for k in ("name", "area", "lat", "lon")}, "computed": {"maturity": d["computed"]["maturity"], "prediction": d["computed"]["prediction"]},
                                   "readings": [{k: r[k] for k in ("at", "chamber", "temp_c", "moisture_pct", "weight_kg")} for r in d["readings"][::2]],
                                   "events": safe_events[:250], "inspections": [{k: i[k] for k in ("at", "result", "grade", "checks", "lab_report")} for i in d["inspections"]],
                                   "approval": d["approval_check"], "stirs": d["stirs"], "intake_kg_by_wing": _by_wing(d["intakes"]),
                                   "audit": verify_audit(q("SELECT * FROM audit ORDER BY id"))})
        if sub == "network":               # the live map: every unit's latest reading, the last minutes of activity, delivery runs
            units = q("SELECT u.*, s.name society, s.area, s.lat, s.lon, s.pilot FROM units u JOIN societies s ON s.id=u.society_id ORDER BY s.pilot DESC, u.id")
            since, day0 = iso(now() - timedelta(minutes=20)), iso(ops.today_start())
            out = []
            for un in units:
                lr = ops.last_reading(un["id"], "DRUM") or {}
                out.append({"id": un["id"], "society": un["society"], "area": un["area"], "lat": un["lat"], "lon": un["lon"], "pilot": un["pilot"], **ops.unit_status(un),
                            "temp": lr.get("temp_c"), "moist": lr.get("moisture_pct"), "kg": lr.get("weight_kg"), "at": lr.get("at"),
                            "phase": engine.temp_phase(lr.get("temp_c")), "lid_open": un["lid_open"],
                            "kg_today": round(scalar("SELECT COALESCE(SUM(accepted_kg),0) FROM intakes WHERE unit_id=? AND at>=?", (un["id"], day0)) or 0, 1)})
            ev = q("SELECT unit_id unit, at, 'INTAKE' kind, accepted_kg kg, wing FROM intakes WHERE at>=? UNION ALL "
                   "SELECT unit_id unit, requested_at at, kind, amount kg, status wing FROM actions WHERE requested_at>=? ORDER BY at DESC LIMIT 40", (since, since))
            runs = q("SELECT o.code, o.kg, o.status, bu.name buyer, bu.lat blat, bu.lon blon, s.name society, s.lat slat, s.lon slon FROM orders o "
                     "JOIN buyers bu ON bu.id=o.buyer_id JOIN lots l ON l.id=o.lot_id JOIN batches b ON b.id=l.batch_id JOIN societies s ON s.id=b.society_id "
                     "WHERE o.status IN ('PAID','DISPATCHED','CONFIRMED','DELIVERED') ORDER BY o.id DESC LIMIT 8")
            return self.send_json({"server_time": iso(now()), "units": out, "events": ev, "runs": runs,
                                   "buyers": q("SELECT id, name, kind, area, lat, lon FROM buyers")})
        if sub == "story":
            socs = q("SELECT id, name, area, lat, lon, pilot FROM societies")
            for s in socs:
                s["processed_kg"] = round(scalar("SELECT COALESCE(SUM(i.accepted_kg),0) FROM intakes i JOIN batches b ON b.id=i.batch_id WHERE b.society_id=?", (s["id"],)) or 0, 1)
            pb = q1("SELECT * FROM batches b JOIN societies s ON s.id=b.society_id WHERE s.pilot=1 AND b.stage='HARVESTED' ORDER BY b.id DESC LIMIT 1")
            orders = q("SELECT o.code, o.kg, bu.name, bu.lat, bu.lon, bu.area FROM orders o JOIN buyers bu ON bu.id=o.buyer_id ORDER BY o.id DESC LIMIT 12")
            return self.send_json({"societies": socs, "buyers": q("SELECT id, name, kind, area, lat, lon FROM buyers"), "orders": orders,
                                   "batch": pb and {"code": pb["code"], "start_kg": pb["start_kg"], "final_kg": pb["final_kg"]}, "impact": ops.impact_numbers()})
        raise ApiError(404, "NOT_FOUND")

    # -- auth --
    def auth(self, m, seg, qs, u, ip):
        p = "/".join(seg)
        if p == "me":
            return self.send_json({"user": user_public(u) if u else None})
        if p == "logout":
            return self.send_json({"ok": True}, headers=self.cookie("", clear=True))
        if p == "login" and m == "POST":
            rate_limit("login:" + ip, 12, 60)
            b = self.jbody()
            usr = q1("SELECT * FROM users WHERE email=?", (b.get("email", "").lower().strip(),))
            if not usr or not check_password(b.get("password", ""), usr["pwd_hash"], usr["salt"]):
                with tx() as c:
                    audit(c, b.get("email", "?"), "-", "LOGIN_FAILED", "user", b.get("email", "?"), {}, ip)
                raise ApiError(401, "BAD_CREDENTIALS", "Email or password is wrong")
            tok = make_session(usr["id"])
            with tx() as c:
                audit(c, usr["email"], usr["role"], "LOGIN", "user", usr["email"], {}, ip)
            return self.send_json({"user": user_public(usr), "token": tok, "new": False}, headers=self.cookie(tok))
        if p == "signup" and m == "POST":
            rate_limit("signup:" + ip, 6, 60)
            b = self.jbody()
            email = b.get("email", "").lower().strip()
            if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email) or len(b.get("password", "")) < 8:
                raise ApiError(400, "INVALID", "Valid email and a password of 8+ characters needed")
            if q1("SELECT 1 FROM users WHERE email=?", (email,)):
                raise ApiError(409, "EXISTS", "Account exists - sign in instead")
            role = b.get("role", "SOCIETY_ADMIN") if C.DEMO_MODE else "OPERATOR"
            if role not in ROLES or role == "PLATFORM_ADMIN":
                role = "SOCIETY_ADMIN"
            h, s = hash_password(b["password"])
            with tx() as c:
                c.execute("INSERT INTO users(email,name,role,pwd_hash,salt,society_id,buyer_id,created_at) VALUES(?,?,?,?,?,?,?,?)",
                          (email, b.get("name") or email.split("@")[0], role, h, s, "S01" if role != "BUYER" else None, "B01" if role == "BUYER" else None, iso()))
                audit(c, email, role, "SIGNUP", "user", email, {"role": role, "demo_self_assigned": C.DEMO_MODE}, ip)
            usr = q1("SELECT * FROM users WHERE email=?", (email,))
            tok = make_session(usr["id"])
            return self.send_json({"user": user_public(usr), "token": tok, "new": True}, headers=self.cookie(tok))
        if p == "forgot" and m == "POST":
            email = self.jbody().get("email", "").lower().strip()
            demo_code = None
            if q1("SELECT 1 FROM users WHERE email=?", (email,)):
                code = issue_code("reset", email)
                res = integrations.send_email(email, "CompostIQ password reset code", f"Your CompostIQ reset code is {code}. It expires in 10 minutes.")
                if res.get("status") != "SENT":
                    demo_code = code
            return self.send_json({"ok": True, "message": "If that account exists, a 6-digit code is on its way (10 min, single use).",
                                   "demo_code": demo_code, "delivery": integrations.email_status()})
        if p == "reset" and m == "POST":
            b = self.jbody()
            email = b.get("email", "").lower().strip()
            check_code("reset", email, b.get("code", ""))
            if len(b.get("password", "")) < 8:
                raise ApiError(400, "WEAK", "Password needs 8+ characters")
            h, s = hash_password(b["password"])
            with tx() as c:
                c.execute("UPDATE users SET pwd_hash=?, salt=? WHERE email=?", (h, s, email))
                c.execute("DELETE FROM sessions WHERE user_id=(SELECT id FROM users WHERE email=?)", (email,))
                audit(c, email, "-", "PASSWORD_RESET", "user", email, {}, ip)
            return self.send_json({"ok": True})
        if p == "phone/start" and m == "POST":
            phone = "".join(ch for ch in self.jbody().get("phone", "") if ch.isdigit())[-10:]
            if len(phone) != 10:
                raise ApiError(400, "INVALID", "Enter a 10-digit mobile number")
            code = issue_code("phone", phone)
            res = integrations.send_twilio("+91" + phone, f"Your CompostIQ sign-in code is {code} (10 min).")
            return self.send_json({"ok": True, "demo_code": code if res.get("status") != "SENT" else None, "delivery": integrations.twilio_status()})
        if p == "phone/verify" and m == "POST":
            b = self.jbody()
            phone = "".join(ch for ch in b.get("phone", "") if ch.isdigit())[-10:]
            check_code("phone", phone, b.get("code", ""))
            usr = q1("SELECT * FROM users WHERE phone=?", (phone,))
            new = False
            if not usr:
                with tx() as c:
                    c.execute("INSERT INTO users(phone,name,role,provider,society_id,created_at) VALUES(?,?,?,?,?,?)",
                              (phone, b.get("name") or f"Operator {phone[-4:]}", "OPERATOR", "phone", "S01", iso()))
                    audit(c, mask_phone(phone), "OPERATOR", "SIGNUP", "user", mask_phone(phone), {"provider": "phone"}, ip)
                usr, new = q1("SELECT * FROM users WHERE phone=?", (phone,)), True
            tok = make_session(usr["id"])
            return self.send_json({"user": user_public(usr), "token": tok, "new": new}, headers=self.cookie(tok))
        if p == "google" and m == "POST":
            if not C.GOOGLE_CLIENT_ID:
                raise ApiError(501, "NOT_CONFIGURED", "Google sign-in needs GOOGLE_CLIENT_ID in .env")
            info = integrations.google_verify(self.jbody().get("credential", ""))
            usr, new = upsert_social(info["email"], info["name"], "google")
            tok = make_session(usr["id"])
            return self.send_json({"user": user_public(usr), "token": tok, "new": new}, headers=self.cookie(tok))
        if len(seg) == 3 and seg[0] == "oauth":
            prov = seg[1]
            if not integrations.oauth_providers().get(prov):
                raise ApiError(501, "NOT_CONFIGURED", f"{prov} sign-in needs client keys in .env")
            if seg[2] == "start":
                state = new_token(12)
                return self.redirect(integrations.oauth_authorize_url(prov, state), {"Set-Cookie": f"compostiq_oauth={state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600"})
            if seg[2] == "callback":
                st = next((x.strip()[12:] for x in (self.headers.get("Cookie") or "").split(";") if x.strip().startswith("compostiq_oauth=")), None)
                if not st or not secrets.compare_digest(st, qs.get("state", "")):
                    raise ApiError(400, "STATE_MISMATCH", "OAuth state check failed")
                info = integrations.oauth_exchange(prov, qs.get("code", ""))
                if not info.get("email"):
                    raise ApiError(400, "NO_EMAIL", "Provider did not share a verified email")
                usr, new = upsert_social(info["email"], info["name"], prov)
                tok = make_session(usr["id"])
                return self.redirect("/app.html" + ("?tour=1" if new else ""), self.cookie(tok))
        if p == "tour-seen" and m == "POST":
            need(u)
            with tx() as c:
                c.execute("UPDATE users SET tour_seen=1 WHERE id=?", (u["id"],))
            return self.send_json({"ok": True})
        raise ApiError(404, "NOT_FOUND")

    def stream(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        qu = bus.subscribe()
        try:
            self.wfile.write(b"retry: 3000\n\n")
            self.wfile.flush()
            while True:
                try:
                    msg = qu.get(timeout=15)
                    self.wfile.write(f"data: {msg}\n\n".encode())
                except Exception:
                    self.wfile.write(b": ping\n\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            bus.unsubscribe(qu)


def _by_wing(intakes):
    out = {}
    for i in intakes:
        out[i["wing"] or "?"] = round(out.get(i["wing"] or "?", 0) + (i["accepted_kg"] or 0), 1)
    return out


def public_stats():
    imp = ops.impact_numbers()
    return {"demo": bool(get_setting("demo", False)), "societies": scalar("SELECT COUNT(*) FROM societies"), "units": scalar("SELECT COUNT(*) FROM units"),
            "batches": scalar("SELECT COUNT(*) FROM batches"), "readings": scalar("SELECT COUNT(*) FROM readings"),
            "audit_blocks": scalar("SELECT COUNT(*) FROM audit"), "processed_kg": imp["measured"]["waste_processed_kg"],
            "produced_kg": imp["measured"]["compost_produced_kg"], "co2e_kg": imp["estimates"]["co2e_avoided_kg"],
            "real_units": scalar("SELECT COUNT(*) FROM units WHERE last_real IS NOT NULL")}


def selftest():
    checks = []

    def ck(name, fn):
        t = time.time()
        try:
            v = fn()
            checks.append({"check": name, "ok": True, "detail": v, "ms": round((time.time() - t) * 1000)})
        except Exception as e:
            checks.append({"check": name, "ok": False, "detail": f"{type(e).__name__}: {e}", "ms": round((time.time() - t) * 1000)})
    ck("database", lambda: f"{scalar('SELECT COUNT(*) FROM readings')} readings")
    ck("audit chain", lambda: verify_audit(q("SELECT * FROM audit ORDER BY id")))
    ck("rules engine", lambda: f"v{engine.RULES_VERSION}: water for 30 kg at 38% = {engine.water_needed_ml(30, 38)} ml")
    ck("simulator / jobs", lambda: jobs.STATS)
    ck("device ingest (HTTP + HMAC)", lambda: "always on: POST /api/device/readings")
    ck("MQTT bridge", lambda: mqtt.STATUS)
    ck("email (SMTP)", lambda: integrations.email_status())
    ck("AI phrasing", lambda: integrations.llm_status())
    ck("payments", lambda: "razorpay test keys" if integrations.razorpay_enabled() else "signed sandbox gateway (no keys)")
    ck("QR encoder", lambda: f"{len(qr.encode('MT-0001'))}x{len(qr.encode('MT-0001'))} modules")
    ck("photos cached", lambda: f"{len(_credits())} of {len(PHOTOS)}")
    return {"ok": all(c["ok"] for c in checks), "uptime_s": round(time.time() - STARTED), "checks": checks, "version": "1.0.0"}
