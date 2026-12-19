"""CompostIQ compost engine - deterministic, explainable, versioned. Pure functions only (no database), so every rule is unit-tested
and the same code powers the landing-page demos, the command centre, the device loop and the test lab.

Honesty rules baked in:
  * a maturity figure is always an ESTIMATE with its reasons - only an inspection + operator approval makes a batch READY;
  * predicted compost output is never shown as a measured weight;
  * every recommendation carries the reading it is based on and the rule that produced it;
  * safety interlocks are evaluated here AND again on the device (defence in depth) - the server can only ask, never force.

Reference points (configurable, see RULES): aerobic in-vessel composting of kitchen waste runs best at 45-60 % moisture and goes
through a thermophilic phase; holding >= 55 C for 3 days is the common in-vessel pathogen-reduction benchmark (US EPA 40 CFR 503 PFRP).
"""
import math
import re
import statistics

RULES_VERSION = "1.3.0"
RULES = {
    "moist_dry": 40.0, "moist_lo": 45.0, "moist_hi": 60.0, "moist_wet": 65.0, "moist_target": 52.0,
    "temp_thermo": 45.0, "temp_pfrp": 55.0, "temp_hot": 68.0, "temp_critical": 75.0,
    "stir_cooldown_min": 20, "stirs_day_max": 8, "spray_block_moist": 55.0, "stale_factor": 3, "offline_min": 15,
    "dry_material_moist": 0.12,          # dry leaves / cocopeat as added, fraction water
    "typical_days_active": 14, "typical_days_curing": 21,   # in-vessel stirred drum, then tray curing
    "yield_prior_mean": 0.30, "yield_prior_sd": 0.05,   # finished compost / incoming kitchen waste (wet weight)
}
ACCEPTED = ["fruit peels", "vegetable peels", "tea leaves", "coffee grounds", "cooked food (small)", "eggshells", "flowers", "dry leaves"]
REJECTED = ["plastic", "glass", "metal", "foil", "sanitary", "medicine", "bones (large)", "oil (bulk)", "e-waste", "thermocol"]


def clamp(x, lo, hi):
    return max(lo, min(hi, x))


# ---------------------------------------------------------------- sensors
def raw_to_pct(raw, dry_raw=3200, wet_raw=1350):
    """Capacitive soil-moisture sensors read LOWER when wetter. Linear two-point calibration (air-dry vs saturated), clamped."""
    if raw is None or dry_raw == wet_raw:
        return None
    return round(clamp((dry_raw - raw) / (dry_raw - wet_raw) * 100.0, 0, 100), 1)


def validate_reading(r, prev=None, report_s=60):
    """Returns list of fault/flag codes for one reading. DS18B20 reports -127 when disconnected and 85.0 at power-on reset."""
    flags = []
    t = r.get("temp_c")
    if t is None or t <= -100:
        flags.append("TEMP_SENSOR_DISCONNECTED")
    elif t == 85.0:
        flags.append("TEMP_POWER_ON_RESET")
    elif t < -5 or t > 90:
        flags.append("TEMP_OUT_OF_RANGE")
    raw = r.get("moist_raw")
    if raw is not None and (raw <= 50 or raw >= 4090):
        flags.append("MOISTURE_SENSOR_FAULT")
    w = r.get("weight_kg")
    if w is not None and w < -0.5:
        flags.append("LOADCELL_NEGATIVE")
    if prev and w is not None and prev.get("weight_kg") is not None:
        if prev["weight_kg"] - w > 3.0:       # compost does not lose 3 kg in one reading interval
            flags.append("WEIGHT_DROP_SUSPECT")
    return flags


def connectivity(last_seen_age_s, report_s=60):
    if last_seen_age_s is None:
        return "NEVER"
    if last_seen_age_s > RULES["offline_min"] * 60:
        return "OFFLINE"
    if last_seen_age_s > RULES["stale_factor"] * report_s:
        return "STALE"
    return "ONLINE"


