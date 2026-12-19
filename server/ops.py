"""Domain operations (database-aware). The engine decides; this module records, enforces and publishes.
Every mutation writes an append-only, hash-chained audit block in the SAME transaction."""
import hashlib
import hmac
import json
import secrets
import statistics
import threading
import time
from datetime import timedelta

from . import bus, engine, integrations
from . import config as C
from .db import get_setting, q, q1, scalar, set_setting, tx
from .security import audit, dec, iso, now, parse, sha


class OpError(Exception):
    def __init__(self, status, code, msg=""):
        super().__init__(msg)
        self.status, self.code, self.msg = status, code, msg


def J(x, d=None):
    try:
        return json.loads(x) if x else d
    except Exception:
        return d


# ================================================================ units / connectivity
def unit_secret(unit):
    return dec(unit["secret_enc"])


def verify_device(unit_id, raw, sig):
    """HMAC-SHA256(body, unit secret), hex, timing-safe compare. The ESP32 firmware signs exactly the bytes it sends."""
    u = q1("SELECT * FROM units WHERE id=?", (unit_id,))
    if not u:
        raise OpError(404, "UNKNOWN_UNIT", "No such unit")
    want = hmac.new(unit_secret(u).encode(), raw, hashlib.sha256).hexdigest()
    if not sig or not hmac.compare_digest(want, sig.strip().lower()):
        raise OpError(401, "BAD_SIGNATURE", "Device signature does not match - packet rejected")
    return u


def age_s(ts):
    if not ts:
        return None
    return (now() - parse(ts)).total_seconds()


def unit_status(u):
    a = age_s(u["last_seen"])
    st = engine.connectivity(a, u["report_s"] or 60)
    real = u["last_real"] and age_s(u["last_real"]) is not None and age_s(u["last_real"]) < 600
    return {"connectivity": st, "last_seen_s": round(a) if a is not None else None, "data_mode": "REAL" if real else "SIM"}


def current_batch(unit_id, chamber):
    st = "ACTIVE" if chamber == "DRUM" else "CURING"
    return q1("SELECT * FROM batches WHERE unit_id=? AND stage=? ORDER BY id DESC LIMIT 1", (unit_id, st))


def last_reading(unit_id, chamber="DRUM"):
    return q1("SELECT * FROM readings WHERE unit_id=? AND chamber=? ORDER BY at DESC, id DESC LIMIT 1", (unit_id, chamber))


def minutes_since(unit_id, kind):
    r = q1("SELECT done_at FROM actions WHERE unit_id=? AND kind=? AND status IN ('DONE','MANUAL_DONE') ORDER BY done_at DESC LIMIT 1", (unit_id, kind))
    return (now() - parse(r["done_at"])).total_seconds() / 60 if r and r["done_at"] else None


def today_start():
    return now().replace(hour=0, minute=0, second=0, microsecond=0)


def lock_state(u, chamber="DRUM"):
    lr = last_reading(u["id"], chamber)
    st = unit_status(u)
    return {"online": st["connectivity"] in ("ONLINE", "STALE"), "stale_s": age_s(lr["at"]) if lr else None, "lid_open": u["lid_open"], "motor_fault": u["motor_fault"],
            "moisture": lr["moisture_pct"] if lr else None, "temp_flags": J(lr["flags"], []) if lr else [],
            "minutes_since_stir": minutes_since(u["id"], "STIR"),
            "stirs_today": scalar("SELECT COUNT(*) FROM actions WHERE unit_id=? AND kind='STIR' AND status IN ('QUEUED','SENT','DONE') AND requested_at>=?", (u["id"], iso(today_start()))),
            "water_today_ml": scalar("SELECT COALESCE(SUM(amount),0) FROM actions WHERE unit_id=? AND kind='SPRAY' AND status IN ('QUEUED','SENT','DONE') AND requested_at>=?",
                                     (u["id"], iso(today_start()))),
            "spray_max_ml": u["spray_max_ml"], "water_day_max_ml": u["water_day_max_ml"]}


# ================================================================ alerts
def raise_alert(c, unit_id, batch_id, kind, severity, msg, data=None, dedupe_h=2):
    key = f"{unit_id}:{batch_id}:{kind}"
    since = iso(now() - timedelta(hours=dedupe_h))
    if c.execute("SELECT 1 FROM alerts WHERE dedupe=? AND state<>'RESOLVED' AND at>=?", (key, since)).fetchone():
        return None
    c.execute("INSERT INTO alerts(unit_id,batch_id,at,kind,severity,msg,data,dedupe) VALUES(?,?,?,?,?,?,?,?)",
              (unit_id, batch_id, iso(), kind, severity, msg, json.dumps(data or {}), key))
    aid = c.execute("SELECT last_insert_rowid()").fetchone()[0]
    if batch_id:
        c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor,auto) VALUES(?,?,?,?,?,?,?)",
                  (batch_id, unit_id, iso(), "ALERT", json.dumps({"kind": kind, "severity": severity, "msg": msg}), "engine", 1))
    if severity == "CRITICAL":
        c.execute("INSERT INTO outbox(kind,target,payload,created_at,next_at) VALUES(?,?,?,?,?)",
                  ("EMAIL", "operators", json.dumps({"subject": f"CompostIQ alert: {kind} on {unit_id}", "body": msg}), iso(), iso()))
    bus.publish("alert", {"id": aid, "unit": unit_id, "kind": kind, "severity": severity, "msg": msg})
    return aid


