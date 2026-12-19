"""Real-world connections. Every one degrades gracefully: missing key / no internet -> clear state, never a crash.
  - India Post PIN lookup (keyless)          api.postalpincode.in
  - Open-Meteo live weather for field teams (keyless)
  - Email via SMTP (Gmail app password)       real receipts / reset codes / nudges (demo: only to COMPOSTIQ_TEST_EMAIL)
  - Twilio SMS / WhatsApp (optional keys)     else SANDBOX-labelled delivery
  - Razorpay payment links (optional test keys) else the built-in signed sandbox gateway
  - Gemini / Groq for VERMI's phrasing (optional) - numbers always come from the engine
  - Google / GitHub / Microsoft sign-in (optional client keys)"""
import base64
import json
import smtplib
import ssl
import urllib.parse
import urllib.request
from email.mime.text import MIMEText

from . import config as C

UA = {"User-Agent": "CompostIQ/1.0 (hackathon prototype; team Table For Two)"}


def http_json(url, data=None, headers=None, timeout=6, method=None):
    h = dict(UA)
    h.update(headers or {})
    body = None
    if data is not None:
        if isinstance(data, (dict, list)) and h.get("Content-Type", "application/json") == "application/json":
            body = json.dumps(data).encode()
            h["Content-Type"] = "application/json"
        else:
            body = urllib.parse.urlencode(data).encode() if isinstance(data, dict) else data
            h.setdefault("Content-Type", "application/x-www-form-urlencoded")
    req = urllib.request.Request(url, data=body, headers=h, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())


# ---------- India Post PIN code ----------
def pincode_lookup(pin):
    from . import geo
    return geo.resolve_pin(pin)


# ---------- Open-Meteo weather ----------
WMO = {0: "Clear", 1: "Mainly clear", 2: "Partly cloudy", 3: "Overcast", 45: "Fog", 48: "Fog", 51: "Drizzle", 53: "Drizzle",
       55: "Drizzle", 61: "Rain", 63: "Rain", 65: "Heavy rain", 80: "Showers", 81: "Showers", 82: "Violent showers",
       95: "Thunderstorm", 96: "Thunderstorm", 99: "Thunderstorm"}


def weather(points):
    """points = [(name, lat, lon)]; one batched call."""
    if not points:
        return []
    lat = ",".join(f"{p[1]:.3f}" for p in points)
    lon = ",".join(f"{p[2]:.3f}" for p in points)
    try:
        data = http_json("https://api.open-meteo.com/v1/forecast?latitude=" + lat + "&longitude=" + lon +
                         "&current=temperature_2m,precipitation,weather_code,wind_speed_10m&timezone=Asia%2FKolkata", timeout=6)
        if isinstance(data, dict):
            data = [data]
        out = []
        for p, d in zip(points, data):
            cur = d.get("current", {})
            code = cur.get("weather_code", 0)
            rainy = code >= 51 or (cur.get("precipitation") or 0) > 0.5
            out.append({"city": p[0], "temp": cur.get("temperature_2m"), "precip": cur.get("precipitation"),
                        "wind": cur.get("wind_speed_10m"), "desc": WMO.get(code, "Weather"), "rain": rainy,
                        "advice": "Rain: plan covered/short visits, expect delays" if rainy else "Clear for field visits"})
        return out
    except Exception as e:
        return [{"city": p[0], "error": f"offline: {type(e).__name__}"} for p in points]


# ---------- Email (SMTP) ----------
def email_status():
    return "live" if C.SMTP_USER and C.SMTP_PASS else "not configured"