def temp_phase(t, ambient=None):
    if t is None:
        return "UNKNOWN"
    amb = ambient if ambient is not None else 28.0
    if t >= RULES["temp_critical"]:
        return "OVERHEATING"
    if t >= RULES["temp_hot"]:
        return "VERY_HOT"
    if t >= RULES["temp_thermo"]:
        return "THERMOPHILIC"
    if t >= amb + 6:
        return "MESOPHILIC"
    return "AMBIENT"


def moisture_state(m):
    if m is None:
        return "UNKNOWN"
    if m < RULES["moist_dry"]:
        return "TOO_DRY"
    if m < RULES["moist_lo"]:
        return "DRYISH"
    if m <= RULES["moist_hi"]:
        return "IDEAL"
    if m <= RULES["moist_wet"]:
        return "WETTISH"
    return "TOO_WET"


# ---------------------------------------------------------------- corrections (mass balance)
def water_needed_ml(mass_kg, moist_pct, target=None):
    """Water W to bring mass M at moisture m up to target t:  (mM + W) / (M + W) = t  ->  W = M (t - m) / (1 - t)."""
    t = (target or RULES["moist_target"]) / 100.0
    m = moist_pct / 100.0
    if mass_kg <= 0 or m >= t:
        return 0
    return int(round(mass_kg * (t - m) / (1 - t) * 1000 / 10.0) * 10)


def dry_material_kg(mass_kg, moist_pct, target=None, dry_moist=None):
    """Dry material D (moisture d) to bring mass M at moisture m down to target t:  (mM + dD) / (M + D) = t  ->  D = M (m - t) / (t - d)."""
    t = (target or RULES["moist_target"]) / 100.0
    d = dry_moist if dry_moist is not None else RULES["dry_material_moist"]
    m = moist_pct / 100.0
    if mass_kg <= 0 or m <= t:
        return 0.0
    return round(mass_kg * (m - t) / (t - d), 2)


# ---------------------------------------------------------------- safety interlocks
def interlocks(kind, s, amount=None):
    """s: {online, stale_s, lid_open, motor_fault, moisture, temp_flags, minutes_since_stir, stirs_today, water_today_ml,
            spray_max_ml, water_day_max_ml}. Returns {ok, checks:[{rule, ok, why}]} - every rule shown, pass or fail."""
    checks = []

    def ck(rule, ok, why):
        checks.append({"rule": rule, "ok": bool(ok), "why": why})

    online = s.get("online", True)
    ck("DEVICE_ONLINE", online, "unit is reporting" if online else "unit is offline - a command could run unseen")
    if kind == "STIR":
        ck("LID_CLOSED", not s.get("lid_open"), "lid closed" if not s.get("lid_open") else "lid is open - motor locked out for hand safety")
        ck("MOTOR_HEALTHY", not s.get("motor_fault"), "no motor over-current" if not s.get("motor_fault") else "motor over-current trip - inspect the auger")
        mins = s.get("minutes_since_stir")
        cool = mins is None or mins >= RULES["stir_cooldown_min"]
        ck("COOLDOWN", cool, f"last stir {mins:.0f} min ago" if mins is not None else "no stir recorded yet")
        if not cool:
            checks[-1]["why"] = f"stirred {mins:.0f} min ago - wait {RULES['stir_cooldown_min'] - mins:.0f} min (motor + pile rest)"
        n = s.get("stirs_today", 0)
        ck("DAILY_LIMIT", n < RULES["stirs_day_max"], f"{n} of {RULES['stirs_day_max']} stirs today")
        secs = amount or 45
        ck("RUN_TIME", 5 <= secs <= 120, f"{secs:.0f} s run (allowed 5-120 s)")
    elif kind == "SPRAY":
        m = s.get("moisture")
        fresh = (s.get("stale_s") or 0) <= 600
        ck("FRESH_READING", fresh and m is not None, "moisture read in the last 10 min" if fresh and m is not None else "no fresh moisture reading - never water blind")
        faults = [f for f in (s.get("temp_flags") or []) if "MOISTURE" in f]
        ck("SENSOR_OK", not faults, "moisture sensor healthy" if not faults else "moisture sensor fault: " + ", ".join(faults))
        notwet = m is not None and m < RULES["spray_block_moist"]
        ck("NOT_TOO_WET", notwet, f"moisture {m}% (spray allowed below {RULES['spray_block_moist']:.0f}%)" if m is not None else "unknown moisture")
        ml = amount or 0
        cap = s.get("spray_max_ml", 400)
        ck("PER_SPRAY_LIMIT", 0 < ml <= cap, f"{ml:.0f} ml requested (max {cap} ml per spray)")
        day = s.get("water_today_ml", 0)
        dmax = s.get("water_day_max_ml", 1500)
        ck("DAILY_WATER_LIMIT", day + ml <= dmax, f"{day:.0f} + {ml:.0f} ml of {dmax} ml today")
    return {"ok": all(c["ok"] for c in checks), "checks": checks}