# ================================================================ ingest (REAL and SIM use this one path)
def ingest(unit_id, chamber, p, source):
    u = q1("SELECT * FROM units WHERE id=?", (unit_id,))
    if not u:
        raise OpError(404, "UNKNOWN_UNIT", "No such unit")
    chamber = (chamber or "DRUM").upper()
    if chamber not in ("DRUM", "CURE"):
        raise OpError(400, "BAD_CHAMBER", "chamber must be DRUM or CURE")
    seq = p.get("seq")
    if seq is None:
        raise OpError(400, "NO_SEQ", "seq (device sequence number) is required for idempotency")
    at = now()
    if p.get("ts"):
        try:
            t2 = parse(p["ts"])
            if abs((t2 - at).total_seconds()) < 3 * 86400:     # trust device clock only within 3 days (offline buffer replay)
                at = t2
        except Exception:
            pass
    prev = last_reading(unit_id, chamber)
    r = {"temp_c": p.get("temp_c"), "moist_raw": p.get("moist_raw"), "weight_kg": p.get("weight_kg")}
    m = p.get("moisture_pct")
    if m is None and r["moist_raw"] is not None:
        m = engine.raw_to_pct(r["moist_raw"], u["moist_dry_raw"], u["moist_wet_raw"])
    flags = engine.validate_reading(r, prev)
    b = current_batch(unit_id, chamber)
    good_t = r["temp_c"] if not any(f.startswith("TEMP") for f in flags) else None
    good_m = m if "MOISTURE_SENSOR_FAULT" not in flags else None
    with tx() as c:
        cur = c.execute("""INSERT OR IGNORE INTO readings(unit_id,chamber,batch_id,at,seq,temp_c,moisture_pct,moist_raw,weight_kg,rssi,source,flags)
                           VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""", (unit_id, chamber, b["id"] if b else None, iso(at), int(seq), good_t, good_m, r["moist_raw"],
                                                                r["weight_kg"], p.get("rssi"), source, json.dumps(flags)))
        if cur.rowcount == 0:
            return {"ok": True, "duplicate": True, "seq": seq}
        upd = "last_seen=?, rssi=?, lid_open=?, motor_fault=?" + (", last_real=?, mode='REAL', transport=?" if source == "REAL" else "")
        args = [iso(), p.get("rssi"), 1 if p.get("lid_open") else 0, 1 if p.get("motor_fault") else 0] + ([iso(), p.get("transport", "HTTP")] if source == "REAL" else [])
        if p.get("fw"):
            upd += ", fw=?"
            args.append(p["fw"])
        c.execute(f"UPDATE units SET {upd} WHERE id=?", args + [unit_id])
        bid = b["id"] if b else None
        for f in flags:
            sev = "CRITICAL" if "DISCONNECTED" in f or "FAULT" in f else "WARN"
            raise_alert(c, unit_id, bid, f, sev, f"{unit_id} {chamber}: sensor fault {f.replace('_', ' ').lower()} - readings excluded until fixed", {"raw": r})
        if p.get("lid_open"):
            raise_alert(c, unit_id, bid, "LID_OPEN", "INFO", f"{unit_id}: lid open - stirring locked out", dedupe_h=1)
        if p.get("motor_fault"):
            raise_alert(c, unit_id, bid, "MOTOR_FAULT", "CRITICAL", f"{unit_id}: stirring motor over-current trip - inspect auger")
        if b and good_m is not None:
            ms = engine.moisture_state(good_m)
            if ms == "TOO_DRY":
                raise_alert(c, unit_id, bid, "TOO_DRY", "WARN", f"{b['code']} moisture {good_m}% - below {engine.RULES['moist_dry']:.0f}%. Recommended: controlled spray.", {"moisture": good_m})
            elif ms == "TOO_WET":
                raise_alert(c, unit_id, bid, "TOO_WET", "WARN", f"{b['code']} moisture {good_m}% - above {engine.RULES['moist_wet']:.0f}%. Add dry material, improve airflow - odour risk.", {"moisture": good_m})
        if b and good_t is not None and good_t >= engine.RULES["temp_critical"]:
            raise_alert(c, unit_id, bid, "OVERHEAT", "CRITICAL", f"{b['code']} core {good_t} C - above {engine.RULES['temp_critical']:.0f} C. Stir and open vents now.", {"temp": good_t})
    # anomaly on recent window (outside the write lock)
    if b:
        win = q("SELECT temp_c, moisture_pct, weight_kg FROM readings WHERE unit_id=? AND chamber=? ORDER BY at DESC, id DESC LIMIT 40", (unit_id, chamber))[::-1]
        for key in ("temp_c", "moisture_pct"):
            a = engine.anomalies(win, key)
            if a:
                with tx() as c:
                    raise_alert(c, unit_id, b["id"], "ANOMALY_" + key.upper(), "WARN", f"{b['code']}: unusual {key.replace('_', ' ')} - {a['why']}", a, dedupe_h=1)
    auto_actions(u, chamber, b, good_m, good_t)
    rechecks(unit_id)
    bus.publish("reading", {"unit": unit_id, "chamber": chamber, "at": iso(at), "t": good_t, "m": good_m, "w": r["weight_kg"], "src": source,
                            "batch": b["code"] if b else None, "flags": flags})
    return {"ok": True, "stored": True, "seq": seq, "flags": flags, "batch": b["code"] if b else None,
            "commands": pending_commands(unit_id, mark_sent=False)}


def auto_actions(u, chamber, b, m, t):
    if not b or chamber != "DRUM":
        return
    u = q1("SELECT * FROM units WHERE id=?", (u["id"],))
    open_q = scalar("SELECT COUNT(*) FROM actions WHERE unit_id=? AND status IN ('QUEUED','SENT')", (u["id"],))
    if open_q:
        return
    mins = minutes_since(u["id"], "STIR")
    if u["auto_stir"] and (mins is None or mins >= (u["stir_interval_h"] or 6) * 60 or (t is not None and t >= engine.RULES["temp_hot"] and (mins or 999) >= 60)):
        request_action(u["id"], "STIR", u["stir_seconds"] or 45, "auto-scheduler", "SYSTEM", auto=True,
                       reason="schedule: every %.0f h" % (u["stir_interval_h"] or 6) if not (t and t >= engine.RULES["temp_hot"]) else f"core {t} C very hot", soft=True)
        return
    if u["auto_spray"] and m is not None and m < engine.RULES["moist_dry"]:
        mass = (last_reading(u["id"]) or {}).get("weight_kg") or b["start_kg"] or 20
        ml = min(engine.water_needed_ml(mass, m), u["spray_max_ml"] or 400)
        if ml >= 50:
            request_action(u["id"], "SPRAY", ml, "auto-moisture", "SYSTEM", auto=True, reason=f"moisture {m}% below {engine.RULES['moist_dry']:.0f}%", soft=True)


# ================================================================ actions: request -> interlocks -> queue -> device ack -> recheck
def request_action(unit_id, kind, amount, actor, role, auto=False, reason="", idem=None, soft=False, ip=""):
    u = q1("SELECT * FROM units WHERE id=?", (unit_id,))
    if not u:
        raise OpError(404, "UNKNOWN_UNIT")
    kind = kind.upper()
    b = current_batch(unit_id, "DRUM")
    lr = last_reading(unit_id, "DRUM")
    if idem:
        ex = q1("SELECT * FROM actions WHERE idem_key=?", (idem,))
        if ex:
            return {"duplicate": True, "action": ex, "lock": J(ex["interlocks"], {})}
    if kind in ("DRY_ADD", "AIRFLOW", "INSPECT"):          # human tasks: logged as manual, then re-checked
        with tx() as c:
            c.execute("""INSERT INTO actions(unit_id,batch_id,kind,amount,unit_label,status,reason,interlocks,requested_by,requested_at,done_at,moisture_before,recheck_at,auto,idem_key)
                         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (unit_id, b["id"] if b else None, kind, amount, "kg" if kind == "DRY_ADD" else "", "MANUAL_DONE", reason, "{}",
                                                                   actor, iso(), iso(), lr["moisture_pct"] if lr else None, iso(now() + timedelta(minutes=2 if C.DEMO_MODE else 30)),
                                                                   1 if auto else 0, idem))
            aid = c.execute("SELECT last_insert_rowid()").fetchone()[0]
            if b:
                c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor,auto) VALUES(?,?,?,?,?,?,?)",
                          (b["id"], unit_id, iso(), kind, json.dumps({"amount": amount, "reason": reason, "before": lr["moisture_pct"] if lr else None}), actor, 1 if auto else 0))
            audit(c, actor, role, "ACTION_" + kind, "unit", unit_id, {"amount": amount, "batch": b["code"] if b else None}, ip)
        if u["mode"] == "SIM" or not u["last_real"]:
            from . import sim
            sim.apply_action(unit_id, "DRUM", kind, amount, lr["weight_kg"] if lr else None)
        bus.publish("action", {"unit": unit_id, "kind": kind, "status": "MANUAL_DONE", "id": aid})
        return {"action": q1("SELECT * FROM actions WHERE id=?", (aid,)), "lock": {"ok": True, "checks": []}}
    lock = engine.interlocks(kind, lock_state(u), amount)
    status = "QUEUED" if lock["ok"] else "REFUSED"
    if not lock["ok"] and soft:
        return {"refused": True, "lock": lock}
    with tx() as c:
        c.execute("""INSERT INTO actions(unit_id,batch_id,kind,amount,unit_label,status,reason,interlocks,requested_by,requested_at,expires_at,moisture_before,auto,idem_key)
                     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (unit_id, b["id"] if b else None, kind, amount, "s" if kind == "STIR" else "ml", status, reason, json.dumps(lock),
                                                          actor, iso(), iso(now() + timedelta(minutes=10)), lr["moisture_pct"] if lr else None, 1 if auto else 0, idem))
        aid = c.execute("SELECT last_insert_rowid()").fetchone()[0]
        audit(c, actor, role, "ACTION_" + kind + ("_REFUSED" if status == "REFUSED" else "_QUEUED"), "unit", unit_id,
              {"amount": amount, "failed": [x["rule"] for x in lock["checks"] if not x["ok"]]}, ip)
        if status == "REFUSED" and b:
            c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor,auto) VALUES(?,?,?,?,?,?,?)",
                      (b["id"], unit_id, iso(), "INTERLOCK", json.dumps({"kind": kind, "amount": amount, "failed": [x["why"] for x in lock["checks"] if not x["ok"]]}), actor, 1 if auto else 0))
    bus.publish("action", {"unit": unit_id, "kind": kind, "status": status, "id": aid})
    if status == "QUEUED" and u["mode"] == "SIM" and not (u["last_real"] and age_s(u["last_real"]) < 600):
        if C.SERVERLESS:
            sim_device_ack(aid)                                          # serverless: no timers survive the response
        else:
            threading.Timer(2.5, lambda: sim_device_ack(aid)).start()      # the simulated unit picks it up like firmware would
    return {"action": q1("SELECT * FROM actions WHERE id=?", (aid,)), "lock": lock}


