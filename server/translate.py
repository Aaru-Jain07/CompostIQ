"""Whole-page translation for every visible string the hand-written dictionary does not cover.
Order: SQLite cache -> LLM (Gemini/Groq, if a key is set) -> Google's public translate endpoint (keyless).
Results are cached forever, so each phrase is fetched once per language. Numbers, codes and amounts are skipped by the client."""
import hashlib, json, re, urllib.parse, urllib.request

from . import config as C
from .db import tx, q

NAMES = {"hi": "Hindi", "mr": "Marathi", "bn": "Bengali", "te": "Telugu", "ta": "Tamil", "gu": "Gujarati", "ur": "Urdu", "kn": "Kannada",
         "or": "Odia", "ml": "Malayalam", "pa": "Punjabi", "as": "Assamese"}


def _init():
    with tx() as c:
        c.execute("CREATE TABLE IF NOT EXISTS translations(lang TEXT, h TEXT, src TEXT, dst TEXT, via TEXT, PRIMARY KEY(lang,h))")


def _h(s):
    return hashlib.sha1(s.encode()).hexdigest()


def _google(lang, texts):
    out = []
    for s in texts:
        url = "https://translate.googleapis.com/translate_a/single?" + urllib.parse.urlencode({"client": "gtx", "sl": "en", "tl": lang, "dt": "t", "q": s})
        req = urllib.request.Request(url, headers={"User-Agent": "CompostIQ/2 (+translation cache)"})
        with urllib.request.urlopen(req, timeout=8) as r:
            d = json.loads(r.read().decode())
        out.append("".join(seg[0] for seg in d[0] if seg and seg[0]))
    return out, "google"


def _llm(lang, texts):
    from . import integrations
    if integrations.llm_status() == "rules-only":
        return None, None
    prompt = (f"Translate each item of this JSON array from English to {NAMES[lang]} for a housing-society compost / waste-management app used in India. "
              "Keep numbers, ₹ amounts, codes (like MT-0012, LOT-0003, ORD-0007, ESP32, MQTT, UPI, kg, ml, °C), product names and email addresses unchanged. "
              "Use natural, respectful everyday wording. Reply with ONLY a JSON array of the same length.\n" + json.dumps(texts, ensure_ascii=False))
    txt, via = integrations.llm_rephrase_raw(prompt)
    if not txt:
        return None, None
    m = re.search(r"\[.*\]", txt, re.S)
    arr = json.loads(m.group(0)) if m else None
    return (arr, via) if isinstance(arr, list) and len(arr) == len(texts) else (None, None)


def translate(lang, texts):
    if lang not in NAMES:
        return {"translations": texts, "via": "none"}
    _init()
    texts = [str(t)[:600] for t in texts[:150]]
    have = {}
    for i in range(0, len(texts), 400):
        chunk = texts[i:i + 400]
        hs = [_h(t) for t in chunk]
        for r in q("SELECT h, dst FROM translations WHERE lang=? AND h IN (%s)" % ",".join("?" * len(hs)), [lang] + hs):
            have[r["h"]] = r["dst"]
    miss = list(dict.fromkeys(t for t in texts if _h(t) not in have))
    via = "cache"
    if miss:
        res, via = None, None
        try:
            res, via = _llm(lang, miss)
        except Exception:
            res = None
        if res is None:
            try:
                res, via = _google(lang, miss)
            except Exception:
                return {"translations": [have.get(_h(t)) for t in texts], "via": "offline", "error": "translation service unreachable"}
        with tx() as c:
            for s, d in zip(miss, res):
                if d:
                    c.execute("INSERT OR REPLACE INTO translations VALUES(?,?,?,?,?)", (lang, _h(s), s, d, via))
                    have[_h(s)] = d
    return {"translations": [have.get(_h(t)) for t in texts], "via": via}