# ---------------------------------------------------------------- recommendations
def recommend(s):
    """s: {mass_kg, moisture, temp, ambient, minutes_since_stir, stir_interval_h, stage, phase_hours, odour, pests, plastic}.
    Returns ordered list of actionable recommendations, each with reason + evidence + rule id."""
    out = []
    m, t, mass = s.get("moisture"), s.get("temp"), max(0.0, s.get("mass_kg") or 0)
    amb = s.get("ambient") if s.get("ambient") is not None else 28.0
    ms = moisture_state(m)
    if ms in ("TOO_DRY", "DRYISH") and mass > 0:
        ml = water_needed_ml(mass, m)
        cap = s.get("spray_max_ml", 400)
        n = max(1, math.ceil(ml / cap))
        out.append({"rule": "M1", "action": "SPRAY", "amount": min(ml, cap), "unit": "ml", "priority": 2 if ms == "TOO_DRY" else 4,
                    "title": f"Spray {min(ml, cap)} ml of water" + (f" (step 1 of ~{n})" if n > 1 else ""),
                    "reason": f"Moisture {m}% is below the {RULES['moist_lo']:.0f}-{RULES['moist_hi']:.0f}% band; microbes slow down when dry.",
                    "evidence": f"mass balance: {mass:.1f} kg x ({RULES['moist_target']:.0f}% - {m}%) / (100% - {RULES['moist_target']:.0f}%) = {ml} ml total",
                    "then": "Stir, wait 30 min, re-read moisture."})
    if ms in ("TOO_WET", "WETTISH") and mass > 0:
        kg = dry_material_kg(mass, m)
        out.append({"rule": "M2", "action": "DRY_ADD", "amount": kg, "unit": "kg", "priority": 1 if ms == "TOO_WET" else 3,
                    "title": f"Add {kg} kg dry leaves / cocopeat and improve airflow",
                    "reason": f"Moisture {m}% is above {RULES['moist_hi']:.0f}%; wet piles go anaerobic and smell.",
                    "evidence": f"mass balance: {mass:.1f} kg x ({m}% - {RULES['moist_target']:.0f}%) / ({RULES['moist_target']:.0f}% - 12%) = {kg} kg",
                    "then": "Stir to mix, open the vent, re-read moisture after 30 min. Never spray water now."})
    mins = s.get("minutes_since_stir")
    interval = (s.get("stir_interval_h") or 6) * 60
    if s.get("stage") in ("ACTIVE", None):
        due = mins is None or mins >= interval
        urgent = (t is not None and t >= RULES["temp_hot"]) or ms == "TOO_WET" or s.get("odour")
        if due or urgent:
            why = []
            if due:
                why.append(f"last stir {mins / 60:.1f} h ago (every {interval / 60:.0f} h)" if mins is not None else "no stir recorded")
            if t is not None and t >= RULES["temp_hot"]:
                why.append(f"core {t:.1f} C is very hot - turning releases heat")
            if ms == "TOO_WET":
                why.append("wet pile needs air")
            if s.get("odour"):
                why.append("odour reported - add air")
            out.append({"rule": "S1", "action": "STIR", "amount": 45, "unit": "s", "priority": 1 if urgent else 3,
                        "title": "Stir now" if urgent else "Stirring is due", "reason": "; ".join(why) + ".",
                        "evidence": f"temp {t} C, moisture {m}%, last stir {'-' if mins is None else round(mins)} min", "then": "Re-read temperature after 1 h."})
    if t is not None and t >= RULES["temp_critical"]:
        out.append({"rule": "T1", "action": "AIRFLOW", "amount": None, "unit": "", "priority": 0, "title": "Overheating - open vents and stir",
                    "reason": f"Core {t:.1f} C is above {RULES['temp_critical']:.0f} C; beneficial microbes die and the pile can char.",
                    "evidence": f"DS18B20 core reading {t} C", "then": "Operator to check within 1 h."})
    if s.get("stage") == "ACTIVE" and (s.get("age_days") or 0) >= 4 and t is not None and t < amb + 4 and ms == "IDEAL":
        out.append({"rule": "T2", "action": "INSPECT", "amount": None, "unit": "", "priority": 2, "title": "Pile is not heating - inspect the mix",
                    "reason": f"Day {s.get('age_days'):.0f} and only {t:.1f} C vs {amb:.1f} C ambient with good moisture: likely too little green waste or too much dry material.",
                    "evidence": "temperature within 4 C of ambient after day 4", "then": "Add fresh peels / a little cow-dung slurry starter, stir."})
    if s.get("pests"):
        out.append({"rule": "P1", "action": "INSPECT", "amount": None, "unit": "", "priority": 2, "title": "Pests reported - cover and add dry layer",
                    "reason": "Flies / larvae usually mean exposed wet food scraps.", "evidence": "operator note", "then": "Cover fresh input with dry leaves, keep lid shut."})
    if s.get("plastic"):
        out.append({"rule": "C1", "action": "INSPECT", "amount": None, "unit": "", "priority": 2, "title": "Contamination reported - pick out plastic",
                    "reason": "Plastic, glass and metal must stay out of compost.", "evidence": "operator note / intake reject", "then": "Remove by hand; log the wing for a reminder."})
    return sorted(out, key=lambda r: r["priority"])