def pending_commands(unit_id, mark_sent=True):
    rows = q("SELECT id, kind, amount, expires_at FROM actions WHERE unit_id=? AND status='QUEUED' ORDER BY id", (unit_id,))
    out = []
    for r in rows:
        if parse(r["expires_at"]) < now():
            with tx() as c:
                c.execute("UPDATE actions SET status='EXPIRED' WHERE id=? AND status='QUEUED'", (r["id"],))
            continue
        out.append({"id": r["id"], "kind": r["kind"], "amount": r["amount"]})
    if mark_sent and out:
        with tx() as c:
            for r in out:
                c.execute("UPDATE actions SET status='SENT', sent_at=? WHERE id=? AND status='QUEUED'", (iso(), r["id"]))
    return out


def device_ack(unit_id, action_id, status, detail=None, actor="device"):
    a = q1("SELECT * FROM actions WHERE id=? AND unit_id=?", (action_id, unit_id))
    if not a:
        raise OpError(404, "UNKNOWN_ACTION")
    if a["status"] in ("DONE", "REFUSED", "EXPIRED"):
        return {"ok": True, "duplicate": True}
    st = "DONE" if status == "DONE" else "REFUSED"
    recheck = iso(now() + timedelta(minutes=2 if C.DEMO_MODE else 30)) if a["kind"] == "SPRAY" or a["kind"] == "STIR" else None
    with tx() as c:
        c.execute("UPDATE actions SET status=?, done_at=?, recheck_at=?, reason=COALESCE(reason,'') || ? WHERE id=?",
                  (st, iso(), recheck if st == "DONE" else None, "" if st == "DONE" else f" | device refused: {(detail or {}).get('reason', '?')}", action_id))
        if a["batch_id"]:
            c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor,auto) VALUES(?,?,?,?,?,?,?)",
                      (a["batch_id"], unit_id, iso(), a["kind"] if st == "DONE" else "DEVICE_REFUSED",
                       json.dumps({"amount": a["amount"], "trigger": "auto" if a["auto"] else a["requested_by"], **(detail or {})}), actor, a["auto"]))
        audit(c, actor, "DEVICE", "ACK_" + a["kind"], "action", action_id, {"status": st, **(detail or {})})
    bus.publish("action", {"unit": unit_id, "kind": a["kind"], "status": st, "id": action_id})
    return {"ok": True}


def sim_device_ack(aid):
    try:
        from . import sim
        a = q1("SELECT * FROM actions WHERE id=?", (aid,))
        if not a or a["status"] != "QUEUED":
            return
        with tx() as c:
            c.execute("UPDATE actions SET status='SENT', sent_at=? WHERE id=?", (iso(), aid))
        lr = last_reading(a["unit_id"])
        sim.apply_action(a["unit_id"], "DRUM", a["kind"], a["amount"], lr["weight_kg"] if lr else None)
        device_ack(a["unit_id"], aid, "DONE", {"ran_ms": int((a["amount"] or 0) * 1000) if a["kind"] == "STIR" else None, "sim": True}, actor="sim-device")
    except Exception as e:
        print("[sim ack]", e)


def rechecks(unit_id):
    due = q("SELECT * FROM actions WHERE unit_id=? AND recheck_at IS NOT NULL AND recheck_result IS NULL AND recheck_at<=?", (unit_id, iso()))
    for a in due:
        lr = last_reading(unit_id)
        if not lr:
            continue
        before, after = a["moisture_before"], lr["moisture_pct"]
        if a["kind"] == "SPRAY":
            verdict = "improved" if before is not None and after is not None and after > before + 1 else "no change - re-check sensor / spray nozzle"
        elif a["kind"] == "DRY_ADD":
            verdict = "improved" if before is not None and after is not None and after < before - 1 else "still wet - add more dry material, stir"
        else:
            verdict = "logged"
        txt = f"moisture {before}% -> {after}% ({verdict})"
        with tx() as c:
            c.execute("UPDATE actions SET moisture_after=?, recheck_result=? WHERE id=?", (after, txt, a["id"]))
            if a["batch_id"] and a["kind"] != "STIR":
                c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor,auto) VALUES(?,?,?,?,?,?,?)",
                          (a["batch_id"], unit_id, iso(), "RECHECK", json.dumps({"action": a["kind"], "before": before, "after": after, "verdict": verdict}), "engine", 1))
        if a["kind"] != "STIR":
            bus.publish("recheck", {"unit": unit_id, "kind": a["kind"], "text": txt})


# ================================================================ batch intelligence
def batch_readings(bid, chamber=None, limit_days=60):
    rows = q("SELECT at, chamber, temp_c, moisture_pct, weight_kg, source FROM readings WHERE batch_id=? ORDER BY at", (bid,))
    return rows


def yield_history():
    return [r["final_kg"] / r["start_kg"] for r in q("SELECT final_kg, start_kg FROM batches WHERE stage='HARVESTED' AND final_kg>0 AND start_kg>0")]


def compute_batch(b, persist=True):
    rows = batch_readings(b["id"])
    pts = [{"at": parse(r["at"]), "temp_c": r["temp_c"], "moisture_pct": r["moisture_pct"], "weight_kg": r["weight_kg"]} for r in rows]
    stirs = [parse(r["done_at"]) for r in q("SELECT done_at FROM actions WHERE batch_id=? AND kind='STIR' AND status='DONE' AND done_at IS NOT NULL", (b["id"],))]
    feats = engine.series_features(pts, ambient=None, start_kg=b["start_kg"], stir_times=stirs[-12:])
    from . import sim
    feats["ambient"] = sim.ambient(now())
    ref = parse(b["collected_at"])
    end = parse(b["stage_at"]) if b["stage"] == "HARVESTED" else now()
    feats["age_days"] = round((end - ref).total_seconds() / 86400, 2)
    mat = engine.maturity(feats)
    pred = engine.predict_output(b["start_kg"] or 0, [y for y in yield_history()])
    if persist and b["stage"] in ("ACTIVE", "CURING", "READY"):
        with tx() as c:
            c.execute("UPDATE batches SET maturity=?, maturity_band=?, eta_days=?, predicted_kg=?, predicted_lo=?, predicted_hi=?, updated_at=? WHERE id=?",
                      (mat["pct"], mat["band"], mat["eta_days"], pred["kg"], pred["lo"], pred["hi"], iso(), b["id"]))
    return {"features": feats, "maturity": mat, "prediction": pred}


def stage_suggestion(b, comp):
    f, mat = comp["features"], comp["maturity"]
    if b["stage"] == "ACTIVE" and f.get("age_days", 0) >= 12 and (f.get("hours_ge_55_run") or 0) >= 48 and (f.get("temp_recent_mean") or 99) < 46:
        return {"to": "CURING", "why": f"hot phase done: {f.get('hours_ge_55_run')} h at >=55 C, core now {f.get('temp_recent_mean')} C"}
    if b["stage"] == "CURING" and mat["pct"] >= 80:
        return {"to": "INSPECT", "why": f"maturity estimate {mat['pct']}% - inspect, then request approval"}
    if b["stage"] == "CURING" and f.get("reheated_after_stir"):
        return {"to": "ACTIVE", "why": "re-heated after turning - still biologically active"}
    return None


