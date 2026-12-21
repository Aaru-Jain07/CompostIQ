"""Configuration: reads .env (KEY=VALUE) once; every key is optional.
A missing key never breaks the app - each integration shows a clear 'not configured' state instead."""
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "web")
DATA = os.path.join(ROOT, "data")
# Serverless (Vercel): read-only code folder, short-lived instances. Writable files go to /tmp, background loops become
# request-driven "catch-up" ticks, live updates fall back to polling, sessions are signed tokens any instance can verify.
SERVERLESS = bool(os.environ.get("VERCEL") or os.environ.get("COMPOSTIQ_SERVERLESS"))
RW = "/tmp/compostiq" if SERVERLESS else DATA
if SERVERLESS:
    os.makedirs(RW, exist_ok=True)
    os.environ.setdefault("COMPOSTIQ_DB", os.path.join(RW, "compostiq.db"))


def _load_env():
    path = os.path.join(ROOT, ".env")
    if not os.path.exists(path):
        return
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


_load_env()


def env(key, default=""):
    return os.environ.get(key, default)


PORT = int(env("PORT", "8000"))
HOST = env("HOST", "127.0.0.1")
PUBLIC_URL = env("PUBLIC_URL") or env("RENDER_EXTERNAL_URL") or (("https://" + (env("VERCEL_PROJECT_PRODUCTION_URL") or env("VERCEL_URL"))) if (env("VERCEL_PROJECT_PRODUCTION_URL") or env("VERCEL_URL")) else f"http://localhost:{PORT}")
DEMO_MODE = env("COMPOSTIQ_DEMO_MODE", "1") == "1"
SIM_ENABLED = env("COMPOSTIQ_SIMULATOR", "1") == "1"        # in-process simulated units (labelled SIM); a real ESP32 always wins for its unit

# Payment gateway: built-in signed sandbox unless Razorpay test keys are present
GATEWAY_WEBHOOK_SECRET = env("COMPOSTIQ_GATEWAY_WEBHOOK_SECRET", "compostiq_sandbox_whsec_change_me")
RAZORPAY_KEY_ID = env("RAZORPAY_KEY_ID")
RAZORPAY_KEY_SECRET = env("RAZORPAY_KEY_SECRET")
RAZORPAY_WEBHOOK_SECRET = env("RAZORPAY_WEBHOOK_SECRET")
UPI_VPA = env("COMPOSTIQ_UPI_VPA", "compostiq.demo@upi")

# Messaging (alerts, codes, receipts)
SMTP_HOST = env("SMTP_HOST", "smtp.gmail.com")
SMTP_PORT = int(env("SMTP_PORT", "587"))
SMTP_USER = env("SMTP_USER")
SMTP_PASS = env("SMTP_PASS")
TWILIO_SID = env("TWILIO_ACCOUNT_SID")
TWILIO_TOKEN = env("TWILIO_AUTH_TOKEN")
TWILIO_FROM = env("TWILIO_FROM")
TWILIO_WA_FROM = env("TWILIO_WHATSAPP_FROM")
DEMO_TEST_RECIPIENT_EMAIL = env("COMPOSTIQ_TEST_EMAIL")   # in demo mode real alert emails only ever go here
DEMO_TEST_RECIPIENT_PHONE = env("COMPOSTIQ_TEST_PHONE")

# IoT: optional MQTT bridge (the ESP32 can also post signed HTTP - always on)
MQTT_HOST = env("MQTT_HOST")          # e.g. test.mosquitto.org or your broker
MQTT_PORT = int(env("MQTT_PORT", "1883"))
MQTT_USER = env("MQTT_USER")
MQTT_PASS = env("MQTT_PASS")
MQTT_PREFIX = env("MQTT_PREFIX", "compostiq")

# AI (phrasing / second opinion only - the rules engine decides)
GEMINI_API_KEY = env("GEMINI_API_KEY")
GROQ_API_KEY = env("GROQ_API_KEY")

# Real 3D city for the ad: Google Photorealistic 3D Tiles (Map Tiles API). The key stays here; the browser fetches tiles
# through /v1/3dtiles/* on this server, which adds the key. Unset -> the ad uses the free satellite + OSM-buildings map.
GOOGLE_MAPS_API_KEY = env("GOOGLE_MAPS_API_KEY")

# Sign-in providers
GOOGLE_CLIENT_ID = env("GOOGLE_CLIENT_ID")
GITHUB_CLIENT_ID = env("GITHUB_CLIENT_ID")
GITHUB_CLIENT_SECRET = env("GITHUB_CLIENT_SECRET")
MS_CLIENT_ID = env("MICROSOFT_CLIENT_ID")
MS_CLIENT_SECRET = env("MICROSOFT_CLIENT_SECRET")

# Data retention: raw readings older than this are rolled up to hourly averages (the batch trail keeps the summary)
RETAIN_RAW_DAYS = int(env("COMPOSTIQ_RETAIN_RAW_DAYS", "120"))