# ---------------------------------------------------------------- anomaly detection
def anomalies(series, key, z_cut=3.5, min_n=12):
    """Robust z-score (median / MAD) on the last value + rate-of-change guard. series = [{at, key:val}...] oldest first."""
    vals = [p[key] for p in series if p.get(key) is not None]
    if len(vals) < min_n:
        return None
    hist, last = vals[:-1], vals[-1]
    med = statistics.median(hist)
    mad = statistics.median([abs(v - med) for v in hist]) or 0.5
    z = 0.6745 * (last - med) / mad
    jump = last - vals[-2]
    lim = {"temp_c": 6.0, "moisture_pct": 12.0, "weight_kg": 4.0}.get(key, 1e9)
    if abs(z) >= z_cut or abs(jump) >= lim:
        return {"key": key, "value": last, "median": round(med, 2), "z": round(z, 2), "jump": round(jump, 2),
                "why": f"{key} {last} vs recent median {med:.1f} (robust z {z:.1f}, step {jump:+.1f})"}
    return None


# ---------------------------------------------------------------- maturity (estimate, explainable)
def maturity(b):
    """b: {age_days, active_days, hours_ge_45, hours_ge_55_run, temp_recent_mean, temp_recent_sd, ambient, moist_recent_mean,
           mass_loss_ratio, reheated_after_stir, stage}. Returns {pct, band, eta_days, factors[], label:'ESTIMATE'}."""
    f = []

    def add(name, got, of, why):
        f.append({"factor": name, "points": round(got, 1), "of": of, "why": why})

    typ = RULES["typical_days_active"] + RULES["typical_days_curing"]
    age = b.get("age_days") or 0
    add("Processing time", 25 * clamp(age / typ, 0, 1), 25, f"day {age:.0f} of a typical {typ}-day cycle")
    h45, run55 = b.get("hours_ge_45") or 0, b.get("hours_ge_55_run") or 0
    therm = 0.6 * clamp(h45 / 96, 0, 1) + 0.4 * clamp(run55 / 72, 0, 1)
    add("Hot phase reached", 20 * therm, 20, f"{h45:.0f} h at >=45 C; longest run at >=55 C {run55:.0f} h (benchmark 72 h)")
    amb = b.get("ambient") if b.get("ambient") is not None else 28.0
    tm = b.get("temp_recent_mean")
    if tm is None:
        add("Cooled to ambient", 0, 20, "no recent temperature")
    else:
        gap = tm - amb
        pts = 20 * clamp(1 - (gap - 3) / 12, 0, 1) if gap > 3 else 20
        if b.get("reheated_after_stir"):
            pts *= 0.35
        add("Cooled to ambient", pts, 20, f"last 48 h mean {tm:.1f} C vs {amb:.1f} C ambient" + ("; re-heated after turning (still active)" if b.get("reheated_after_stir") else ""))
    mm = b.get("moist_recent_mean")
    add("Moisture settled", 10 * (1 if mm is not None and 35 <= mm <= 55 else 0.4 if mm is not None and 30 <= mm <= 62 else 0), 10,
        f"last 48 h mean {mm:.0f}%" if mm is not None else "no recent moisture")
    loss = b.get("mass_loss_ratio")
    add("Mass reduced", 15 * (clamp(loss / 0.55, 0, 1) if loss is not None else 0), 15,
        f"{loss * 100:.0f}% weight loss since intake (mature piles ~55-70%)" if loss is not None else "no weight trend")
    sd = b.get("temp_recent_sd")
    add("Temperature stable", 10 * (clamp(1 - (sd - 0.6) / 3, 0, 1) if sd is not None else 0), 10,
        f"48 h std-dev {sd:.1f} C" if sd is not None else "not enough readings")
    pct = round(sum(x["points"] for x in f), 1)
    gate_days = 0.8 * typ
    if age < gate_days:                       # curing cannot be rushed: a young batch is capped below 'near ready' however good it looks
        cap = round(15 + 55 * age / gate_days, 1)
        if pct > cap:
            f.append({"factor": "Minimum curing time", "points": round(cap - pct, 1), "of": 0,
                      "why": f"capped at {cap}% until day {gate_days:.0f} - compost needs curing time even when sensors look settled"})
            pct = cap
    band ="Likely ready - inspect" if pct >= 85 else "Near ready - inspect soon" if pct >= 70 else "Maturing" if pct >= 40 else "Immature"
    remaining = max(0.0, (88 - pct) / 100 * typ)
    eta = 0 if pct >= 88 else round(remaining, 1)
    return {"pct": pct, "band": band, "eta_days": eta, "eta_range": [round(eta * 0.7, 1), round(eta * 1.4 + 1, 1)] if eta else [0, 2],
            "factors": f, "label": "ESTIMATE", "rules_version": RULES_VERSION,
            "note": "An estimate from sensor trends and history. Only an inspection plus operator approval marks a batch Ready for Harvest."}