def batch_detail(bid):
    b = q1("SELECT * FROM batches WHERE id=?", (bid,))
    if not b:
        raise OpError(404, "NOT_FOUND", "No such batch")
    u = q1("SELECT * FROM units WHERE id=?", (b["unit_id"],))
    s = q1("SELECT * FROM societies WHERE id=?", (b["society_id"],))
    comp = compute_batch(b, persist=False)
    lr = last_reading(b["unit_id"], b["chamber"] or "DRUM") if b["stage"] in ("ACTIVE", "CURING") else None
    recs = []
    if lr and b["stage"] in ("ACTIVE", "CURING"):
        recs = engine.recommend({"mass_kg": lr["weight_kg"] or (b["start_kg"] or 0) * .6, "moisture": lr["moisture_pct"], "temp": lr["temp_c"], "ambient": comp["features"]["ambient"],
                                 "minutes_since_stir": minutes_since(b["unit_id"], "STIR") if b["stage"] == "ACTIVE" else None, "stir_interval_h": u["stir_interval_h"],
                                 "stage": b["stage"], "age_days": comp["features"]["age_days"], "spray_max_ml": u["spray_max_ml"]})
    rows = batch_readings(bid)
    step = max(1, len(rows) // 600)
    out = {"batch": b, "unit": {k: u[k] for k in ("id", "name", "model", "mode", "stir_interval_h", "auto_stir", "auto_spray")}, "society": s,
           "computed": comp, "suggestion": stage_suggestion(b, comp), "recommendations": recs, "latest": lr,
           "readings": rows[::step], "readings_total": len(rows),
           "events": q("SELECT * FROM events WHERE batch_id=? ORDER BY at DESC, id DESC LIMIT 400", (bid,)),
           "intakes": q("SELECT * FROM intakes WHERE batch_id=? ORDER BY at", (bid,)),
           "actions": q("SELECT * FROM actions WHERE batch_id=? AND kind<>'STIR' ORDER BY requested_at DESC LIMIT 50", (bid,)),
           "stirs": scalar("SELECT COUNT(*) FROM actions WHERE batch_id=? AND kind='STIR' AND status='DONE'", (bid,)),
           "inspections": q("SELECT * FROM inspections WHERE batch_id=? ORDER BY at DESC", (bid,)),
           "approvals": q("SELECT * FROM approvals WHERE batch_id=? ORDER BY id DESC", (bid,)),
           "lots": q("SELECT * FROM lots WHERE batch_id=?", (bid,)),
           "orders": q("SELECT o.*, bu.name buyer FROM orders o JOIN lots l ON l.id=o.lot_id JOIN buyers bu ON bu.id=o.buyer_id WHERE l.batch_id=?", (bid,)),
           "notes": q("SELECT * FROM notes WHERE batch_id=? ORDER BY at DESC", (bid,)),
           "approval_check": approval_check(b)}
    return out


# ================================================================ approval fingerprint (sign-off can go out of date)
def snapshot(b, inspection_id):
    ins = q1("SELECT result, grade, checks FROM inspections WHERE id=?", (inspection_id,)) or {}
    return json.dumps({"code": b["code"], "inspection": inspection_id, "grade": ins.get("grade"), "start_kg": b["start_kg"]}, sort_keys=True)


def approval_check(b):
    if not b["approval_fp"]:
        return {"state": "NONE"}
    ap = q1("SELECT * FROM approvals WHERE batch_id=? AND decision='APPROVED' ORDER BY id DESC LIMIT 1", (b["id"],))
    if not ap:
        return {"state": "NONE"}
    now_snap = snapshot(b, ap["inspection_id"])
    ok = sha(now_snap) == b["approval_fp"] and b["approval_snapshot"] == now_snap
    return {"state": "VALID" if ok else "OUTDATED", "fingerprint": b["approval_fp"], "approver": b["approved_by"], "at": b["approved_at"],
            "why": "record matches what the approver signed" if ok else "the batch record changed after approval - re-approval needed"}


# ================================================================ lifecycle
def new_batch(unit_id, source, actor, role, ip=""):
    if current_batch(unit_id, "DRUM"):
        raise OpError(409, "DRUM_BUSY", "This unit's drum already has an ACTIVE batch - move it to curing first")
    u = q1("SELECT * FROM units WHERE id=?", (unit_id,))
    n = (scalar("SELECT COUNT(*) FROM batches") or 0) + 1
    code = f"MT-{n:04d}"
    while q1("SELECT 1 FROM batches WHERE code=?", (code,)):
        n += 1
        code = f"MT-{n:04d}"
    with tx() as c:
        c.execute("""INSERT INTO batches(code,unit_id,society_id,chamber,source,waste_types,start_kg,collected_at,stage,stage_at,created_by,created_at,updated_at)
                     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""", (code, unit_id, u["society_id"], "DRUM", source or "All wings", json.dumps([]), 0, iso(), "ACTIVE", iso(), actor, iso(), iso()))
        bid = c.execute("SELECT last_insert_rowid()").fetchone()[0]
        c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)", (bid, unit_id, iso(), "CREATED", json.dumps({"source": source}), actor))
        audit(c, actor, role, "BATCH_CREATED", "batch", code, {"unit": unit_id}, ip)
    bus.publish("batch", {"code": code, "stage": "ACTIVE"})
    return q1("SELECT * FROM batches WHERE id=?", (bid,))


def add_intake(bid, p, actor, role, ip=""):
    b = q1("SELECT * FROM batches WHERE id=?", (bid,))
    if not b or b["stage"] != "ACTIVE" or b["intake_closed_at"]:
        raise OpError(409, "INTAKE_CLOSED", "Intake is only open for an ACTIVE batch that has not been closed")
    kg = float(p.get("kg") or 0)
    if not (0.05 <= kg <= 60):
        raise OpError(400, "BAD_WEIGHT", "Weight must be between 0.05 and 60 kg per deposit")
    rej = float(p.get("rejected_kg") or 0)
    if rej < 0 or rej > kg:
        raise OpError(400, "BAD_REJECT", "Rejected weight must be between 0 and the deposit weight")
    cont = [x for x in (p.get("contaminants") or []) if x in engine.REJECTED or x == "other"]
    idem = p.get("idem") or None
    with tx() as c:
        if idem and c.execute("SELECT 1 FROM intakes WHERE idem_key=?", (idem,)).fetchone():
            return {"duplicate": True}
        c.execute("""INSERT INTO intakes(batch_id,unit_id,at,wing,flat_tag,kg,accepted_kg,rejected_kg,contaminants,waste_type,source,idem_key,by_user)
                     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""", (bid, b["unit_id"], iso(), p.get("wing"), p.get("flat_tag"), kg, round(kg - rej, 2), rej, json.dumps(cont),
                                                          p.get("waste_type") or "mixed kitchen organics", p.get("source") or "MANUAL", idem, actor))
        c.execute("UPDATE batches SET start_kg=start_kg+?, updated_at=?, version=version+1 WHERE id=?", (round(kg - rej, 2), iso(), bid))
        types = set(J(b["waste_types"], []))
        if p.get("waste_type"):
            types.add(p["waste_type"])
        c.execute("UPDATE batches SET waste_types=? WHERE id=?", (json.dumps(sorted(types)), bid))
        c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)",
                  (bid, b["unit_id"], iso(), "INTAKE", json.dumps({"wing": p.get("wing"), "kg": round(kg - rej, 2), "rejected_kg": rej, "contaminants": cont}), actor))
        if rej > 0:
            raise_alert(c, b["unit_id"], bid, "CONTAMINATION", "INFO", f"{b['code']}: {rej} kg removed from wing {p.get('wing') or '?'} ({', '.join(cont) or 'unsuitable'}) - send a reminder to that wing", dedupe_h=0)
        audit(c, actor, role, "INTAKE", "batch", b["code"], {"kg": kg, "rejected": rej, "wing": p.get("wing")}, ip)
    bus.publish("intake", {"code": b["code"], "kg": round(kg - rej, 2), "wing": p.get("wing")})
    return {"ok": True, "batch": q1("SELECT * FROM batches WHERE id=?", (bid,))}


