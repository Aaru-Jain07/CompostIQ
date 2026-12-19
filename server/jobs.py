"""Background jobs:
  * every ~4 s  - simulated units report (only units with no real ESP32 in the last 10 min), through the real ingest path
  * every ~45 s - a demo deposit lands in the pilot drum (load cell), sometimes with plastic removed at the bin
  * every 60 s  - maturity estimates, output predictions and stage suggestions refresh for every live batch
  * every 30 s  - outbox: alert emails (SMTP if configured; otherwise logged as SANDBOX)
  * daily       - data retention: raw readings older than COMPOSTIQ_RETAIN_RAW_DAYS roll up to hourly averages"""
import json
import random
import threading
import time
from datetime import timedelta

from . import bus, integrations, ops, sim
from . import config as C
from .db import q, q1, scalar, tx
from .security import iso, now, parse

SEQ = {}
STATS = {"ticks": 0, "last_tick": None, "errors": 0}


def next_seq(uid, ch):
    k = (uid, ch)
    if k not in SEQ:
        SEQ[k] = scalar("SELECT COALESCE(MAX(seq),0) FROM readings WHERE unit_id=? AND chamber=?", (uid, ch)) or 0
    SEQ[k] += 1
    return SEQ[k]


def sim_tick():
    for u in q("SELECT * FROM units"):
        if u["last_real"] and ops.age_s(u["last_real"]) < 600:
            continue                                     # a real device owns this unit now
        if (u["id"], "OFFLINE") in sim.STATE:
            continue                                     # demo: unit 'unplugged'
        for ch in ("DRUM", "CURE"):
            b = ops.current_batch(u["id"], ch)
            if not b:
                continue
            peak = 57 + (b["id"] * 7 % 6)
            r = sim.model_reading(u, ch, b, now(), peak)
            r["seq"] = next_seq(u["id"], ch)
            r["lid_open"] = 1 if sim.STATE.get((u["id"], "DRUM"), {}).get("inj", {}).get("lid") else 0
            try:
                ops.ingest(u["id"], ch, r, "SIM")
            except Exception as e:
                STATS["errors"] += 1
                print("[sim]", u["id"], ch, type(e).__name__, e)


def demo_intake():
    b = q1("SELECT b.* FROM batches b JOIN societies s ON s.id=b.society_id WHERE s.pilot=1 AND b.stage='ACTIVE' AND b.intake_closed_at IS NULL ORDER BY b.id DESC LIMIT 1")
    if not b:
        return
    wing = random.choice(["A", "B", "C", "D"])
    if (b["start_kg"] or 0) >= 95:
        return                                   # drum is full: real operators would close intake here
    kg = round(random.uniform(0.6, 2.0), 2)
    rej = round(kg * 0.06, 2) if random.random() < 0.18 else 0
    ops.add_intake(b["id"], {"kg": kg, "rejected_kg": rej, "contaminants": ["plastic"] if rej else [], "wing": wing, "flat_tag": f"{wing}-bin",
                             "waste_type": random.choice(["vegetable peels", "fruit peels", "tea leaves", "flowers"]), "source": "LOADCELL"}, "load cell", "DEVICE")


def refresh_batches():
    for b in q("SELECT * FROM batches WHERE stage IN ('ACTIVE','CURING','READY')"):
        try:
            comp = ops.compute_batch(b)
            sug = ops.stage_suggestion(b, comp)
            if sug:
                bus.publish("suggest", {"code": b["code"], **sug})
        except Exception as e:
            print("[refresh]", b["code"], e)


