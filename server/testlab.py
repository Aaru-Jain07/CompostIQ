"""Test lab: labelled benchmarks that run the REAL engine and report honest scores (shown in the command centre and in CI).
  1. Interlock suite    - scenarios with the expected allow/refuse decision (safety must be 100 %).
  2. Moisture math      - does the recommended water / dry material actually land on target (mass balance closes)?
  3. Fault detection    - injected sensor faults (-127 C, 85 C reset, ADC rails, load-cell drop) vs clean readings.
  4. Maturity estimate  - 120 synthetic batch histories from the physics model labelled by age + cooling; 'ready to inspect' = estimate >= 70 %.
                          Synthetic labels: this proves internal consistency, NOT field accuracy - field validation needs real harvests.
  5. Indian-language notes - labelled operator notes in 8 languages -> expected observations."""
import random
from datetime import datetime, timedelta, timezone

from . import engine, sim

IST = timezone(timedelta(hours=5, minutes=30))

INTERLOCK_CASES = [
    ("STIR", {"online": True, "lid_open": 0, "motor_fault": 0, "minutes_since_stir": 400, "stirs_today": 2}, 45, True, "normal scheduled stir"),
    ("STIR", {"online": True, "lid_open": 1, "motor_fault": 0, "minutes_since_stir": 400, "stirs_today": 2}, 45, False, "lid open - hand safety"),
    ("STIR", {"online": True, "lid_open": 0, "motor_fault": 1, "minutes_since_stir": 400, "stirs_today": 2}, 45, False, "motor over-current"),
    ("STIR", {"online": True, "lid_open": 0, "motor_fault": 0, "minutes_since_stir": 5, "stirs_today": 2}, 45, False, "cooldown"),
    ("STIR", {"online": True, "lid_open": 0, "motor_fault": 0, "minutes_since_stir": 90, "stirs_today": 8}, 45, False, "daily limit"),
    ("STIR", {"online": False, "lid_open": 0, "motor_fault": 0, "minutes_since_stir": 400, "stirs_today": 0}, 45, False, "offline device"),
    ("STIR", {"online": True, "lid_open": 0, "motor_fault": 0, "minutes_since_stir": 400, "stirs_today": 0}, 300, False, "run time too long"),
    ("SPRAY", {"online": True, "moisture": 38, "stale_s": 60, "water_today_ml": 0, "spray_max_ml": 400, "water_day_max_ml": 1500}, 300, True, "dry pile, fresh reading"),
    ("SPRAY", {"online": True, "moisture": 58, "stale_s": 60, "water_today_ml": 0, "spray_max_ml": 400, "water_day_max_ml": 1500}, 300, False, "already wet - overwatering"),
    ("SPRAY", {"online": True, "moisture": 38, "stale_s": 3600, "water_today_ml": 0, "spray_max_ml": 400, "water_day_max_ml": 1500}, 300, False, "stale reading - never water blind"),
    ("SPRAY", {"online": True, "moisture": 38, "stale_s": 60, "water_today_ml": 1400, "spray_max_ml": 400, "water_day_max_ml": 1500}, 300, False, "daily water cap"),
    ("SPRAY", {"online": True, "moisture": 38, "stale_s": 60, "water_today_ml": 0, "spray_max_ml": 400, "water_day_max_ml": 1500}, 900, False, "per-spray cap"),
    ("SPRAY", {"online": True, "moisture": 38, "stale_s": 60, "temp_flags": ["MOISTURE_SENSOR_FAULT"], "water_today_ml": 0, "spray_max_ml": 400, "water_day_max_ml": 1500}, 200, False, "sensor fault"),
    ("SPRAY", {"online": True, "moisture": None, "stale_s": 60, "water_today_ml": 0, "spray_max_ml": 400, "water_day_max_ml": 1500}, 200, False, "no moisture value"),
]

NOTES = [
    ("खाद बहुत गीला है और बदबू आ रही है", {"WET", "ODOUR"}), ("bahut sukha hai, paani chahiye", {"DRY"}), ("कंपोस्ट कोरडे झाले आहे", {"DRY"}),
    ("drum me keede dikh rahe hai", {"PESTS"}), ("प्लास्टिक की थैली मिली बी विंग से", {"PLASTIC"}), ("खत ओला आहे, वास येतो", {"WET", "ODOUR"}),
    ("mitti jaisa ho gaya, taiyar lagta hai", {"READY"}), ("সার খুব ভেজা", {"WET"}), ("ఎరువు పొడిగా ఉంది", {"DRY"}), ("உரம் ஈரமாக உள்ளது, நாற்றம்", {"WET", "ODOUR"}),
    ("ખાતર સૂકું છે", {"DRY"}), ("ಗೊಬ್ಬರ ಒದ್ದೆಯಾಗಿದೆ", {"WET"}), ("pile is very hot and steaming", {"HOT"}), ("not heating at all, thanda hai", {"COLD"}),
    ("all fine today, stirred once", set()), ("found glass pieces in the wet waste", {"PLASTIC"}), ("मक्खी बहुत है", {"PESTS"}), ("गरम है, भाप निकल रही है", {"HOT"}),
]