def close_intake(bid, actor, role, ip=""):
    b = q1("SELECT * FROM batches WHERE id=?", (bid,))
    if not b or b["intake_closed_at"]:
        raise OpError(409, "ALREADY_CLOSED")
    if (b["start_kg"] or 0) <= 0:
        raise OpError(400, "EMPTY", "No waste recorded yet")
    with tx() as c:
        c.execute("UPDATE batches SET intake_closed_at=?, version=version+1 WHERE id=?", (iso(), bid))
        c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)", (bid, b["unit_id"], iso(), "INTAKE_CLOSED", json.dumps({"start_kg": b["start_kg"]}), actor))
        audit(c, actor, role, "INTAKE_CLOSED", "batch", b["code"], {"start_kg": b["start_kg"]}, ip)
    return {"ok": True}


def move_stage(bid, to, actor, role, why="", ip=""):
    b = q1("SELECT * FROM batches WHERE id=?", (bid,))
    if not b:
        raise OpError(404, "NOT_FOUND")
    if to == "READY":
        raise OpError(409, "USE_APPROVAL", "READY is only reached through inspection + a second person's approval")
    if to == "CURING" and b["stage"] == "ACTIVE" and not b["intake_closed_at"]:
        raise OpError(409, "INTAKE_OPEN", "Close intake before moving the batch to curing")
    try:
        with tx() as c:
            c.execute("UPDATE batches SET stage=?, stage_at=?, chamber=?, version=version+1, updated_at=? WHERE id=?",
                      (to, iso(), "CURE" if to in ("CURING",) else "DRUM" if to == "ACTIVE" else b["chamber"], iso(), bid))
            c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)",
                      (bid, b["unit_id"], iso(), "STAGE", json.dumps({"from": b["stage"], "to": to, "why": why}), actor))
            audit(c, actor, role, "STAGE", "batch", b["code"], {"from": b["stage"], "to": to, "why": why}, ip)
    except Exception as e:
        if "ILLEGAL_STAGE" in str(e):
            raise OpError(409, "ILLEGAL_STAGE_TRANSITION", f"{b['stage']} -> {to} is not a legal move (database rule)")
        raise
    bus.publish("batch", {"code": b["code"], "stage": to})
    return {"ok": True}


def inspect(bid, p, actor, role, ip=""):
    b = q1("SELECT * FROM batches WHERE id=?", (bid,))
    if not b or b["stage"] not in ("CURING", "READY"):
        raise OpError(409, "NOT_CURING", "Inspect batches that are curing (or re-check a ready one)")
    lr = last_reading(b["unit_id"], "CURE") if b["chamber"] == "CURE" else None
    checks = {k: bool(p.get(k)) for k, _, _ in engine.INSPECTION_CHECKS}
    from . import sim
    amb = sim.ambient(now())
    if lr and lr["temp_c"] is not None:            # sensor-backed checks are filled from data, not ticked by hand
        checks["temp_ambient"] = abs(lr["temp_c"] - amb) <= 4
        checks["moisture_ok"] = lr["moisture_pct"] is not None and 30 <= lr["moisture_pct"] <= 55
    for k in ("ph_value", "germination_pct"):
        if p.get(k) not in (None, ""):
            checks[k] = float(p[k])
    g = engine.grade(checks, p.get("lab_report"))
    with tx() as c:
        c.execute("INSERT INTO inspections(batch_id,at,inspector,checks,result,grade,notes,lab_report) VALUES(?,?,?,?,?,?,?,?)",
                  (bid, iso(), actor, json.dumps(checks), g["result"], g["grade"], (p.get("notes") or "")[:600], p.get("lab_report")))
        iid = c.execute("SELECT last_insert_rowid()").fetchone()[0]
        c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)",
                  (bid, b["unit_id"], iso(), "INSPECTION", json.dumps({"result": g["result"], "grade": g["grade"], "failed": g["failed"],
                                                                      "sensor": {"temp": lr["temp_c"] if lr else None, "moisture": lr["moisture_pct"] if lr else None, "ambient": amb}}), actor))
        if b["stage"] == "READY" and g["result"] == "FAIL":
            c.execute("UPDATE batches SET stage='CURING', stage_at=?, approved_at=NULL, approval_fp=NULL WHERE id=?", (iso(), bid))
        audit(c, actor, role, "INSPECTION", "batch", b["code"], {"result": g["result"], "grade": g["grade"]}, ip)
    return {"inspection_id": iid, **g, "sensor_checked": bool(lr)}


def request_approval(bid, inspection_id, actor, role, ip=""):
    b = q1("SELECT * FROM batches WHERE id=?", (bid,))
    ins = q1("SELECT * FROM inspections WHERE id=? AND batch_id=?", (inspection_id, bid))
    if not ins or ins["result"] != "PASS":
        raise OpError(409, "NEEDS_PASSING_INSPECTION", "A passing inspection is required before approval")
    if q1("SELECT 1 FROM approvals WHERE batch_id=? AND decision='PENDING'", (bid,)):
        raise OpError(409, "ALREADY_PENDING", "An approval request is already waiting")
    with tx() as c:
        c.execute("INSERT INTO approvals(batch_id,kind,requested_by,requested_at,inspection_id,decision) VALUES(?,?,?,?,?,?)",
                  (bid, "HARVEST", actor, iso(), inspection_id, "PENDING"))
        c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)",
                  (bid, b["unit_id"], iso(), "APPROVAL_REQUESTED", json.dumps({"inspection": inspection_id}), actor))
        audit(c, actor, role, "APPROVAL_REQUESTED", "batch", b["code"], {"inspection": inspection_id}, ip)
    bus.publish("approval", {"code": b["code"]})
    return {"ok": True}


def decide_approval(aid, decision, note, actor, role, ip=""):
    ap = q1("SELECT * FROM approvals WHERE id=?", (aid,))
    if not ap or ap["decision"] != "PENDING":
        raise OpError(409, "NOT_PENDING")
    ins = q1("SELECT * FROM inspections WHERE id=?", (ap["inspection_id"],))
    if actor in (ap["requested_by"], ins["inspector"]):
        raise OpError(403, "MAKER_CHECKER", "You inspected or requested this batch - a different person must approve (maker-checker)")
    if decision == "REJECTED" and len((note or "").strip()) < 8:
        raise OpError(400, "REASON_REQUIRED", "Write why you are rejecting (8+ characters)")
    b = q1("SELECT * FROM batches WHERE id=?", (ap["batch_id"],))
    snap = snapshot(b, ap["inspection_id"])
    fp = sha(snap)
    with tx() as c:
        c.execute("UPDATE approvals SET approver=?, decided_at=?, decision=?, note=?, fingerprint=? WHERE id=?", (actor, iso(), decision, note, fp if decision == "APPROVED" else None, aid))
        if decision == "APPROVED":
            c.execute("UPDATE batches SET approved_by=?, approved_at=?, approval_fp=?, approval_snapshot=?, grade=? WHERE id=?",
                      (actor, iso(), fp, snap, ins["grade"], b["id"]))
            if b["stage"] == "CURING":
                c.execute("UPDATE batches SET stage='READY', stage_at=?, version=version+1 WHERE id=?", (iso(), b["id"]))
        c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)",
                  (b["id"], b["unit_id"], iso(), "APPROVAL", json.dumps({"decision": decision, "note": note, "fingerprint": fp[:16] if decision == "APPROVED" else None}), actor))
        if decision == "APPROVED":
            c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)",
                      (b["id"], b["unit_id"], iso(), "STAGE", json.dumps({"from": "CURING", "to": "READY"}), actor))
        audit(c, actor, role, "APPROVAL_" + decision, "batch", b["code"], {"fingerprint": fp if decision == "APPROVED" else None, "note": note}, ip)
    bus.publish("batch", {"code": b["code"], "stage": "READY" if decision == "APPROVED" else b["stage"]})
    return {"ok": True, "fingerprint": fp if decision == "APPROVED" else None}


