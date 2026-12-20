"""Compost physics simulator + labelled DEMO dataset.

Why it exists: judges must see a living system even without our physical unit on the table. Every simulated reading is stored with
source='SIM' and goes through the SAME ingest path as a real ESP32 packet (validation, anomaly checks, alerts, auto-actions).
The moment a real device posts signed readings for a unit, the simulator stops driving that unit.

The model (per chamber): temperature follows the classic composting curve (mesophilic rise -> thermophilic plateau -> decline ->
curing to ambient), dips when stirred and re-heats while the pile is still active; moisture drifts with evaporation and responds to
water (mass balance) and dry material; mass decays as organic matter mineralises. Mumbai ambient has a day/night cycle."""
import hashlib
import json
import math
import random
import threading
from datetime import timedelta

from . import config as C
from . import engine
from .db import q, q1, scalar, set_setting, tx
from .security import audit, enc, hash_password, iso, now, new_token, sha

LOCK = threading.Lock()
STATE = {}          # (unit, chamber) -> {"m": moisture, "dT": temp offset, "last_stir": dt, "inj": {...}}
SEQ = {}


def ambient(at):
    h = at.hour + at.minute / 60
    return round(28.0 + 3.2 * math.sin(2 * math.pi * (h - 9) / 24), 2)


def temp_curve(age, amb, peak):
    if age < 0:
        return amb
    if age < 3:
        x = age / 3
        return amb + (peak - amb) * (x * x * (3 - 2 * x))
    if age < 10:
        return peak - 0.35 * (age - 3)
    if age < 16:
        return (peak - 2.45) + ((41.0) - (peak - 2.45)) * (age - 10) / 6
    return amb + 1.2 + (41.0 - amb - 1.2) * math.exp(-(age - 16) / 4.5)


def moist_curve(age):
    if age < 10:
        return 63 - 1.0 * age
    if age < 16:
        return 53 - 0.6 * (age - 10)
    return max(40.0, 49.4 - 0.35 * (age - 16))


def mass_at(age, start_kg, intake_days=7):
    if age < intake_days:
        return start_kg * (0.25 + 0.75 * age / intake_days) * (1 - 0.02 * age)
    a2 = age - intake_days
    return start_kg * (0.30 + 0.70 * math.exp(-a2 / 9.0)) * 0.86


def stir_effect(mins_since):
    if mins_since is None or mins_since < 0:
        return 0.0
    if mins_since < 30:
        return -3.5 * (1 - mins_since / 30) - 0.5
    if mins_since < 240:
        return 2.2 * math.sin(math.pi * (mins_since - 30) / 210)
    return 0.0


# ---------------------------------------------------------------- live model step
def model_reading(unit, chamber, batch, at, peak=60.0):
    key = (unit["id"], chamber)
    st = STATE.setdefault(key, {"m": None, "last_stir": None, "inj": {}})
    age = (at - _dt(batch["collected_at"])).total_seconds() / 86400
    amb = ambient(at)
    nat_m = moist_curve(age)
    if st["m"] is None:
        last = q1("SELECT moisture_pct FROM readings WHERE unit_id=? AND chamber=? ORDER BY id DESC LIMIT 1", (unit["id"], chamber))
        st["m"] = last["moisture_pct"] if last and last["moisture_pct"] is not None else nat_m
    inj = st["inj"]
    target = nat_m + inj.get("moist_shift", 0)
    st["m"] += (target - st["m"]) * 0.015 + random.gauss(0, 0.12)
    st["m"] = engine.clamp(st["m"], 18, 85)
    mins = (at - st["last_stir"]).total_seconds() / 60 if st["last_stir"] else None
    active = batch["stage"] == "ACTIVE"
    t = temp_curve(age, amb, peak) + (stir_effect(mins) if active else 0) + inj.get("temp_shift", 0) + random.gauss(0, 0.18)
    if st["m"] > 68:
        t -= (st["m"] - 68) * 0.4                      # waterlogged piles cool down (anaerobic)
    w = None
    if chamber == "DRUM":
        w = round(mass_at(age, batch["start_kg"] or 30) + random.gauss(0, 0.04), 2)
    raw = int(unit["moist_dry_raw"] - st["m"] / 100 * (unit["moist_dry_raw"] - unit["moist_wet_raw"]) + random.gauss(0, 4))
    r = {"temp_c": round(t, 2), "moist_raw": raw, "weight_kg": w, "rssi": -58 - random.randint(0, 9)}
    if inj.get("fault") == "TEMP":
        r["temp_c"] = -127.0
    if inj.get("fault") == "MOIST":
        r["moist_raw"] = 4095
    return r


