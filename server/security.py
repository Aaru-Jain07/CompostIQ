"""Passwords, tokens, PII encryption + masking, append-only hash-chained audit.

PII encryption: stdlib has no AES, so this uses HMAC-SHA256 as a PRF in counter mode
(keystream) + encrypt-then-MAC (HMAC tag, constant-time compare). Honest note:
production should use AES-256-GCM with keys in a KMS/HSM. Keys never leave the server."""
import base64
import hashlib
import hmac
import json
import os
import secrets
from datetime import datetime, timedelta, timezone

from .config import RW as DATA, env

IST = timezone(timedelta(hours=5, minutes=30))  # India has no DST: fixed offset works on every OS


def now():
    return datetime.now(IST)


def iso(dt=None):
    return (dt or now()).isoformat(timespec="seconds")


def parse(s):
    return datetime.fromisoformat(s)


# ---------- passwords / tokens ----------
def hash_password(pw, salt=None):
    salt = salt or secrets.token_hex(16)
    h = hashlib.pbkdf2_hmac("sha256", pw.encode(), bytes.fromhex(salt), 200_000).hex()
    return h, salt


def check_password(pw, h, salt):
    if not h or not salt:
        return False
    return hmac.compare_digest(hash_password(pw, salt)[0], h)


def new_token(n=32):
    return secrets.token_urlsafe(n)


def sha(s):
    return hashlib.sha256(s.encode()).hexdigest()


# ---------- PII encryption ----------
def _keys():
    k = env("COMPOSTIQ_DATA_KEY")
    if not k:
        path = os.path.join(DATA, ".datakey")
        if os.path.exists(path):
            k = open(path).read().strip()
        else:
            os.makedirs(DATA, exist_ok=True)
            k = secrets.token_hex(32)
            with open(path, "w") as f:
                f.write(k)
    raw = bytes.fromhex(k) if len(k) == 64 else hashlib.sha256(k.encode()).digest()
    return (hmac.new(raw, b"enc", hashlib.sha256).digest(), hmac.new(raw, b"mac", hashlib.sha256).digest())


_KE, _KM = None, None


def _k():
    global _KE, _KM
    if _KE is None:
        _KE, _KM = _keys()
    return _KE, _KM


def enc(text):
    if text is None:
        return None
    ke, km = _k()
    data = text.encode()
    nonce = secrets.token_bytes(16)
    stream = b""
    ctr = 0
    while len(stream) < len(data):
        stream += hmac.new(ke, nonce + ctr.to_bytes(8, "big"), hashlib.sha256).digest()
        ctr += 1
    ct = bytes(a ^ b for a, b in zip(data, stream))
    tag = hmac.new(km, nonce + ct, hashlib.sha256).digest()[:16]
    return "v1." + base64.urlsafe_b64encode(nonce + ct + tag).decode()


def dec(blob):
    if not blob:
        return None
    ke, km = _k()
    raw = base64.urlsafe_b64decode(blob[3:].encode())
    nonce, ct, tag = raw[:16], raw[16:-16], raw[-16:]
    if not hmac.compare_digest(hmac.new(km, nonce + ct, hashlib.sha256).digest()[:16], tag):
        raise ValueError("PII_TAMPERED")
    stream = b""
    ctr = 0
    while len(stream) < len(ct):
        stream += hmac.new(ke, nonce + ctr.to_bytes(8, "big"), hashlib.sha256).digest()
        ctr += 1
    return bytes(a ^ b for a, b in zip(ct, stream)).decode()


# ---------- masking ----------
def mask_phone(p):
    d = "".join(ch for ch in (p or "") if ch.isdigit())[-10:]
    return f"+91 {d[:2]}xxxx{d[-4:]}" if len(d) == 10 else "+91 xxxxxxxxxx"


def mask_name(n, level="initials"):
    parts = (n or "").split()
    if level == "full":
        return n
    if level == "partial":
        return " ".join([parts[0]] + [p[0] + "." for p in parts[1:]]) if parts else ""
    return " ".join(p[0] + "*" * (len(p) - 1) for p in parts)


def mask_email(e):
    if not e or "@" not in e:
        return ""
    u, d = e.split("@", 1)
    return u[:2] + "***@" + d


def account_hash(acct, portfolio):
    norm = "".join(ch for ch in acct.upper() if ch.isalnum())
    return hashlib.sha256(f"{portfolio}|{norm}".encode()).hexdigest()


# ---------- audit chain ----------
def audit(c, actor, role, action, entity, entity_id, detail=None, ip=""):
    prev = c.execute("SELECT hash FROM audit ORDER BY id DESC LIMIT 1").fetchone()
    prev_hash = prev[0] if prev else "0" * 64
    at = iso()
    body = json.dumps({"at": at, "actor": actor, "role": role, "action": action, "entity": entity,
                       "entity_id": str(entity_id), "detail": detail or {}}, sort_keys=True, ensure_ascii=False)
    h = hashlib.sha256((prev_hash + body).encode()).hexdigest()
    c.execute("INSERT INTO audit(at,actor,role,action,entity,entity_id,detail,ip,prev_hash,hash) VALUES(?,?,?,?,?,?,?,?,?,?)",
              (at, actor, role, action, entity, str(entity_id), json.dumps(detail or {}, ensure_ascii=False), ip, prev_hash, h))
    return h


def verify_audit(rows):
    prev = "0" * 64
    for r in rows:
        body = json.dumps({"at": r["at"], "actor": r["actor"], "role": r["role"], "action": r["action"],
                           "entity": r["entity"], "entity_id": r["entity_id"], "detail": json.loads(r["detail"] or "{}")},
                          sort_keys=True, ensure_ascii=False)
        h = hashlib.sha256((prev + body).encode()).hexdigest()
        if r["prev_hash"] != prev or r["hash"] != h:
            return {"ok": False, "broken_at": r["id"]}
        prev = h
    return {"ok": True, "blocks": len(rows), "head": prev}