def harvest(bid, final_kg, via, actor, role, ip=""):
    b = q1("SELECT * FROM batches WHERE id=?", (bid,))
    if not b or b["stage"] != "READY":
        raise OpError(409, "NOT_READY", "Only a READY (approved) batch can be harvested")
    if approval_check(b)["state"] != "VALID":
        raise OpError(409, "APPROVAL_OUTDATED", "The approval no longer matches the record - re-inspect and re-approve")
    fk = float(final_kg or 0)
    if not (0.2 <= fk <= (b["start_kg"] or 999)):
        raise OpError(400, "BAD_WEIGHT", "Final weight must be positive and below the incoming weight")
    pred = engine.predict_output(b["start_kg"], yield_history())
    with tx() as c:
        c.execute("UPDATE batches SET final_kg=?, stage='HARVESTED', stage_at=?, version=version+1, updated_at=? WHERE id=?", (fk, iso(), iso(), bid))
        c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)",
                  (bid, b["unit_id"], iso(), "HARVEST", json.dumps({"final_kg": fk, "via": via, "predicted_kg": pred["kg"], "yield": round(fk / b["start_kg"], 3)}), actor))
        audit(c, actor, role, "HARVEST", "batch", b["code"], {"final_kg": fk, "predicted": pred["kg"]}, ip)
    bus.publish("batch", {"code": b["code"], "stage": "HARVESTED"})
    return {"ok": True, "final_kg": fk, "predicted": pred, "learning": "This measured yield now feeds every future output prediction."}


def add_note(bid, unit_id, text, lang, actor, role):
    p = engine.parse_note(text)
    with tx() as c:
        c.execute("INSERT INTO notes(batch_id,unit_id,at,lang,text,observations,method,by_user) VALUES(?,?,?,?,?,?,?,?)",
                  (bid, unit_id, iso(), lang, text[:800], json.dumps(p), p["method"], actor))
        if bid:
            c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)",
                      (bid, unit_id, iso(), "NOTE", json.dumps({"text": text[:200], "observations": p["observations"]}), actor))
        audit(c, actor, role, "NOTE", "batch", bid, {"observations": p["observations"]})
    s = {"odour": "ODOUR" in p["observations"], "pests": "PESTS" in p["observations"], "plastic": "PLASTIC" in p["observations"]}
    lr = last_reading(unit_id) if unit_id else None
    b = q1("SELECT * FROM batches WHERE id=?", (bid,)) if bid else None
    recs = engine.recommend({"mass_kg": (lr or {}).get("weight_kg") or 20, "moisture": (lr or {}).get("moisture_pct"), "temp": (lr or {}).get("temp_c"),
                             "stage": b["stage"] if b else "ACTIVE", "minutes_since_stir": minutes_since(unit_id, "STIR") if unit_id else None, **s})
    conflict = None
    if lr and lr["moisture_pct"] is not None:
        if "WET" in p["observations"] and lr["moisture_pct"] < 45:
            conflict = f"Note says wet but the sensor reads {lr['moisture_pct']}% - check the probe placement."
        if "DRY" in p["observations"] and lr["moisture_pct"] > 60:
            conflict = f"Note says dry but the sensor reads {lr['moisture_pct']}% - check the probe placement."
    return {"parsed": p, "recommendations": recs, "sensor_conflict": conflict}