def series_features(readings, ambient=None, start_kg=None, stir_times=()):
    """Turns a batch's reading history into maturity inputs. readings: oldest first, each {at(datetime), temp_c, moisture_pct, weight_kg}."""
    if not readings:
        return {}
    pts = [r for r in readings if r.get("temp_c") is not None]
    h45 = run = best = 0.0
    for a, b2 in zip(pts, pts[1:]):
        dt = (b2["at"] - a["at"]).total_seconds() / 3600
        if dt <= 0 or dt > 6:
            run = 0
            continue
        if a["temp_c"] >= 45:
            h45 += dt
        if a["temp_c"] >= 55:
            run += dt
            best = max(best, run)
        else:
            run = 0
    end = readings[-1]["at"]
    recent = [r for r in readings if (end - r["at"]).total_seconds() <= 48 * 3600]
    tr = [r["temp_c"] for r in recent if r.get("temp_c") is not None]
    mr = [r["moisture_pct"] for r in recent if r.get("moisture_pct") is not None]
    reheat = False
    for st in stir_times:
        after = [r["temp_c"] for r in readings if r.get("temp_c") is not None and 0 < (r["at"] - st).total_seconds() <= 24 * 3600]
        before = [r["temp_c"] for r in readings if r.get("temp_c") is not None and 0 < (st - r["at"]).total_seconds() <= 3 * 3600]
        if after and before and max(after) - statistics.mean(before) >= 5 and (end - st).total_seconds() <= 72 * 3600:
            reheat = True
    w = [r["weight_kg"] for r in readings if r.get("weight_kg") is not None]
    loss = None
    if w and start_kg:
        loss = clamp(1 - w[-1] / start_kg, 0, 0.95)
    return {"hours_ge_45": round(h45, 1), "hours_ge_55_run": round(best, 1),
            "temp_recent_mean": round(statistics.mean(tr), 2) if tr else None,
            "temp_recent_sd": round(statistics.pstdev(tr), 2) if len(tr) > 2 else None,
            "moist_recent_mean": round(statistics.mean(mr), 1) if mr else None,
            "mass_loss_ratio": round(loss, 3) if loss is not None else None, "reheated_after_stir": reheat, "ambient": ambient}


