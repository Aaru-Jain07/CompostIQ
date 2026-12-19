"""ESP32 emulator - speaks the exact device protocol (signed readings, commands in the response, signed acks) so the device path
can be tested end-to-end without hardware. It reports firmware 'emulator 1.0' so the command centre shows what it is.

    python tools/device_sim.py --unit U03 --server http://localhost:8000 [--every 5] [--dry]

The secret is read from data/devices.local.json (demo units) or --secret."""
import argparse
import hashlib
import hmac
import json
import math
import os
import random
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))
ap = argparse.ArgumentParser()
ap.add_argument("--unit", default="U03")
ap.add_argument("--server", default="http://localhost:8000")
ap.add_argument("--secret")
ap.add_argument("--every", type=float, default=5)
ap.add_argument("--dry", action="store_true", help="start with a dry pile so spray commands appear")
a = ap.parse_args()
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
secret = a.secret or json.load(open(os.path.join(root, "data", "devices.local.json")))[a.unit]["secret"]


def post(path, body):
    raw = json.dumps(body).encode()
    sig = hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
    req = urllib.request.Request(a.server + path, data=raw, headers={"Content-Type": "application/json", "X-Device-Id": a.unit, "X-Signature": sig})
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read().decode())


seq = int(time.time())        # monotonically increasing across restarts
moist = 37.0 if a.dry else 54.0
temp, weight, last_stir = 52.0, 28.0, 0
print(f"[emulator] {a.unit} -> {a.server} every {a.every}s")
while True:
    t = time.time()
    temp += (58 - temp) * 0.05 + random.gauss(0, .2) + (-3 if t - last_stir < 60 else 0)
    moist += random.gauss(-.05, .15)
    seq += 1
    raw = int(3200 - moist / 100 * (3200 - 1350))
    pkt = {"readings": [{"seq": seq, "chamber": "DRUM", "temp_c": round(temp, 2), "moist_raw": raw, "weight_kg": round(weight, 2), "rssi": -57,
                         "lid_open": 0, "motor_fault": 0, "ts": datetime.now(IST).isoformat(timespec="seconds"), "fw": "emulator 1.0"}]}
    try:
        res = post("/api/device/readings", pkt)
        for c in res.get("commands", []):
            if c["kind"] == "STIR":
                last_stir = t
                print(f"  <- STIR {c['amount']}s : running motor (emulated)")
                post("/api/device/ack", {"action_id": c["id"], "status": "DONE", "ran_ms": int(c["amount"] * 1000), "peak_amps": 2.1})
            elif c["kind"] == "SPRAY":
                if moist >= 55:
                    post("/api/device/ack", {"action_id": c["id"], "status": "REFUSED", "reason": f"moisture {moist:.1f}% - too wet"})
                    continue
                W = c["amount"] / 1000
                moist = (moist / 100 * weight + W) / (weight + W) * 100
                print(f"  <- SPRAY {c['amount']} ml : moisture now {moist:.1f}%")
                post("/api/device/ack", {"action_id": c["id"], "status": "DONE", "ran_ms": int(c["amount"] / 18 * 1000)})
        print(f"seq {seq}: {temp:.1f} C, {moist:.1f}% -> {res.get('results')}")
    except Exception as e:
        print("offline, will retry:", e, file=sys.stderr)
    time.sleep(a.every)