def apply_action(unit_id, chamber, kind, amount, mass_kg):
    """What the physical unit would do to the pile (SIM units only)."""
    st = STATE.setdefault((unit_id, chamber), {"m": None, "last_stir": None, "inj": {}})
    if st["m"] is None:
        st["m"] = 55.0
    if kind == "STIR":
        st["last_stir"] = now()
        st["m"] -= 0.6
    elif kind == "SPRAY" and amount:
        M = max(1.0, mass_kg or 20)
        st["m"] = (st["m"] / 100 * M + amount / 1000) / (M + amount / 1000) * 100
        st["inj"]["moist_shift"] = min(st["inj"].get("moist_shift", 0) + 2.0, 8)
        if st["inj"].get("moist_shift", 0) < 0:
            st["inj"]["moist_shift"] = st["inj"]["moist_shift"] + (amount / 40)
    elif kind == "DRY_ADD" and amount:
        M = max(1.0, mass_kg or 20)
        d = engine.RULES["dry_material_moist"]
        st["m"] = (st["m"] / 100 * M + d * amount) / (M + amount) * 100
        if st["inj"].get("moist_shift", 0) > 0:
            st["inj"]["moist_shift"] = max(0, st["inj"]["moist_shift"] - amount * 6)
    elif kind == "AIRFLOW":
        st["inj"]["temp_shift"] = min(0, st["inj"].get("temp_shift", 0) + 6)
    return round(st["m"], 1)


def inject(unit_id, kind):
    """Demo buttons: make the world misbehave so the safety and AI layers have something to catch."""
    st = STATE.setdefault((unit_id, "DRUM"), {"m": None, "last_stir": None, "inj": {}})
    inj = st["inj"]
    if kind == "dry":
        inj["moist_shift"] = -18
        if st["m"] is not None:
            st["m"] -= 10
    elif kind == "wet":
        inj["moist_shift"] = 16
        if st["m"] is not None:
            st["m"] += 12
    elif kind == "hot":
        inj["temp_shift"] = 17
    elif kind == "fault":
        inj["fault"] = "TEMP"
    elif kind == "moist_fault":
        inj["fault"] = "MOIST"
    elif kind == "clear":
        st["inj"] = {}
    return st["inj"]


def _dt(s):
    from datetime import datetime
    return datetime.fromisoformat(s)


# ---------------------------------------------------------------- demo dataset
SOCIETIES = [  # invented society names at real Mumbai localities - labelled DEMO everywhere
    ("S01", "Neelkanth Heights CHS", "Powai", 19.1197, 72.9050, 168, "A,B,C,D", 1),
    ("S02", "Sagar Darshan CHS", "Chembur", 19.0522, 72.8994, 96, "A,B", 0),
    ("S03", "Gulmohar Residency", "Andheri East", 19.1136, 72.8697, 132, "A,B,C", 0),
    ("S04", "Shanti Kunj CHS", "Dadar West", 19.0213, 72.8424, 72, "A,B", 0),
    ("S05", "Palm Grove Towers", "Ghatkopar East", 19.0790, 72.9080, 210, "A,B,C,D,E", 0),
    ("S06", "Vasundhara Enclave", "Borivali West", 19.2307, 72.8567, 144, "A,B,C", 0),
]
BUYERS = [  # invented buyers at real localities - labelled DEMO
    ("B01", "Green Leaf Nursery", "Nursery", "Powai", 19.1265, 72.9168, 120, 18, "B", "hi"),
    ("B02", "Aarey Organic Growers Group", "Farmer group", "Goregaon East", 19.1550, 72.8810, 400, 12, "C", "mr"),
    ("B03", "Kalina Terrace Gardeners", "Terrace gardeners", "Santacruz East", 19.0760, 72.8640, 40, 22, "B", "en"),
    ("B04", "Ward S Garden Department (demo)", "Municipal garden", "Bhandup West", 19.1440, 72.9370, 600, 10, "C", "mr"),
    ("B05", "Urban Roots Landscaping", "Landscaper", "Vikhroli West", 19.1100, 72.9270, 250, 15, "B", "en"),
    ("B06", "Rooftop Farms Co.", "Urban farm", "Lower Parel", 18.9960, 72.8300, 90, 20, "A", "en"),
    ("B07", "Shahapur Kisan FPO", "Farmer producer org", "Shahapur, Thane", 19.4500, 73.3300, 1500, 9, "C", "mr"),
]