# ---------------------------------------------------------------- output prediction + learning loop
def predict_output(start_kg, history):
    """history: list of measured final/start yield ratios from harvested batches. Conjugate normal update of the prior -> mean +/- band.
    Predicted output is always labelled PREDICTED and kept apart from the measured final weight."""
    mu0, sd0 = RULES["yield_prior_mean"], RULES["yield_prior_sd"]
    ys = [y for y in history if 0.05 < y < 0.8]
    if ys:
        n = len(ys)
        ybar = statistics.mean(ys)
        s = statistics.pstdev(ys) if n > 1 else sd0
        s = max(s, 0.02)
        prec = 1 / sd0 ** 2 + n / s ** 2
        mu = (mu0 / sd0 ** 2 + n * ybar / s ** 2) / prec
        sd = math.sqrt(1 / prec + s ** 2 / 2)
    else:
        n, mu, sd = 0, mu0, sd0
    return {"kg": round(start_kg * mu, 1), "lo": round(start_kg * max(0.05, mu - 1.64 * sd), 1), "hi": round(start_kg * (mu + 1.64 * sd), 1),
            "ratio": round(mu, 3), "basis_batches": n, "label": "PREDICTED",
            "why": f"{start_kg:.1f} kg in x {mu * 100:.0f}% expected yield" + (f" (learned from {n} harvested batches)" if n else " (prior: kitchen waste ~30% by wet weight)")}


# ---------------------------------------------------------------- quality grade from inspection
INSPECTION_CHECKS = [
    ("smell", "Earthy smell, no ammonia / rot", True), ("colour", "Dark brown to black", True), ("texture", "Crumbly, no slime", True),
    ("no_scraps", "No recognisable peels / food", True), ("no_contaminants", "No plastic / glass / metal", True),
    ("temp_ambient", "Core within 4 C of ambient (sensor)", True), ("moisture_ok", "Moisture 30-55% (sensor)", True),
    ("ph", "pH 6.5-8.0 (strip, optional)", False), ("germination", "Seed germination >= 80% (optional)", False),
]


def grade(checks, lab_report=None):
    """checks: {key: bool|None, ph_value?: float, germination_pct?: float}. Mandatory checks must pass. Grade is OUR internal grade -
    a certification claim (e.g. FCO 1985 compost spec) needs an attached lab report."""
    miss = [k for k, _, req in INSPECTION_CHECKS if req and not checks.get(k)]
    if miss:
        return {"result": "FAIL", "grade": None, "failed": miss, "claim": None}
    ph, germ = checks.get("ph_value"), checks.get("germination_pct")
    a = (ph is not None and 6.5 <= ph <= 8.0) and (germ is not None and germ >= 80)
    g = "A" if a else "B"
    return {"result": "PASS", "grade": g, "failed": [],
            "claim": "Lab report attached - certification claim allowed" if lab_report else "Internal grade only (no lab report) - not a certification claim"}