def send_email(to, subject, body):
    if not (C.SMTP_USER and C.SMTP_PASS):
        return {"ok": False, "status": "SANDBOX", "reason": "SMTP not configured (.env SMTP_USER / SMTP_PASS)"}
    if C.DEMO_MODE and C.DEMO_TEST_RECIPIENT_EMAIL and to != C.DEMO_TEST_RECIPIENT_EMAIL:
        to = C.DEMO_TEST_RECIPIENT_EMAIL  # demo safety: never message real borrowers
    try:
        msg = MIMEText(body, "plain", "utf-8")
        msg["Subject"], msg["From"], msg["To"] = subject, C.SMTP_USER, to
        msg["List-Unsubscribe"] = f"<{C.PUBLIC_URL}/api/optout>"
        with smtplib.SMTP(C.SMTP_HOST, C.SMTP_PORT, timeout=10) as s:
            s.starttls(context=ssl.create_default_context())
            s.login(C.SMTP_USER, C.SMTP_PASS)
            s.sendmail(C.SMTP_USER, [to], msg.as_string())
        return {"ok": True, "status": "SENT", "provider": "smtp", "to": to}
    except Exception as e:
        return {"ok": False, "status": "FAILED", "reason": f"{type(e).__name__}: {e}"[:200]}


# ---------- Twilio SMS / WhatsApp ----------
def twilio_status():
    return "live" if C.TWILIO_SID and C.TWILIO_TOKEN and C.TWILIO_FROM else "sandbox"


def send_twilio(to, body, whatsapp=False):
    frm = C.TWILIO_WA_FROM if whatsapp else C.TWILIO_FROM
    if not (C.TWILIO_SID and C.TWILIO_TOKEN and frm):
        return {"ok": True, "status": "SANDBOX", "provider": "sandbox"}
    if C.DEMO_MODE:
        if not C.DEMO_TEST_RECIPIENT_PHONE:
            return {"ok": True, "status": "SANDBOX", "provider": "sandbox", "reason": "demo mode: set COMPOSTIQ_TEST_PHONE for a real test send"}
        to = C.DEMO_TEST_RECIPIENT_PHONE
    try:
        auth = base64.b64encode(f"{C.TWILIO_SID}:{C.TWILIO_TOKEN}".encode()).decode()
        data = {"To": ("whatsapp:" if whatsapp else "") + to, "From": frm, "Body": body}
        r = http_json(f"https://api.twilio.com/2010-04-01/Accounts/{C.TWILIO_SID}/Messages.json", data=data,
                      headers={"Authorization": "Basic " + auth, "Content-Type": "application/x-www-form-urlencoded"}, timeout=8)
        return {"ok": True, "status": "SENT", "provider": "twilio", "ref": r.get("sid")}
    except Exception as e:
        return {"ok": False, "status": "FAILED", "reason": f"{type(e).__name__}"}


# ---------- Razorpay (optional test mode) ----------
def razorpay_enabled():
    return bool(C.RAZORPAY_KEY_ID and C.RAZORPAY_KEY_SECRET)


def razorpay_link(amount_rs, reference, description, callback):
    auth = base64.b64encode(f"{C.RAZORPAY_KEY_ID}:{C.RAZORPAY_KEY_SECRET}".encode()).decode()
    body = {"amount": int(round(amount_rs * 100)), "currency": "INR", "reference_id": reference, "description": description,
            "callback_url": callback, "callback_method": "get", "reminder_enable": False}
    return http_json("https://api.razorpay.com/v1/payment_links", data=body,
                     headers={"Authorization": "Basic " + auth, "Content-Type": "application/json"}, timeout=8)


# ---------- LLM (phrasing only) ----------
def llm_status():
    return "gemini" if C.GEMINI_API_KEY else "groq" if C.GROQ_API_KEY else "rules-only"


def llm_rephrase(facts_text, question, lang_name):
    prompt = (f"You are VERMI, the friendly earthworm robot of CompostIQ, a housing-society compost platform in India. Answer the user's question in {lang_name} "
              f"in at most 5 short lines, using ONLY these facts. Copy every number exactly as written. Never invent numbers, names "
              f"or promises. Never claim compost is ready or certified unless the facts say so; estimates stay estimates.\nFACTS:\n{facts_text}\nQUESTION: {question}")
    try:
        if C.GEMINI_API_KEY:
            r = http_json("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=" + C.GEMINI_API_KEY,
                          data={"contents": [{"parts": [{"text": prompt}]}], "generationConfig": {"temperature": 0.1}}, timeout=12)
            return r["candidates"][0]["content"]["parts"][0]["text"].strip(), "gemini"
        if C.GROQ_API_KEY:
            r = http_json("https://api.groq.com/openai/v1/chat/completions",
                          data={"model": "llama-3.1-8b-instant", "temperature": 0.1, "messages": [{"role": "user", "content": prompt}]},
                          headers={"Authorization": "Bearer " + C.GROQ_API_KEY}, timeout=12)
            return r["choices"][0]["message"]["content"].strip(), "groq"
    except Exception:
        return None, "error"
    return None, "rules-only"