def _rng(seed):
    return random.Random(seed)


def gen_history(unit, chamber, batch, t0, t1, step_min, peak, rnd, stirs):
    """Readings for one chamber from t0 to t1 using the same physics, with recorded stirs."""
    rows, m = [], None
    t = t0
    seq = SEQ.get((unit["id"], chamber), 0)
    si = 0
    last_stir = None
    while t <= t1:
        age = (t - _dt(batch["collected_at"])).total_seconds() / 86400
        amb = ambient(t)
        while si < len(stirs) and stirs[si] <= t:
            last_stir = stirs[si]
            si += 1
        mins = (t - last_stir).total_seconds() / 60 if last_stir else None
        nat = moist_curve(age)
        m = nat if m is None else m + (nat - m) * 0.08 + rnd.gauss(0, 0.35)
        active_now = age < 14
        tc = temp_curve(age, amb, peak) + (stir_effect(mins) if active_now else 0) + rnd.gauss(0, 0.25)
        w = round(mass_at(age, batch["start_kg"]) + rnd.gauss(0, 0.05), 2) if chamber == "DRUM" else None
        raw = int(unit["moist_dry_raw"] - m / 100 * (unit["moist_dry_raw"] - unit["moist_wet_raw"]))
        seq += 1
        rows.append((unit["id"], chamber, batch["id"], iso(t), seq, round(tc, 2), round(engine.clamp(m, 15, 90), 1), raw, w, -60 - rnd.randint(0, 8), "SIM", "[]"))
        t += timedelta(minutes=step_min)
    SEQ[(unit["id"], chamber)] = seq
    return rows