# ---------------------------------------------------------------- marketplace: indicative price + buyer matching
PRICE_TABLE = {"A": 16.0, "B": 11.0, "C": 7.0}   # Rs / kg bulk, indicative; configurable in Settings, not live market data


def indicative_price(grade_, kg, distance_km=0):
    base = PRICE_TABLE.get(grade_ or "B", 11.0)
    qty = 0.92 if kg >= 100 else 0.96 if kg >= 40 else 1.0
    retail = 1.25 if kg <= 10 else 1.0
    p = round(base * qty * retail, 2)
    return {"per_kg": p, "basis": f"grade {grade_ or 'B'} base Rs {base}/kg x qty {qty} x pack {retail}", "label": "INDICATIVE"}


def haversine(a, b, c, d):
    r = 6371.0
    p1, p2 = math.radians(a), math.radians(c)
    dp, dl = math.radians(c - a), math.radians(d - b)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def match_buyers(lot, society, buyers, recent_orders=None):
    """Score every buyer for a lot. Points: distance 35, demand fit 25, grade fit 20, price fit 15, repeat buyer 5 - each explained."""
    recent_orders = recent_orders or {}
    out = []
    for b in buyers:
        km = haversine(society["lat"], society["lon"], b["lat"], b["lon"])
        dist = 35 * clamp(1 - km / 40, 0, 1)
        demand = b.get("demand_kg_month") or 0
        fit = 25 * clamp(demand / max(1, lot["kg_left"]), 0, 1)
        need = b.get("min_grade") or "C"
        gfit = 20 if (lot.get("grade") or "B") <= need else 0      # 'A' < 'B' < 'C' alphabetically = better
        price = indicative_price(lot.get("grade"), min(lot["kg_left"], demand or lot["kg_left"]), km)
        pfit = 15 if (b.get("max_price") or 0) >= price["per_kg"] else 15 * clamp((b.get("max_price") or 0) / price["per_kg"], 0, 1)
        rep = 5 if recent_orders.get(b["id"]) else 0
        score = round(dist + fit + gfit + pfit + rep, 1)
        out.append({"buyer_id": b["id"], "name": b["name"], "kind": b["kind"], "area": b["area"], "km": round(km, 1), "score": score,
                    "suggest_kg": round(min(lot["kg_left"], demand or lot["kg_left"]), 1), "price": price,
                    "why": [f"{km:.1f} km away (+{dist:.0f})", f"wants ~{demand:.0f} kg/month (+{fit:.0f})",
                            f"needs grade {need} or better (+{gfit})", f"pays up to Rs {b.get('max_price') or 0}/kg (+{pfit:.0f})"] +
                           (["bought before (+5)"] if rep else [])})
    return sorted(out, key=lambda x: -x["score"])


# ---------------------------------------------------------------- impact (estimates clearly labelled)
IMPACT_FACTORS = {
    "co2e_per_kg_diverted": 0.50,   # kg CO2e avoided per kg food waste kept out of an unmanaged landfill (order of magnitude from IPCC FOD defaults; site-specific)
    "truck_kg": 1000,               # kg wet waste per municipal tipper trip, for 'trips avoided'
}


def impact(processed_kg, produced_kg, reused_kg, sold_kg, factors=None):
    f = dict(IMPACT_FACTORS, **(factors or {}))
    return {"measured": {"waste_processed_kg": round(processed_kg, 1), "compost_produced_kg": round(produced_kg, 1),
                         "compost_reused_kg": round(reused_kg, 1), "compost_sold_kg": round(sold_kg, 1)},
            "estimates": {"co2e_avoided_kg": round(processed_kg * f["co2e_per_kg_diverted"], 1),
                          "landfill_diverted_kg": round(processed_kg, 1),
                          "truck_trips_avoided": round(processed_kg / f["truck_kg"], 2)},
            "factors": f, "label": "Measured weights come from the load cell; everything under 'estimates' is an ESTIMATE using the factors shown."}


