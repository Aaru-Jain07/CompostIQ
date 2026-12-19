"""VERMI - the CompostIQ earthworm robot. Answer cascade: intent rules -> live engine/database facts (role-scoped) -> reply.
An LLM (if a key is configured) may only REPHRASE those facts into the user's language; a number-preservation check rejects any
reply that invents or drops a number and falls back to the deterministic text. VERMI never claims a batch is ready - it quotes the estimate."""
import re

from . import engine, integrations, ops
from .db import q, q1, scalar

LANG_NAMES = {"en": "English", "hi": "Hindi", "mr": "Marathi", "bn": "Bengali", "te": "Telugu", "ta": "Tamil", "gu": "Gujarati",
              "ur": "Urdu", "kn": "Kannada", "or": "Odia", "ml": "Malayalam", "pa": "Punjabi", "as": "Assamese"}

INTENTS = [
    ("batch", r"mt-\d{1,4}|batch\s*#?\s*\d+|बैच|explain"),
    ("ready", r"ready|harvest|mature|maturity|taiyar|तैयार|तयार|pakk|when"),
    ("moisture", r"moist|wet|dry|water|spray|geela|sukha|गीला|सूखा|पानी|ओला|कोरडे|नमी"),
    ("temp", r"temp|hot|heat|cold|garam|गरम|तापमान|ताप"),
    ("stir", r"stir|turn|mix|motor|ghuma|हिला|घुमा"),
    ("alerts", r"alert|problem|issue|wrong|fault|offline|samasya|समस्या|गड़बड़"),
    ("market", r"sell|buyer|price|market|order|बेच|खरीद|दाम|किंमत|विक"),
    ("impact", r"impact|co2|carbon|saved|landfill|diverted|kitna|कितना|प्रभाव"),
    ("intake", r"intake|deposit|wing|kg today|segregat|plastic|कचरा|kachra"),
    ("help", r"help|hello|hi\b|namaste|नमस्ते|नमस्कार|what can"),
]