# ================================================================ inventory / marketplace
def pack_lot(bid, bag_kg, actor, role, ip=""):
    b = q1("SELECT * FROM batches WHERE id=?", (bid,))
    if not b or b["stage"] != "HARVESTED":
        raise OpError(409, "NOT_HARVESTED", "Pack only harvested batches")
    if q1("SELECT 1 FROM lots WHERE batch_id=?", (bid,)):
        raise OpError(409, "ALREADY_PACKED", "This batch is already packed")
    n = (scalar("SELECT COUNT(*) FROM lots") or 0) + 1
    code = f"LOT-{n:04d}"
    bag = float(bag_kg or 5)
    with tx() as c:
        c.execute("INSERT INTO lots(code,batch_id,kg,kg_left,bag_kg,bags,grade,packed_at,status,by_user) VALUES(?,?,?,?,?,?,?,?,?,?)",
                  (code, bid, b["final_kg"], b["final_kg"], bag, int(b["final_kg"] // bag), b["grade"], iso(), "AVAILABLE", actor))
        c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)",
                  (bid, b["unit_id"], iso(), "PACKED", json.dumps({"lot": code, "kg": b["final_kg"], "bags": int(b["final_kg"] // bag)}), actor))
        audit(c, actor, role, "PACKED", "lot", code, {"kg": b["final_kg"]}, ip)
    return q1("SELECT * FROM lots WHERE code=?", (code,))


def create_listing(lot_id, price, actor, role, ip=""):
    lot = q1("SELECT * FROM lots WHERE id=?", (lot_id,))
    if not lot or lot["kg_left"] <= 0:
        raise OpError(409, "NOTHING_LEFT", "Lot has no stock")
    b = q1("SELECT * FROM batches WHERE id=?", (lot["batch_id"],))
    if approval_check(b)["state"] != "VALID":
        raise OpError(409, "NOT_APPROVED", "Only approved, inspected batches can be listed")
    if q1("SELECT 1 FROM listings WHERE lot_id=? AND status='OPEN'", (lot_id,)):
        raise OpError(409, "ALREADY_LISTED")
    ip_ = engine.indicative_price(lot["grade"], lot["kg_left"])
    pr = float(price) if price else ip_["per_kg"]
    with tx() as c:
        c.execute("INSERT INTO listings(lot_id,batch_id,kg_listed,price_per_kg,price_basis,grade,status,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                  (lot_id, lot["batch_id"], lot["kg_left"], pr, "set by seller" if price else ip_["basis"], lot["grade"], "OPEN", actor, iso()))
        audit(c, actor, role, "LISTED", "lot", lot["code"], {"kg": lot["kg_left"], "price": pr}, ip)
    return {"ok": True}


def place_order(listing_id, buyer_id, kg, actor, idem, ip=""):
    lst = q1("SELECT * FROM listings WHERE id=? AND status='OPEN'", (listing_id,))
    if not lst:
        raise OpError(404, "NO_LISTING", "Listing is closed")
    kg = round(float(kg or 0), 1)
    if kg < 1:
        raise OpError(400, "MIN_QTY", "Minimum order is 1 kg")
    n = (scalar("SELECT COUNT(*) FROM orders") or 0) + 1
    try:
        with tx() as c:
            if idem and c.execute("SELECT 1 FROM orders WHERE idem_key=?", (idem,)).fetchone():
                return {"duplicate": True, "order": q1("SELECT * FROM orders WHERE idem_key=?", (idem,))}
            left = c.execute("SELECT kg_left FROM lots WHERE id=?", (lst["lot_id"],)).fetchone()[0]
            if kg > left + 1e-6:
                raise OpError(409, "NOT_ENOUGH", f"Only {left} kg left in this lot")
            c.execute("UPDATE lots SET kg_left=ROUND(kg_left-?,2), status=CASE WHEN kg_left-?<0.5 THEN 'RESERVED' ELSE status END WHERE id=?", (kg, kg, lst["lot_id"]))
            code = f"ORD-{n:04d}"
            while c.execute("SELECT 1 FROM orders WHERE code=?", (code,)).fetchone():
                n += 1
                code = f"ORD-{n:04d}"
            c.execute("""INSERT INTO orders(code,listing_id,lot_id,buyer_id,kg,price_per_kg,amount,status,delivery,idem_key,created_by,created_at,updated_at)
                         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""", (code, listing_id, lst["lot_id"], buyer_id, kg, lst["price_per_kg"], round(kg * lst["price_per_kg"], 2), "PLACED",
                                                              "Tempo drop", idem, actor, iso(), iso()))
            c.execute("UPDATE listings SET kg_listed=(SELECT kg_left FROM lots WHERE id=?) WHERE id=?", (lst["lot_id"], listing_id))
            audit(c, actor, "BUYER" if actor.startswith("buyer:") else "OPERATOR", "ORDER_PLACED", "order", code, {"kg": kg, "listing": listing_id}, ip)
    except OpError:
        raise
    bus.publish("order", {"code": code, "kg": kg, "buyer": buyer_id})
    return {"order": q1("SELECT * FROM orders WHERE code=?", (code,))}


ORDER_FLOW = {"PLACED": ["CONFIRMED", "CANCELLED"], "CONFIRMED": ["CANCELLED"], "PAID": ["DISPATCHED"], "DISPATCHED": ["DELIVERED"], "DELIVERED": [], "CANCELLED": []}


def order_status(oid, to, actor, role, ip=""):
    o = q1("SELECT * FROM orders WHERE id=?", (oid,))
    if not o:
        raise OpError(404, "NOT_FOUND")
    if to == "PAID":
        raise OpError(409, "GATEWAY_ONLY", "PAID is set only by a verified gateway webhook")
    if to not in ORDER_FLOW.get(o["status"], []):
        raise OpError(409, "ILLEGAL", f"{o['status']} -> {to} is not allowed")
    with tx() as c:
        c.execute("UPDATE orders SET status=?, updated_at=? WHERE id=?", (to, iso(), oid))
        if to == "CANCELLED":
            c.execute("UPDATE lots SET kg_left=ROUND(kg_left+?,2), status='AVAILABLE' WHERE id=?", (o["kg"], o["lot_id"]))
        audit(c, actor, role, "ORDER_" + to, "order", o["code"], {}, ip)
    bus.publish("order", {"code": o["code"], "status": to})
    return {"ok": True}


def record_reuse(lot_id, kg, purpose, actor, role, ip=""):
    lot = q1("SELECT * FROM lots WHERE id=?", (lot_id,))
    kg = round(float(kg or 0), 1)
    if not lot or kg <= 0 or kg > lot["kg_left"]:
        raise OpError(400, "BAD_QTY", f"Between 0.1 and {lot['kg_left'] if lot else 0} kg")
    with tx() as c:
        c.execute("INSERT INTO reuse(lot_id,kg,purpose,at,by_user) VALUES(?,?,?,?,?)", (lot_id, kg, purpose or "Society garden", iso(), actor))
        c.execute("UPDATE lots SET kg_left=ROUND(kg_left-?,2) WHERE id=?", (kg, lot_id))
        c.execute("UPDATE listings SET kg_listed=(SELECT kg_left FROM lots WHERE id=?) WHERE lot_id=? AND status='OPEN'", (lot_id, lot_id))
        c.execute("INSERT INTO events(batch_id,at,kind,detail,actor) VALUES(?,?,?,?,?)", (lot["batch_id"], iso(), "REUSED", json.dumps({"kg": kg, "purpose": purpose}), actor))
        audit(c, actor, role, "REUSE", "lot", lot["code"], {"kg": kg, "purpose": purpose}, ip)
    return {"ok": True}


# ---------------- payments: paid only after a signed gateway webhook
def sign(body):
    return hmac.new(C.GATEWAY_WEBHOOK_SECRET.encode(), body, hashlib.sha256).hexdigest()


def start_payment(oid, method, actor):
    o = q1("SELECT * FROM orders WHERE id=?", (oid,))
    if not o or o["status"] not in ("PLACED", "CONFIRMED"):
        raise OpError(409, "NOT_PAYABLE", "Order is not awaiting payment")
    ex = q1("SELECT * FROM payments WHERE order_id=? AND status='INITIATED'", (oid,))
    if ex:
        return {"payment": ex, "upi": upi_intent(o)}
    gor = "order_" + secrets.token_hex(6)
    with tx() as c:
        c.execute("INSERT INTO payments(order_id,amount,method,status,gateway,gateway_order,created_at) VALUES(?,?,?,?,?,?,?)",
                  (oid, o["amount"], method or "UPI", "INITIATED", "razorpay-test" if integrations.razorpay_enabled() else "compostiq-sandbox", gor, iso()))
        audit(c, actor, "BUYER", "PAYMENT_STARTED", "order", o["code"], {"amount": o["amount"], "gateway_order": gor})
    pay = q1("SELECT * FROM payments WHERE gateway_order=?", (gor,))
    out = {"payment": pay, "upi": upi_intent(o)}
    if integrations.razorpay_enabled():
        try:
            link = integrations.razorpay_link(o["amount"], gor, f"CompostIQ compost {o['code']}", C.PUBLIC_URL + "/buyer.html")
            out["razorpay_url"] = link.get("short_url")
        except Exception as e:
            out["razorpay_error"] = str(e)
    return out


def upi_intent(o):
    import urllib.parse
    return "upi://pay?" + urllib.parse.urlencode({"pa": C.UPI_VPA, "pn": "CompostIQ Compost", "am": f"{o['amount']:.2f}", "cu": "INR", "tn": o["code"]})


def sandbox_checkout(gateway_order, outcome="success"):
    """The sandbox 'gateway' posts a SIGNED webhook back, exactly like Razorpay would - the app never marks paid by itself."""
    def fire():
        time.sleep(1.2)
        pay = q1("SELECT * FROM payments WHERE gateway_order=?", (gateway_order,))
        if not pay:
            return
        body = json.dumps({"event": "payment.captured" if outcome == "success" else "payment.failed", "event_id": "evt_" + secrets.token_hex(8),
                           "payload": {"order_id": gateway_order, "payment_id": "sbx_pay_" + secrets.token_hex(7), "amount": int(round(pay["amount"] * 100))}}).encode()
        try:
            handle_webhook(body, sign(body), "compostiq-sandbox")
        except Exception as e:
            print("[sandbox webhook]", e)
    if C.SERVERLESS:
        _fire_now(gateway_order, outcome)
    else:
        threading.Thread(target=fire, daemon=True).start()
    return {"ok": True, "note": "Sandbox gateway will post a signed webhook in ~1 s"}


def _fire_now(gateway_order, outcome):
    pay = q1("SELECT * FROM payments WHERE gateway_order=?", (gateway_order,))
    if not pay:
        return
    body = json.dumps({"event": "payment.captured" if outcome == "success" else "payment.failed", "event_id": "evt_" + secrets.token_hex(8),
                       "payload": {"order_id": gateway_order, "payment_id": "sbx_pay_" + secrets.token_hex(7), "amount": int(round(pay["amount"] * 100))}}).encode()
    handle_webhook(body, sign(body), "compostiq-sandbox")


def handle_webhook(raw, signature, source="compostiq-sandbox"):
    ok = bool(signature) and hmac.compare_digest(sign(raw), signature)
    try:
        d = json.loads(raw.decode())
    except Exception:
        d = {}
    evid = d.get("event_id") or sha(raw.decode(errors="ignore"))[:20]
    with tx() as c:
        if c.execute("SELECT 1 FROM webhook_events WHERE event_id=?", (evid,)).fetchone():
            return {"ok": True, "duplicate": True}
        c.execute("INSERT INTO webhook_events VALUES(?,?,?,?,?,?)", (evid, source, iso(), 1 if ok else 0, "pending", raw.decode(errors="ignore")[:2000]))
        if not ok:
            c.execute("UPDATE webhook_events SET outcome='REJECTED_SIGNATURE' WHERE event_id=?", (evid,))
            audit(c, source, "GATEWAY", "WEBHOOK_REJECTED", "webhook", evid, {"reason": "bad signature"})
            raise OpError(401, "BAD_SIGNATURE", "Webhook signature invalid - nothing was marked paid")
        pl = d.get("payload", {})
        pay = c.execute("SELECT * FROM payments WHERE gateway_order=?", (pl.get("order_id"),)).fetchone()
        if not pay:
            c.execute("UPDATE webhook_events SET outcome='UNKNOWN_ORDER' WHERE event_id=?", (evid,))
            return {"ok": False, "reason": "unknown order"}
        pay = dict(pay)
        if pay["status"] == "VERIFIED":
            c.execute("UPDATE webhook_events SET outcome='ALREADY_VERIFIED' WHERE event_id=?", (evid,))
            return {"ok": True, "duplicate": True}
        if d.get("event") != "payment.captured":
            c.execute("UPDATE payments SET status='FAILED' WHERE id=?", (pay["id"],))
            c.execute("UPDATE webhook_events SET outcome='FAILED' WHERE event_id=?", (evid,))
            return {"ok": True, "status": "FAILED"}
        if int(pl.get("amount", -1)) != int(round(pay["amount"] * 100)):
            c.execute("UPDATE payments SET status='EXCEPTION' WHERE id=?", (pay["id"],))
            c.execute("UPDATE webhook_events SET outcome='AMOUNT_MISMATCH' WHERE event_id=?", (evid,))
            audit(c, source, "GATEWAY", "PAYMENT_EXCEPTION", "payment", pay["id"], {"reason": "amount mismatch"})
            return {"ok": False, "reason": "amount mismatch - held for reconciliation"}
        rc = f"RCPT-{pay['id']:05d}"
        c.execute("UPDATE payments SET status='VERIFIED', gateway_ref=?, receipt_no=?, verified_at=? WHERE id=?", (pl.get("payment_id"), rc, iso(), pay["id"]))
        c.execute("UPDATE orders SET status='PAID', updated_at=? WHERE id=?", (iso(), pay["order_id"]))
        o = dict(c.execute("SELECT * FROM orders WHERE id=?", (pay["order_id"],)).fetchone())
        lot = dict(c.execute("SELECT * FROM lots WHERE id=?", (o["lot_id"],)).fetchone())
        c.execute("INSERT INTO events(batch_id,at,kind,detail,actor) VALUES(?,?,?,?,?)",
                  (lot["batch_id"], iso(), "SOLD", json.dumps({"order": o["code"], "kg": o["kg"], "receipt": rc}), "gateway"))
        c.execute("UPDATE webhook_events SET outcome='VERIFIED' WHERE event_id=?", (evid,))
        audit(c, source, "GATEWAY", "PAYMENT_VERIFIED", "order", o["code"], {"amount": pay["amount"], "ref": pl.get("payment_id"), "receipt": rc})
    bus.publish("payment", {"order": o["code"], "amount": pay["amount"], "receipt": rc})
    return {"ok": True, "status": "VERIFIED", "receipt": rc}


# ================================================================ dashboards
def society_filter(user, alias="u"):
    if user["role"] in ("SOCIETY_ADMIN", "OPERATOR") and user.get("society_id"):
        return f" AND {alias}.society_id=?", [user["society_id"]]
    return "", []


def overview(user):
    sw, sa = society_filter(user)
    units = q("SELECT u.*, s.name society, s.area, s.lat, s.lon, s.pilot FROM units u JOIN societies s ON s.id=u.society_id WHERE 1=1" + sw + " ORDER BY s.pilot DESC, u.id", sa)
    out_units = []
    for u in units:
        st = unit_status(u)
        drum, cure = last_reading(u["id"], "DRUM"), last_reading(u["id"], "CURE")
        ab = current_batch(u["id"], "DRUM")
        cb = current_batch(u["id"], "CURE")
        out_units.append({"id": u["id"], "name": u["name"], "society": u["society"], "area": u["area"], "lat": u["lat"], "lon": u["lon"], "pilot": u["pilot"], **st,
                          "rssi": u["rssi"], "lid_open": u["lid_open"], "motor_fault": u["motor_fault"], "fw": u["fw"], "auto_stir": u["auto_stir"], "auto_spray": u["auto_spray"],
                          "stir_interval_h": u["stir_interval_h"], "drum": drum, "cure": cure, "active_batch": ab and {k: ab[k] for k in ("id", "code", "start_kg", "collected_at", "maturity", "intake_closed_at")},
                          "curing_batch": cb and {k: cb[k] for k in ("id", "code", "maturity", "maturity_band", "eta_days")},
                          "minutes_since_stir": minutes_since(u["id"], "STIR"), "transport": u["transport"]})
    bsw, bsa = society_filter(user, "b")
    pipeline = {r["stage"]: r["n"] for r in q("SELECT stage, COUNT(*) n FROM batches b WHERE 1=1" + bsw + " GROUP BY stage", bsa)}
    alerts = q("SELECT a.* FROM alerts a JOIN units u ON u.id=a.unit_id WHERE a.state<>'RESOLVED'" + sw + " ORDER BY a.at DESC LIMIT 40", sa)
    imp = impact_numbers(user)
    pend = q("SELECT ap.*, b.code FROM approvals ap JOIN batches b ON b.id=ap.batch_id WHERE ap.decision='PENDING'" + bsw, bsa)
    return {"units": out_units, "pipeline": pipeline, "alerts": alerts, "impact": imp, "pending_approvals": pend,
            "today": {"intake_kg": scalar("SELECT COALESCE(SUM(accepted_kg),0) FROM intakes i JOIN batches b ON b.id=i.batch_id WHERE i.at>=?" + bsw, [iso(today_start())] + bsa),
                      "readings": scalar("SELECT COUNT(*) FROM readings r JOIN units u ON u.id=r.unit_id WHERE r.at>=?" + sw, [iso(today_start())] + sa),
                      "actions": scalar("SELECT COUNT(*) FROM actions a JOIN units u ON u.id=a.unit_id WHERE a.requested_at>=?" + sw, [iso(today_start())] + sa)}}


def impact_numbers(user=None):
    sw, sa = society_filter(user, "b") if user else ("", [])
    processed = scalar("SELECT COALESCE(SUM(i.accepted_kg),0) FROM intakes i JOIN batches b ON b.id=i.batch_id WHERE 1=1" + sw, sa) or 0
    produced = scalar("SELECT COALESCE(SUM(final_kg),0) FROM batches b WHERE stage='HARVESTED'" + sw, sa) or 0
    reused = scalar("SELECT COALESCE(SUM(r.kg),0) FROM reuse r JOIN lots l ON l.id=r.lot_id JOIN batches b ON b.id=l.batch_id WHERE 1=1" + sw, sa) or 0
    sold = scalar("SELECT COALESCE(SUM(o.kg),0) FROM orders o JOIN lots l ON l.id=o.lot_id JOIN batches b ON b.id=l.batch_id WHERE o.status IN ('PAID','DISPATCHED','DELIVERED')" + sw, sa) or 0
    revenue = scalar("SELECT COALESCE(SUM(p.amount),0) FROM payments p JOIN orders o ON o.id=p.order_id JOIN lots l ON l.id=o.lot_id JOIN batches b ON b.id=l.batch_id WHERE p.status='VERIFIED'" + sw, sa) or 0
    out = engine.impact(processed, produced, reused, sold)
    out["measured"]["revenue_verified_rs"] = round(revenue, 2)
    out["measured"]["contaminants_removed_kg"] = round(scalar("SELECT COALESCE(SUM(i.rejected_kg),0) FROM intakes i JOIN batches b ON b.id=i.batch_id WHERE 1=1" + sw, sa) or 0, 1)
    return out