# ---------------------------------------------------------------- operator notes in Indian languages (rule-based, transparent)
NOTE_PATTERNS = {
    "WET": [r"\bgeel[aie]\b", r"गीला", r"गीली", r"ओला", r"ओली", r"\bola\b", r"soggy", r"\bwet\b(?!\s*waste)", r"paani\s*(zyada|jyada|bahut)", r"पानी\s*(ज़्यादा|ज्यादा|बहुत)", r"ভেজা", r"తడి", r"ஈரம", r"ભીનું", r"ಒದ್ದೆ"],
    "DRY": [r"\bsukh[aie]\b", r"सूखा", r"सूखी", r"कोरडे", r"कोरडा", r"\bdry\b", r"शुष्क", r"শুকনো", r"పొడి", r"உலர்", r"સૂકું", r"ಒಣ"],
    "ODOUR": [r"badbu", r"बदबू", r"दुर्गंध", r"दुर्गन्ध", r"\bvaas\b", r"वास", r"smell", r"\bstink", r"गंध", r"দুর্গন্ধ", r"వాసన", r"நாற்றம்", r"ગંધ", r"ವಾಸನೆ"],
    "PESTS": [r"keed[eai]", r"कीड़े", r"कीडे", r"अळ्या", r"maggot", r"\bflies\b", r"makkhi", r"मक्खी", r"माश्या", r"পোকা", r"పురుగు", r"புழு", r"જીવાત", r"ಹುಳು"],
    "PLASTIC": [r"plastic", r"प्लास्टिक", r"polythene", r"thaili", r"थैली", r"पिशवी", r"glass", r"काच", r"काँच", r"প্লাস্টিক", r"ప్లాస్టిక్", r"பிளாஸ்டிக்"],
    "HOT": [r"\bgaram\b", r"गरम", r"गर्म", r"\bhot\b", r"भाप", r"steam", r"ধোঁয়া", r"వేడి", r"சூடு"],
    "COLD": [r"\bthand[aie]\b", r"ठंडा", r"थंड", r"\bcold\b", r"not heating"],
    "READY": [r"taiyar", r"तैयार", r"तयार", r"mitti jaisa", r"मिट्टी जैसा", r"मातीसारखे", r"ready", r"earthy"],
}


def parse_note(text):
    """Hindi / Marathi / Hinglish / Bengali / Telugu / Tamil / Gujarati / Kannada keywords -> observations. Never a trained model;
    returns the matched words so the operator sees why."""
    low = (text or "").lower()
    obs, hits = [], {}
    for k, pats in NOTE_PATTERNS.items():
        for p in pats:
            m = re.search(p, low)
            if m:
                obs.append(k)
                hits[k] = m.group(0)
                break
    if "WET" in obs and "DRY" in obs:
        obs.remove("DRY")
    script = "Devanagari" if re.search(r"[\u0900-\u097F]", text or "") else "Bengali" if re.search(r"[\u0980-\u09FF]", text or "") else \
        "Telugu" if re.search(r"[\u0C00-\u0C7F]", text or "") else "Tamil" if re.search(r"[\u0B80-\u0BFF]", text or "") else \
        "Gujarati" if re.search(r"[\u0A80-\u0AFF]", text or "") else "Kannada" if re.search(r"[\u0C80-\u0CFF]", text or "") else "Latin"
    nums = [float(x) for x in re.findall(r"(\d+(?:\.\d+)?)\s*(?:kg|किलो|kilo)", low)]
    return {"observations": obs, "matched": hits, "script": script, "kg_mentioned": nums, "confidence": round(min(0.95, 0.55 + 0.15 * len(obs)), 2) if obs else 0.0,
            "method": "rule-based keyword match (Hindi, Marathi, Hinglish, Bengali, Telugu, Tamil, Gujarati, Kannada)"}