def outbox():
    for m in q("SELECT * FROM outbox WHERE status='PENDING' AND next_at<=? LIMIT 10", (iso(),)):
        p = json.loads(m["payload"])
        to = C.DEMO_TEST_RECIPIENT_EMAIL
        res = integrations.send_email(to, p.get("subject", "CompostIQ alert"), p.get("body", "")) if to else {"status": "SANDBOX", "reason": "no COMPOSTIQ_TEST_EMAIL set"}
        with tx() as c:
            if res.get("status") in ("SENT", "SANDBOX"):
                c.execute("UPDATE outbox SET status=?, attempts=attempts+1 WHERE id=?", (res["status"], m["id"]))
            else:
                c.execute("UPDATE outbox SET attempts=attempts+1, next_at=?, last_error=?, status=CASE WHEN attempts>=4 THEN 'FAILED' ELSE 'PENDING' END WHERE id=?",
                          (iso(now() + timedelta(minutes=2 ** min(6, m["attempts"] + 1))), str(res)[:300], m["id"]))


def retention():
    cut = iso(now() - timedelta(days=C.RETAIN_RAW_DAYS))
    rows = q("""SELECT unit_id, chamber, batch_id, substr(at,1,13) hr, AVG(temp_c) t, AVG(moisture_pct) m, AVG(weight_kg) w, MAX(seq) s, COUNT(*) n
                FROM readings WHERE at<? AND source<>'ROLLUP' GROUP BY unit_id, chamber, batch_id, hr""", (cut,))
    if not rows:
        return 0
    with tx() as c:
        for r in rows:
            c.execute("DELETE FROM readings WHERE unit_id=? AND chamber=? AND substr(at,1,13)=? AND source<>'ROLLUP'", (r["unit_id"], r["chamber"], r["hr"]))
            c.execute("INSERT OR IGNORE INTO readings(unit_id,chamber,batch_id,at,seq,temp_c,moisture_pct,weight_kg,source,flags) VALUES(?,?,?,?,?,?,?,?,?,?)",
                      (r["unit_id"], r["chamber"], r["batch_id"], r["hr"] + ":30:00+05:30", -int(r["s"]), r["t"], r["m"], r["w"], "ROLLUP", json.dumps({"rolled_up": r["n"]})))
    return len(rows)


def loop():
    last = {"sim": 0, "intake": time.time(), "refresh": 0, "outbox": 0, "ret": 0}
    gap = 4.0
    while True:
        t = time.time()
        try:
            if C.SIM_ENABLED and t - last["sim"] > gap:
                sim_tick()
                last["sim"], gap = t, random.uniform(3.5, 5.0)
                STATS["ticks"] += 1
                STATS["last_tick"] = iso()
            if C.SIM_ENABLED and C.DEMO_MODE and t - last["intake"] > 150:
                demo_intake()
                last["intake"] = t
            if t - last["refresh"] > 60:
                refresh_batches()
                last["refresh"] = t
            if t - last["outbox"] > 30:
                outbox()
                last["outbox"] = t
            if t - last["ret"] > 86400:
                retention()
                last["ret"] = t
        except Exception as e:
            STATS["errors"] += 1
            print("[jobs]", type(e).__name__, e)
        time.sleep(0.5)


_CU = threading.Lock()
_last = {"sim": 0.0, "refresh": 0.0, "intake": 0.0, "seen": 0.0}


def catch_up():
    """Serverless replacement for the background loop: each request advances the world if it is due (never blocks on a busy tick)."""
    if not _CU.acquire(blocking=False):
        return
    try:
        t = time.time()
        if C.SIM_ENABLED and t - _last["sim"] > 4:
            _last["sim"] = t
            sim_tick()
            STATS["ticks"] += 1
            STATS["last_tick"] = iso()
        if C.SIM_ENABLED and C.DEMO_MODE and t - _last["intake"] > 150:
            _last["intake"] = t
            if _last["seen"]:
                demo_intake()
            _last["seen"] = t
        if t - _last["refresh"] > 60:
            _last["refresh"] = t
            refresh_batches()
    except Exception as e:
        STATS["errors"] += 1
        print("[catch-up]", type(e).__name__, e)
    finally:
        _CU.release()


def start():
    threading.Thread(target=loop, daemon=True, name="compostiq-jobs").start()