def run():
    out = {}
    il = []
    for kind, s, amt, want, name in INTERLOCK_CASES:
        r = engine.interlocks(kind, s, amt)
        il.append({"case": name, "kind": kind, "expected": "allow" if want else "refuse", "got": "allow" if r["ok"] else "refuse", "pass": r["ok"] == want,
                   "failed_rules": [c["rule"] for c in r["checks"] if not c["ok"]]})
    out["interlocks"] = {"passed": sum(x["pass"] for x in il), "total": len(il), "cases": il}

    mm = []
    rnd = random.Random(7)
    for _ in range(40):
        M, m = rnd.uniform(8, 60), rnd.uniform(25, 44)
        W = engine.water_needed_ml(M, m) / 1000
        after = (m / 100 * M + W) / (M + W) * 100
        mm.append(abs(after - engine.RULES["moist_target"]) <= 0.6)
        m2 = rnd.uniform(63, 80)
        D = engine.dry_material_kg(M, m2)
        after2 = (m2 / 100 * M + engine.RULES["dry_material_moist"] * D) / (M + D) * 100
        mm.append(abs(after2 - engine.RULES["moist_target"]) <= 0.6)
    out["moisture_math"] = {"passed": sum(mm), "total": len(mm), "note": "after applying the recommended correction, moisture lands within 0.6 points of the 52% target"}

    fl = []
    faults = [({"temp_c": -127.0, "moist_raw": 2200, "weight_kg": 20}, True), ({"temp_c": 85.0, "moist_raw": 2200, "weight_kg": 20}, True),
              ({"temp_c": 55.2, "moist_raw": 4095, "weight_kg": 20}, True), ({"temp_c": 55.2, "moist_raw": 20, "weight_kg": 20}, True),
              ({"temp_c": 55.2, "moist_raw": 2200, "weight_kg": -3}, True), ({"temp_c": 99.0, "moist_raw": 2200, "weight_kg": 20}, True)]
    for _ in range(40):
        faults.append(({"temp_c": round(rnd.uniform(25, 70), 2), "moist_raw": rnd.randint(1400, 3100), "weight_kg": round(rnd.uniform(5, 50), 2)}, False))
    tp = fp = fn = tn = 0
    for r, bad in faults:
        got = bool(engine.validate_reading(r))
        tp += got and bad
        fp += got and not bad
        fn += (not got) and bad
        tn += (not got) and not bad
    out["faults"] = {"tp": tp, "fp": fp, "fn": fn, "tn": tn, "precision": round(tp / max(1, tp + fp), 3), "recall": round(tp / max(1, tp + fn), 3)}

    rows = []
    T0 = datetime(2026, 11, 1, tzinfo=IST)
    for i in range(120):
        age = rnd.uniform(3, 45)
        peak = rnd.uniform(55, 63)
        pts = []
        t = T0
        while (t - T0).total_seconds() / 86400 < age:
            a = (t - T0).total_seconds() / 86400
            pts.append({"at": t, "temp_c": sim.temp_curve(a, 28, peak) + rnd.gauss(0, .3), "moisture_pct": sim.moist_curve(a) + rnd.gauss(0, .8),
                        "weight_kg": sim.mass_at(a, 60) if a < 14 else None})
            t += timedelta(hours=2)
        f = engine.series_features(pts, ambient=28, start_kg=60 * 0.86)
        if f.get("mass_loss_ratio") is None:
            f["mass_loss_ratio"] = min(0.7, 0.04 * age)
        f["age_days"] = age
        est = engine.maturity(f)
        label = age >= 30 and (f.get("temp_recent_mean") or 99) <= 33.5
        rows.append((est["pct"] >= 70, label, round(age, 1), est["pct"]))
    tp = sum(1 for p, l, *_ in rows if p and l)
    fp = sum(1 for p, l, *_ in rows if p and not l)
    fn = sum(1 for p, l, *_ in rows if not p and l)
    tn = sum(1 for p, l, *_ in rows if not p and not l)
    out["maturity"] = {"n": len(rows), "tp": tp, "fp": fp, "fn": fn, "tn": tn, "accuracy": round((tp + tn) / len(rows), 3),
                       "precision": round(tp / max(1, tp + fp), 3), "recall": round(tp / max(1, tp + fn), 3),
                       "label_rule": "synthetic label: age >= 30 days AND 48 h mean <= 33.5 C (ambient 28 C)",
                       "honesty": "Synthetic physics histories - shows the estimate is consistent, not that it matches real piles. Real harvests feed the learning loop."}

    nr = []
    for text, want in NOTES:
        got = set(engine.parse_note(text)["observations"])
        nr.append({"text": text, "expected": sorted(want), "got": sorted(got), "pass": got == want})
    out["notes"] = {"passed": sum(x["pass"] for x in nr), "total": len(nr), "cases": nr}
    out["rules_version"] = engine.RULES_VERSION
    return out