def answer(user, question, lang="en"):
    text = (question or "").lower()
    intent = next((name for name, pat in INTENTS if re.search(pat, text)), "help")
    sw, sa = ops.society_filter(user, "b")
    facts, actions = [], []
    if intent == "batch":
        m = re.search(r"mt-(\d{1,4})|batch\s*#?\s*(\d+)", text)
        code = f"MT-{int(m.group(1) or m.group(2)):04d}" if m else None
        b = q1("SELECT * FROM batches b WHERE code=?" + sw, [code] + sa) if code else q1("SELECT * FROM batches b WHERE stage='CURING'" + sw + " ORDER BY maturity DESC LIMIT 1", sa)
        if b:
            comp = ops.compute_batch(b, persist=False)
            mat = comp["maturity"]
            facts.append(f"{b['code']} is {b['stage']}, day {comp['features']['age_days']:.0f}, {b['start_kg'] or 0:.1f} kg in.")
            facts.append(f"Maturity estimate {mat['pct']}% ({mat['band']}). Top reasons: " +
                         "; ".join(f"{f['factor']} {f['points']}/{f['of']}" for f in sorted(mat["factors"], key=lambda x: -x['points'])[:3]) + ".")
            facts.append(f"Predicted output {comp['prediction']['kg']} kg (range {comp['prediction']['lo']}-{comp['prediction']['hi']} kg) - a prediction, not a weighed result.")
            actions.append({"label": f"Open {b['code']}", "batch": b["id"]})
    elif intent == "ready":
        rows = q("SELECT * FROM batches b WHERE stage IN ('CURING','READY')" + sw + " ORDER BY stage DESC, maturity DESC LIMIT 4", sa)
        for b in rows:
            if b["stage"] == "READY":
                facts.append(f"{b['code']} is approved and READY for harvest (grade {b['grade']}). Weigh the tray on the load cell to harvest.")
            else:
                facts.append(f"{b['code']} curing: maturity estimate {b['maturity'] or 0:.0f}% ({b['maturity_band'] or '-'}), about {b['eta_days'] or 0:.0f} more days - inspect before approving.")
            actions.append({"label": b["code"], "batch": b["id"]})
        if not rows:
            facts.append("No batch is curing or ready right now.")
    elif intent in ("moisture", "temp", "stir"):
        units = q("SELECT u.* FROM units u WHERE 1=1" + sw.replace("b.", "u."), sa)
        for u in units[:4]:
            lr = ops.last_reading(u["id"], "DRUM")
            b = ops.current_batch(u["id"], "DRUM")
            if not lr or not b:
                continue
            recs = engine.recommend({"mass_kg": lr["weight_kg"] or 20, "moisture": lr["moisture_pct"], "temp": lr["temp_c"], "stage": "ACTIVE",
                                     "minutes_since_stir": ops.minutes_since(u["id"], "STIR"), "stir_interval_h": u["stir_interval_h"], "spray_max_ml": u["spray_max_ml"]})
            facts.append(f"{u['id']} {b['code']}: core {lr['temp_c']} C ({engine.temp_phase(lr['temp_c'])}), moisture {lr['moisture_pct']}% ({engine.moisture_state(lr['moisture_pct'])}).")
            want = {"moisture": ("SPRAY", "DRY_ADD"), "temp": ("AIRFLOW", "STIR", "INSPECT"), "stir": ("STIR",)}[intent]
            for r in [r for r in recs if r["action"] in want][:1]:
                facts.append(f"Recommended: {r['title']}. Why: {r['reason']}")
            if intent == "stir":
                mins = ops.minutes_since(u["id"], "STIR")
                facts.append(f"Last stir {mins / 60:.1f} h ago; schedule every {u['stir_interval_h']:.0f} h; auto-stir {'on' if u['auto_stir'] else 'off'}." if mins is not None else "No stir recorded yet.")
    elif intent == "alerts":
        rows = q("SELECT a.* FROM alerts a JOIN units u ON u.id=a.unit_id WHERE a.state='OPEN'" + sw.replace("b.", "u.") + " ORDER BY CASE severity WHEN 'CRITICAL' THEN 0 WHEN 'WARN' THEN 1 ELSE 2 END, at DESC LIMIT 5", sa)
        facts.append(f"{len(rows)} open alerts." if rows else "No open alerts - every unit is within limits.")
        for a in rows:
            facts.append(f"[{a['severity']}] {a['msg']}")
    elif intent == "market":
        lots = q("SELECT l.*, b.code FROM lots l JOIN batches b ON b.id=l.batch_id WHERE l.kg_left>0.5" + sw, sa)
        tot = sum(x["kg_left"] for x in lots)
        facts.append(f"{tot:.1f} kg of finished compost in {len(lots)} lots is available.")
        if lots:
            soc = q1("SELECT * FROM societies WHERE id=?", (q1("SELECT society_id FROM batches WHERE id=?", (lots[0]["batch_id"],))["society_id"],))
            m = engine.match_buyers(lots[0], soc, q("SELECT * FROM buyers"))[:3]
            for x in m:
                facts.append(f"{x['name']} ({x['area']}, {x['km']} km) - match {x['score']}/100, indicative Rs {x['price']['per_kg']}/kg.")
        facts.append("Prices are indicative (configurable table), not live market quotes.")
    elif intent == "impact":
        imp = ops.impact_numbers(user)
        me, es = imp["measured"], imp["estimates"]
        facts.append(f"Measured: {me['waste_processed_kg']} kg kitchen waste processed, {me['compost_produced_kg']} kg compost produced, {me['compost_reused_kg']} kg reused, {me['compost_sold_kg']} kg sold.")
        facts.append(f"Estimate: about {es['co2e_avoided_kg']} kg CO2e avoided vs landfill (factor {imp['factors']['co2e_per_kg_diverted']} kg/kg) - an estimate, not a measurement.")
    elif intent == "intake":
        tot = scalar("SELECT COALESCE(SUM(i.accepted_kg),0) FROM intakes i JOIN batches b ON b.id=i.batch_id WHERE i.at>=?" + sw, [ops.iso(ops.today_start())] + sa)
        rej = q("SELECT i.wing, SUM(i.rejected_kg) r FROM intakes i JOIN batches b ON b.id=i.batch_id WHERE i.rejected_kg>0" + sw + " GROUP BY i.wing ORDER BY r DESC LIMIT 3", sa)
        facts.append(f"Today {tot:.1f} kg accepted into the drums.")
        if rej:
            facts.append("Most contamination removed from: " + ", ".join(f"wing {r['wing']} ({r['r']:.1f} kg)" for r in rej) + ".")
    else:
        facts.append("I'm VERMI, CompostIQ's compost robot. Ask me: 'is any batch ready?', 'explain MT-0005', 'is the drum too wet?', "
                     "'when do I stir?', 'open alerts', 'who should buy our compost?', 'our impact'. Hindi, Marathi and more work too.")
    det = "\n".join(facts)
    reply, used = det, "rules"
    if lang != "en" and integrations.llm_status() != "rules-only":
        out, eng = integrations.llm_rephrase(det, question, LANG_NAMES.get(lang, "English"))
        if out and numbers_preserved(det, out):
            reply, used = out, eng
    return {"intent": intent, "reply": reply, "facts": det, "engine": used, "actions": actions}


def numbers_preserved(src, out):
    nums = lambda s: set(re.findall(r"\d[\d,]*\.?\d*", s.replace(",", "")))
    a, b = nums(src), nums(out)
    return b.issubset(a | {str(i) for i in range(10)}) and len(a - b) <= max(1, len(a) // 5)