def llm_rephrase_raw(prompt):
    try:
        if C.GEMINI_API_KEY:
            r = http_json("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=" + C.GEMINI_API_KEY,
                          data={"contents": [{"parts": [{"text": prompt}]}], "generationConfig": {"temperature": 0}}, timeout=20)
            return r["candidates"][0]["content"]["parts"][0]["text"].strip(), "gemini"
        if C.GROQ_API_KEY:
            r = http_json("https://api.groq.com/openai/v1/chat/completions",
                          data={"model": "llama-3.1-8b-instant", "temperature": 0, "messages": [{"role": "user", "content": prompt}]},
                          headers={"Authorization": "Bearer " + C.GROQ_API_KEY}, timeout=20)
            return r["choices"][0]["message"]["content"].strip(), "groq"
    except Exception:
        return None, "error"
    return None, None


# ---------- Sign-in providers ----------
def google_verify(id_token):
    d = http_json("https://oauth2.googleapis.com/tokeninfo?id_token=" + urllib.parse.quote(id_token), timeout=6)
    if d.get("aud") != C.GOOGLE_CLIENT_ID or d.get("email_verified") not in ("true", True):
        raise ValueError("token audience/email not valid")
    return {"email": d["email"], "name": d.get("name") or d["email"].split("@")[0]}


def oauth_providers():
    return {"google": bool(C.GOOGLE_CLIENT_ID), "github": bool(C.GITHUB_CLIENT_ID and C.GITHUB_CLIENT_SECRET),
            "microsoft": bool(C.MS_CLIENT_ID and C.MS_CLIENT_SECRET), "apple": False}


def oauth_authorize_url(provider, state):
    cb = f"{C.PUBLIC_URL}/api/auth/oauth/{provider}/callback"
    if provider == "github":
        return "https://github.com/login/oauth/authorize?" + urllib.parse.urlencode(
            {"client_id": C.GITHUB_CLIENT_ID, "redirect_uri": cb, "scope": "read:user user:email", "state": state})
    if provider == "microsoft":
        return "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?" + urllib.parse.urlencode(
            {"client_id": C.MS_CLIENT_ID, "redirect_uri": cb, "response_type": "code", "scope": "openid email profile User.Read", "state": state})
    raise ValueError("provider not configured")


def oauth_exchange(provider, code):
    cb = f"{C.PUBLIC_URL}/api/auth/oauth/{provider}/callback"
    if provider == "github":
        tok = http_json("https://github.com/login/oauth/access_token",
                        data={"client_id": C.GITHUB_CLIENT_ID, "client_secret": C.GITHUB_CLIENT_SECRET, "code": code, "redirect_uri": cb},
                        headers={"Accept": "application/json", "Content-Type": "application/x-www-form-urlencoded"})
        h = {"Authorization": "Bearer " + tok["access_token"], "Accept": "application/json"}
        u = http_json("https://api.github.com/user", headers=h)
        email = u.get("email")
        if not email:
            em = http_json("https://api.github.com/user/emails", headers=h)
            email = next((e["email"] for e in em if e.get("primary") and e.get("verified")), None)
        return {"email": email, "name": u.get("name") or u.get("login")}
    if provider == "microsoft":
        tok = http_json("https://login.microsoftonline.com/common/oauth2/v2.0/token",
                        data={"client_id": C.MS_CLIENT_ID, "client_secret": C.MS_CLIENT_SECRET, "code": code, "redirect_uri": cb,
                              "grant_type": "authorization_code", "scope": "openid email profile User.Read"},
                        headers={"Content-Type": "application/x-www-form-urlencoded"})
        u = http_json("https://graph.microsoft.com/v1.0/me", headers={"Authorization": "Bearer " + tok["access_token"]})
        return {"email": u.get("mail") or u.get("userPrincipalName"), "name": u.get("displayName")}
    raise ValueError("provider not configured")