def load():
    """Create the full labelled demo world. Returns counts."""
    rnd = _rng(20261219)
    T = now().replace(second=0, microsecond=0)
    counts = {"societies": 0, "units": 0, "batches": 0, "readings": 0, "orders": 0}
    devices = {}
    with tx() as c:
        for sid, name, area, lat, lon, flats, wings, pilot in SOCIETIES:
            c.execute("INSERT OR IGNORE INTO societies VALUES(?,?,?,?,?,?,?,?,?,?,?)", (sid, name, area, "Mumbai", lat, lon, flats, wings, pilot, 1, iso()))
            uid = "U" + sid[1:]
            secret = new_token(24)
            devices[uid] = secret
            c.execute("""INSERT OR IGNORE INTO units(id,society_id,name,model,capacity_kg,secret_enc,key_hint,fw,mode,last_seen,rssi,transport,
                         stir_interval_h,stir_seconds,auto_stir,auto_spray,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                      (uid, sid, f"CompostIQ Unit {uid} - {area}", "CompostIQ-60 drum + curing tray", 60 if pilot else 45, enc(secret), secret[-4:],
                       "compostiq-fw 1.2.0", "SIM", iso(T), -61, "HTTP", 6, 45, 1, 1 if pilot else 0, iso()))
            counts["societies"] += 1
            counts["units"] += 1
        for bid, name, kind, area, lat, lon, demand, maxp, ming, lang in BUYERS:
            # serverless hosts run several short-lived copies of the demo world: derive the DEMO buyers' link tokens from the
            # deployment's session key so every copy issues the same /b/<token> (real buyers still get random tokens)
            tok = (hashlib.sha256(((C.env('COMPOSTIQ_SESSION_KEY') or 'compostiq-demo-session-key|' + C.ROOT) + '|buyer|' + bid).encode()).hexdigest()[:22]) if C.SERVERLESS else new_token(16)
            c.execute("""INSERT OR IGNORE INTO buyers(id,name,kind,area,lat,lon,demand_kg_month,max_price,min_grade,contact_enc,contact_masked,email,
                         token_hash,token_hint,lang,synthetic,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                      (bid, name, kind, area, lat, lon, demand, maxp, ming, enc("+9198200" + f"{rnd.randint(10000, 99999)}"), "+91 98xxxx" + f"{rnd.randint(1000, 9999)}",
                       f"{bid.lower()}@buyer.compostiq.demo", sha(tok), tok, lang, 1, iso()))
    # buyer tokens are needed for the demo links: keep them (demo only) in settings
    with tx() as c:
        toks = {r[0]: r[1] for r in c.execute("SELECT id, token_hint FROM buyers").fetchall()}
        set_setting(c, "demo_buyer_tokens", toks)

    plans = {
        "U01": [  # (code-suffix, collected_days_ago, start_kg, final stage, peak)
            (1, 61, 92.0, "HARVESTED", 61.5), (2, 47, 88.5, "HARVESTED", 60.2), (3, 40, 95.0, "HARVESTED", 62.0),
            (4, 37, 84.0, "READY", 59.4), (5, 23, 90.5, "CURING", 61.0), (6, 6, 58.0, "ACTIVE", 60.5)],
        "U02": [(1, 44, 52.0, "HARVESTED", 58.0), (2, 20, 55.0, "CURING", 57.5), (3, 8, 34.0, "ACTIVE", 59.0)],
        "U03": [(1, 41, 70.0, "HARVESTED", 60.0), (2, 25, 66.0, "CURING", 58.8), (3, 4, 30.0, "ACTIVE", 57.0)],
        "U04": [(1, 30, 41.0, "CURING", 56.5), (2, 10, 38.0, "ACTIVE", 58.0)],
        "U05": [(1, 50, 120.0, "HARVESTED", 62.5), (2, 33, 118.0, "READY", 61.0), (3, 19, 110.0, "CURING", 60.0), (4, 2, 24.0, "ACTIVE", 52.0)],
        "U06": [(1, 27, 80.0, "CURING", 59.0), (2, 12, 76.0, "ACTIVE", 60.0)],
    }
    code_n = 0
    harvested = []
    for uid, plan in plans.items():
        unit = q1("SELECT * FROM units WHERE id=?", (uid,))
        soc = q1("SELECT * FROM societies WHERE id=?", (unit["society_id"],))
        wings = soc["wings"].split(",")
        step = 30 if uid == "U01" else 60
        for n, ago, start, stage, peak in plan:
            code_n += 1
            code = f"MT-{code_n:04d}"
            col = T - timedelta(days=ago)
            closed = col + timedelta(days=7) if ago > 7 else None
            types = ["fruit peels", "vegetable peels", "tea leaves"] + (["flowers"] if rnd.random() < .5 else []) + (["eggshells"] if rnd.random() < .4 else [])
            with tx() as c:
                c.execute("""INSERT INTO batches(code,unit_id,society_id,chamber,source,waste_types,start_kg,collected_at,intake_closed_at,stage,stage_at,
                             synthetic,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                          (code, uid, soc["id"], "DRUM", "Wings " + ", ".join(wings), json.dumps(types), start if closed else 0, iso(col), iso(closed) if closed else None,
                           "ACTIVE", iso(col), 1, "demo-seed", iso(col), iso(col)))
                bid = c.execute("SELECT id FROM batches WHERE code=?", (code,)).fetchone()[0]
                # intakes over the intake window (load cell weighed, contaminants removed at the bin)
                days = min(7, ago)
                total = 0
                kg_target = start
                k = 0
                for d in range(int(days * 2)):
                    k += 1
                    wing = wings[d % len(wings)]
                    kg = round(kg_target / (days * 2) * rnd.uniform(.8, 1.2), 2)
                    rej = round(kg * rnd.choice([0, 0, 0, .02, .04]), 2)
                    cont = ["plastic"] if rej else []
                    at = col + timedelta(hours=12 * d + rnd.randint(0, 3))
                    c.execute("""INSERT INTO intakes(batch_id,unit_id,at,wing,flat_tag,kg,accepted_kg,rejected_kg,contaminants,waste_type,source,idem_key,by_user,synthetic)
                                 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (bid, uid, iso(at), wing, f"{wing}-bin", kg, round(kg - rej, 2), rej, json.dumps(cont),
                                                                           "mixed kitchen organics", "LOADCELL", f"seed-{code}-{k}", "demo-seed", 1))
                    c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor,auto) VALUES(?,?,?,?,?,?,?)",
                              (bid, uid, iso(at), "INTAKE", json.dumps({"wing": wing, "kg": round(kg - rej, 2), "rejected_kg": rej, "contaminants": cont}), "load cell", 1))
                    total += kg - rej
                if not closed:
                    c.execute("UPDATE batches SET start_kg=? WHERE id=?", (round(total, 2), bid))
                else:
                    c.execute("UPDATE batches SET start_kg=? WHERE id=?", (round(total, 2), bid))
                    c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)",
                              (bid, uid, iso(closed), "INTAKE_CLOSED", json.dumps({"start_kg": round(total, 2)}), "operator@compostiq.demo"))
            batch = q1("SELECT * FROM batches WHERE id=?", (bid,))
            # stirs every 6 h while active (auto), recorded as completed device actions
            end_active = col + timedelta(days=14) if ago > 14 else T
            stirs, s = [], col + timedelta(hours=5)
            while s < end_active:
                stirs.append(s)
                s += timedelta(hours=6)
            rows_drum = gen_history(unit, "DRUM", batch, col, min(end_active, T), step, peak, rnd, stirs)
            rows_cure = []
            if ago > 14:
                cure_end = T if stage in ("CURING",) else min(T, col + timedelta(days=min(ago, 36)))
                rows_cure = gen_history(unit, "CURE", batch, col + timedelta(days=14), cure_end, step * 2, peak, rnd, [])
            with tx() as c:
                c.executemany("INSERT OR IGNORE INTO readings(unit_id,chamber,batch_id,at,seq,temp_c,moisture_pct,moist_raw,weight_kg,rssi,source,flags) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                              rows_drum + rows_cure)
                for st in stirs[::4] if uid != "U01" else stirs:
                    c.execute("""INSERT INTO actions(unit_id,batch_id,kind,amount,unit_label,status,reason,requested_by,requested_at,sent_at,done_at,auto)
                                 VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""", (uid, bid, "STIR", 45, "s", "DONE", "schedule: every 6 h", "auto-scheduler", iso(st), iso(st), iso(st + timedelta(seconds=50)), 1))
                    c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor,auto) VALUES(?,?,?,?,?,?,?)",
                              (bid, uid, iso(st), "STIR", json.dumps({"seconds": 45, "trigger": "schedule"}), "auto-scheduler", 1))
                # a couple of moisture corrections with re-checks, so the trail shows the loop
                for frac in (0.35, 0.7):
                    at = col + timedelta(days=min(ago, 14) * frac)
                    if at >= T:
                        continue
                    kind = "SPRAY" if frac < .5 else "DRY_ADD"
                    amt = 300 if kind == "SPRAY" else 1.5
                    mb, ma = (41.5, 50.2) if kind == "SPRAY" else (66.8, 57.9)
                    c.execute("""INSERT INTO actions(unit_id,batch_id,kind,amount,unit_label,status,reason,requested_by,requested_at,sent_at,done_at,moisture_before,
                                 moisture_after,recheck_at,recheck_result,auto) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                              (uid, bid, kind, amt, "ml" if kind == "SPRAY" else "kg", "DONE" if kind == "SPRAY" else "MANUAL_DONE",
                               "moisture below band" if kind == "SPRAY" else "moisture above band", "operator@compostiq.demo", iso(at), iso(at), iso(at + timedelta(minutes=1)),
                               mb, ma, iso(at + timedelta(minutes=30)), f"moisture {mb}% -> {ma}% (improved)", 0))
                    c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)",
                              (bid, uid, iso(at), kind, json.dumps({"amount": amt, "before": mb}), "operator@compostiq.demo"))
                    c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor,auto) VALUES(?,?,?,?,?,?,?)",
                              (bid, uid, iso(at + timedelta(minutes=30)), "RECHECK", json.dumps({"before": mb, "after": ma, "verdict": "improved"}), "engine", 1))
                if ago > 14:
                    c.execute("UPDATE batches SET stage='CURING', stage_at=?, chamber='CURE' WHERE id=?", (iso(col + timedelta(days=14)), bid))
                    c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)",
                              (bid, uid, iso(col + timedelta(days=14)), "STAGE", json.dumps({"from": "ACTIVE", "to": "CURING", "why": "hot phase over: core below 41 C after 72 h+ at >=55 C"}),
                               "operator@compostiq.demo"))
                counts["readings"] += len(rows_drum) + len(rows_cure)
            if stage in ("READY", "HARVESTED"):
                insp_at = col + timedelta(days=min(ago - .6, 35))
                chk = {k: True for k, _, req in engine.INSPECTION_CHECKS if req}
                chk.update({"ph": True, "ph_value": round(rnd.uniform(6.9, 7.6), 1), "germination": True, "germination_pct": rnd.choice([84, 88, 91, 78])})
                g = engine.grade(chk)
                with tx() as c:
                    c.execute("INSERT INTO inspections(batch_id,at,inspector,checks,result,grade,notes,synthetic) VALUES(?,?,?,?,?,?,?,?)",
                              (bid, iso(insp_at), "operator@compostiq.demo", json.dumps(chk), g["result"], g["grade"], "Dark, crumbly, earthy smell. Sieved sample.", 1))
                    iid = c.execute("SELECT max(id) FROM inspections").fetchone()[0]
                    snap = json.dumps({"code": code, "inspection": iid, "grade": g["grade"], "start_kg": batch["start_kg"]}, sort_keys=True)
                    fp = sha(snap)
                    appr_at = insp_at + timedelta(hours=8)
                    c.execute("""INSERT INTO approvals(batch_id,kind,requested_by,requested_at,inspection_id,approver,decided_at,decision,note,fingerprint)
                                 VALUES(?,?,?,?,?,?,?,?,?,?)""", (bid, "HARVEST", "operator@compostiq.demo", iso(insp_at), iid, "operator2@compostiq.demo", iso(appr_at), "APPROVED",
                                                                   "Checked sample myself - agree with grade.", fp))
                    c.execute("UPDATE batches SET approved_by=?, approved_at=?, approval_fp=?, approval_snapshot=?, grade=? WHERE id=?",
                              ("operator2@compostiq.demo", iso(appr_at), fp, snap, g["grade"], bid))
                    c.execute("UPDATE batches SET stage='READY', stage_at=? WHERE id=?", (iso(appr_at), bid))
                    for at, kind, det, who in ((insp_at, "INSPECTION", {"result": g["result"], "grade": g["grade"]}, "operator@compostiq.demo"),
                                               (appr_at, "APPROVAL", {"decision": "APPROVED", "fingerprint": fp[:16]}, "operator2@compostiq.demo"),
                                               (appr_at, "STAGE", {"from": "CURING", "to": "READY"}, "operator2@compostiq.demo")):
                        c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)", (bid, uid, iso(at), kind, json.dumps(det), who))
            if stage == "HARVESTED":
                fin = round(batch["start_kg"] * rnd.uniform(.29, .36), 1)
                h_at = col + timedelta(days=min(ago - .2, 36))
                with tx() as c:
                    c.execute("UPDATE batches SET final_kg=?, stage='HARVESTED', stage_at=? WHERE id=?", (fin, iso(h_at), bid))
                    c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)",
                              (bid, uid, iso(h_at), "HARVEST", json.dumps({"final_kg": fin, "via": "load cell (tray)"}), "operator@compostiq.demo"))
                harvested.append((bid, code, fin, h_at, uid))
            counts["batches"] += 1

    # inventory, listings, orders, payments, reuse
    lot_n = order_n = 0
    for bid, code, fin, h_at, uid in harvested:
        lot_n += 1
        g = scalar("SELECT grade FROM batches WHERE id=?", (bid,))
        with tx() as c:
            c.execute("INSERT INTO lots(code,batch_id,kg,kg_left,bag_kg,bags,grade,packed_at,status,by_user,synthetic) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                      (f"LOT-{lot_n:04d}", bid, fin, fin, 5, int(fin // 5), g, iso(h_at + timedelta(hours=20)), "AVAILABLE", "operator@compostiq.demo", 1))
            lid = c.execute("SELECT max(id) FROM lots").fetchone()[0]
            c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)",
                      (bid, uid, iso(h_at + timedelta(hours=20)), "PACKED", json.dumps({"lot": f"LOT-{lot_n:04d}", "kg": fin, "bags": int(fin // 5)}), "operator@compostiq.demo"))
            price = engine.indicative_price(g, fin)["per_kg"]
            c.execute("INSERT INTO listings(lot_id,batch_id,kg_listed,price_per_kg,price_basis,grade,status,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                      (lid, bid, fin, price, "indicative table", g, "OPEN", "society@compostiq.demo", iso(h_at + timedelta(days=1))))
            lst = c.execute("SELECT max(id) FROM listings").fetchone()[0]
            reuse_kg = round(fin * rnd.uniform(.15, .3), 1)
            c.execute("INSERT INTO reuse(lot_id,kg,purpose,at,by_user,synthetic) VALUES(?,?,?,?,?,?)",
                      (lid, reuse_kg, "Society garden + potted plants (Wing A podium)", iso(h_at + timedelta(days=1, hours=3)), "society@compostiq.demo", 1))
            c.execute("UPDATE lots SET kg_left=ROUND(kg_left-?,2) WHERE id=?", (reuse_kg, lid))
            buyers = ["B01", "B03", "B05", "B06", "B02"]
            for j in range(2 if fin > 25 else 1):
                order_n += 1
                buyer = buyers[(order_n + j) % len(buyers)]
                kg = round(min(scalar("SELECT kg_left FROM lots WHERE id=?", (lid,)) * .45, 15 + rnd.random() * 10), 1)
                o_at = h_at + timedelta(days=2 + j)
                fresh = (T - o_at).days < 4
                status = "PAID" if fresh and j == 0 else "DELIVERED"
                c.execute("""INSERT INTO orders(code,listing_id,lot_id,buyer_id,kg,price_per_kg,amount,status,delivery,idem_key,created_by,created_at,updated_at,synthetic)
                             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (f"ORD-{order_n:04d}", lst, lid, buyer, kg, price, round(kg * price, 2), status,
                                                                    "Society pickup" if j else "Tempo drop", f"seed-ord-{order_n}", "buyer", iso(o_at), iso(o_at + timedelta(days=1)), 1))
                oid = c.execute("SELECT max(id) FROM orders").fetchone()[0]
                c.execute("UPDATE lots SET kg_left=ROUND(kg_left-?,2) WHERE id=?", (kg, lid))
                ref = "sbx_pay_" + sha(f"o{oid}")[:14]
                c.execute("""INSERT INTO payments(order_id,amount,method,status,gateway,gateway_order,gateway_ref,receipt_no,created_at,verified_at,synthetic)
                             VALUES(?,?,?,?,?,?,?,?,?,?,?)""", (oid, round(kg * price, 2), "UPI", "VERIFIED", "compostiq-sandbox", "order_" + sha(f"g{oid}")[:12], ref,
                                                              f"RCPT-{oid:05d}", iso(o_at), iso(o_at + timedelta(minutes=2)), 1))
                c.execute("INSERT INTO events(batch_id,unit_id,at,kind,detail,actor) VALUES(?,?,?,?,?,?)",
                          (bid, uid, iso(o_at), "SOLD", json.dumps({"order": f"ORD-{order_n:04d}", "kg": kg, "buyer": buyer}), "marketplace"))
                counts["orders"] += 1
            left = scalar("SELECT kg_left FROM lots WHERE id=?", (lid,))
            if left < 0.5:
                c.execute("UPDATE lots SET status='SOLD' WHERE id=?", (lid,))
                c.execute("UPDATE listings SET status='CLOSED' WHERE id=?", (lst,))
            else:
                c.execute("UPDATE listings SET kg_listed=? WHERE id=?", (left, lst))
    with tx() as c:
        set_setting(c, "demo", True)
        set_setting(c, "demo_loaded_at", iso())
        set_setting(c, "device_secrets_demo", {k: v for k, v in devices.items()})
        audit(c, "system", "SYSTEM", "DEMO_LOADED", "dataset", "demo", counts)
    import os
    from .db import DB_PATH
    with open(os.path.join(os.path.dirname(DB_PATH), "devices.local.json"), "w") as f:
        json.dump({k: {"secret": v} for k, v in devices.items()}, f, indent=1)
    return counts
