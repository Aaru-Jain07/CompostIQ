"""CompostIQ tests - run:  python -m unittest discover -s tests -v
Uses a throw-away database. Covers the rules engine, safety interlocks, QR encoder, database invariants and the full
inspect -> maker-checker approval -> harvest -> pack -> list -> order -> signed payment flow, plus device signatures."""
import hashlib
import hmac
import json
import os
import sys
import tempfile
import time
import unittest

TMP = tempfile.mkdtemp()
os.environ["COMPOSTIQ_DB"] = os.path.join(TMP, "test.db")
os.environ["COMPOSTIQ_SIMULATOR"] = "0"
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from server import db, engine, ops, qr, seed, sim, testlab  # noqa: E402
from server.db import q1, scalar, tx  # noqa: E402
from server.security import verify_audit  # noqa: E402

db.init()
seed.seed()
sim.load()


class Engine(unittest.TestCase):
    def test_moisture_calibration(self):
        self.assertEqual(engine.raw_to_pct(3200), 0)
        self.assertEqual(engine.raw_to_pct(1350), 100)
        self.assertAlmostEqual(engine.raw_to_pct(2275), 50, delta=0.2)

    def test_mass_balance_closes(self):
        ml = engine.water_needed_ml(30, 38)
        after = (0.38 * 30 + ml / 1000) / (30 + ml / 1000) * 100
        self.assertAlmostEqual(after, engine.RULES["moist_target"], delta=0.6)
        kg = engine.dry_material_kg(30, 70)
        after = (0.70 * 30 + engine.RULES["dry_material_moist"] * kg) / (30 + kg) * 100
        self.assertAlmostEqual(after, engine.RULES["moist_target"], delta=0.6)

    def test_spray_refused_when_wet_or_stale(self):
        base = {"online": True, "moisture": 58, "stale_s": 30, "water_today_ml": 0, "spray_max_ml": 400, "water_day_max_ml": 1500}
        self.assertFalse(engine.interlocks("SPRAY", base, 200)["ok"])
        self.assertTrue(engine.interlocks("SPRAY", dict(base, moisture=38), 200)["ok"])
        self.assertFalse(engine.interlocks("SPRAY", dict(base, moisture=38, stale_s=3600), 200)["ok"])

    def test_stir_needs_closed_lid(self):
        s = {"online": True, "lid_open": 1, "motor_fault": 0, "minutes_since_stir": 500, "stirs_today": 0}
        r = engine.interlocks("STIR", s, 45)
        self.assertFalse(r["ok"])
        self.assertIn("LID_CLOSED", [c["rule"] for c in r["checks"] if not c["ok"]])

    def test_sensor_faults(self):
        self.assertIn("TEMP_SENSOR_DISCONNECTED", engine.validate_reading({"temp_c": -127.0}))
        self.assertIn("TEMP_POWER_ON_RESET", engine.validate_reading({"temp_c": 85.0}))
        self.assertIn("MOISTURE_SENSOR_FAULT", engine.validate_reading({"temp_c": 50, "moist_raw": 4095}))
        self.assertEqual(engine.validate_reading({"temp_c": 50, "moist_raw": 2200, "weight_kg": 20}), [])

    def test_maturity_is_labelled_and_gated(self):
        young = engine.maturity({"age_days": 8, "hours_ge_45": 120, "hours_ge_55_run": 90, "temp_recent_mean": 30, "ambient": 29, "temp_recent_sd": .5, "moist_recent_mean": 48, "mass_loss_ratio": .6})
        self.assertEqual(young["label"], "ESTIMATE")
        self.assertLess(young["pct"], 70)          # curing time cannot be skipped
        old = engine.maturity({"age_days": 36, "hours_ge_45": 120, "hours_ge_55_run": 90, "temp_recent_mean": 30, "ambient": 29, "temp_recent_sd": .5, "moist_recent_mean": 48, "mass_loss_ratio": .6})
        self.assertGreaterEqual(old["pct"], 85)

    def test_notes_multilingual(self):
        self.assertEqual(set(engine.parse_note("खाद बहुत गीला है और बदबू आ रही है")["observations"]), {"WET", "ODOUR"})
        self.assertIn("DRY", engine.parse_note("कंपोस्ट कोरडे झाले आहे")["observations"])

    def test_prediction_separate_from_measurement(self):
        p = engine.predict_output(80, [0.31, 0.33, 0.29])
        self.assertEqual(p["label"], "PREDICTED")
        self.assertTrue(p["lo"] < p["kg"] < p["hi"])

    def test_testlab_floors(self):
        r = testlab.run()
        self.assertEqual(r["interlocks"]["passed"], r["interlocks"]["total"])
        self.assertEqual(r["moisture_math"]["passed"], r["moisture_math"]["total"])
        self.assertEqual(r["faults"]["recall"], 1.0)
        self.assertGreaterEqual(r["maturity"]["accuracy"], 0.9)
        self.assertGreaterEqual(r["notes"]["passed"] / r["notes"]["total"], 0.9)


class QR(unittest.TestCase):
    def test_decodes(self):
        try:
            import cv2
            import numpy as np
        except ImportError:
            self.skipTest("OpenCV not installed")
        for text in ["MT-0004", "http://localhost:8000/p/MT-0004", "upi://pay?pa=compostiq.demo@upi&am=120.00&tn=ORD-0001"]:
            m = qr.encode(text)
            n, s, b = len(m), 8, 4
            img = np.full(((n + 2 * b) * s,) * 2, 255, np.uint8)
            for r in range(n):
                for c in range(n):
                    if m[r][c]:
                        img[(r + b) * s:(r + b + 1) * s, (c + b) * s:(c + b + 1) * s] = 0
            self.assertEqual(cv2.QRCodeDetector().detectAndDecode(img)[0], text)


class Invariants(unittest.TestCase):
    def test_ready_needs_approval(self):
        b = q1("SELECT * FROM batches WHERE stage='CURING' ORDER BY id LIMIT 1")
        with self.assertRaises(Exception):
            with tx() as c:
                c.execute("UPDATE batches SET stage='READY' WHERE id=?", (b["id"],))

    def test_illegal_transition(self):
        b = q1("SELECT * FROM batches WHERE stage='ACTIVE' LIMIT 1")
        with self.assertRaises(Exception):
            with tx() as c:
                c.execute("UPDATE batches SET stage='HARVESTED', final_kg=10 WHERE id=?", (b["id"],))

    def test_audit_append_only(self):
        with self.assertRaises(Exception):
            with tx() as c:
                c.execute("UPDATE audit SET actor='x' WHERE id=1")
        self.assertTrue(verify_audit([dict(r) for r in db.conn().execute("SELECT * FROM audit ORDER BY id").fetchall()])["ok"])

    def test_reading_idempotent(self):
        u = "U02"
        r1 = ops.ingest(u, "DRUM", {"seq": 77777, "temp_c": 50, "moist_raw": 2200, "weight_kg": 20}, "SIM")
        r2 = ops.ingest(u, "DRUM", {"seq": 77777, "temp_c": 50, "moist_raw": 2200, "weight_kg": 20}, "SIM")
        self.assertTrue(r1["stored"])
        self.assertTrue(r2["duplicate"])

    def test_device_signature(self):
        u = q1("SELECT * FROM units WHERE id='U03'")
        secret = ops.unit_secret(u)
        body = b'{"seq":1}'
        ops.verify_device("U03", body, hmac.new(secret.encode(), body, hashlib.sha256).hexdigest())
        with self.assertRaises(ops.OpError):
            ops.verify_device("U03", body, "0" * 64)


class Flow(unittest.TestCase):
    def test_end_to_end(self):
        b = q1("SELECT * FROM batches WHERE stage='CURING' AND unit_id='U01'")
        checks = {k: True for k, _, req in engine.INSPECTION_CHECKS if req}
        ins = ops.inspect(b["id"], checks, "operator@compostiq.demo", "OPERATOR")
        if ins["result"] != "PASS":                 # sensor-backed items depend on the live tray reading; force for the flow test
            with tx() as c:
                c.execute("UPDATE inspections SET result='PASS', grade='B' WHERE id=?", (ins["inspection_id"],))
        ops.request_approval(b["id"], ins["inspection_id"], "operator@compostiq.demo", "OPERATOR")
        ap = q1("SELECT * FROM approvals WHERE batch_id=? AND decision='PENDING'", (b["id"],))
        with self.assertRaises(ops.OpError) as e:     # maker-checker: the inspector cannot approve
            ops.decide_approval(ap["id"], "APPROVED", "", "operator@compostiq.demo", "OPERATOR")
        self.assertEqual(e.exception.code, "MAKER_CHECKER")
        r = ops.decide_approval(ap["id"], "APPROVED", "checked", "operator2@compostiq.demo", "OPERATOR")
        self.assertTrue(r["fingerprint"])
        self.assertEqual(q1("SELECT stage FROM batches WHERE id=?", (b["id"],))["stage"], "READY")
        self.assertEqual(ops.approval_check(q1("SELECT * FROM batches WHERE id=?", (b["id"],)))["state"], "VALID")
        h = ops.harvest(b["id"], round(b["start_kg"] * .32, 1), "load cell", "operator@compostiq.demo", "OPERATOR")
        self.assertEqual(q1("SELECT stage FROM batches WHERE id=?", (b["id"],))["stage"], "HARVESTED")
        self.assertEqual(h["predicted"]["label"], "PREDICTED")
        lot = ops.pack_lot(b["id"], 5, "operator@compostiq.demo", "OPERATOR")
        ops.create_listing(lot["id"], None, "society@compostiq.demo", "SOCIETY_ADMIN")
        lst = q1("SELECT * FROM listings WHERE lot_id=? AND status='OPEN'", (lot["id"],))
        o = ops.place_order(lst["id"], "B03", 5, "buyer:B03", "idem-test-1")["order"]
        dup = ops.place_order(lst["id"], "B03", 5, "buyer:B03", "idem-test-1")
        self.assertTrue(dup.get("duplicate"))                     # double click counts once
        with self.assertRaises(ops.OpError):
            ops.order_status(o["id"], "PAID", "society@compostiq.demo", "SOCIETY_ADMIN")   # UI can never mark paid
        pay = ops.start_payment(o["id"], "UPI", "buyer:B03")["payment"]
        bad = json.dumps({"event": "payment.captured", "event_id": "evt_forged", "payload": {"order_id": pay["gateway_order"], "payment_id": "x", "amount": int(pay["amount"] * 100)}}).encode()
        with self.assertRaises(ops.OpError):
            ops.handle_webhook(bad, "deadbeef")                    # forged webhook rejected
        self.assertEqual(q1("SELECT status FROM orders WHERE id=?", (o["id"],))["status"], "PLACED")
        good = json.dumps({"event": "payment.captured", "event_id": "evt_ok_1", "payload": {"order_id": pay["gateway_order"], "payment_id": "sbx_1", "amount": int(round(pay["amount"] * 100))}}).encode()
        self.assertEqual(ops.handle_webhook(good, ops.sign(good))["status"], "VERIFIED")
        self.assertTrue(ops.handle_webhook(good, ops.sign(good)).get("duplicate"))   # replay never posts twice
        self.assertEqual(q1("SELECT status FROM orders WHERE id=?", (o["id"],))["status"], "PAID")

    def test_interlock_refusal_is_recorded(self):
        u = "U01"
        ops.ingest(u, "DRUM", {"seq": 99991, "temp_c": 55, "moist_raw": 1500, "weight_kg": 30}, "SIM")   # very wet
        r = ops.request_action(u, "SPRAY", 200, "operator@compostiq.demo", "OPERATOR")
        self.assertEqual(r["action"]["status"], "REFUSED")
        self.assertIn("NOT_TOO_WET", [c["rule"] for c in r["lock"]["checks"] if not c["ok"]])


if __name__ == "__main__":
    unittest.main()


class Photoreal3DProxyTest(unittest.TestCase):
    def test_tiles_proxy_is_off_without_key_and_rejects_bad_paths(self):
        import io, urllib.parse
        from server import api, config as C
        class H(api.Handler):
            def __init__(self): self.out = []; self.client_address = ("127.0.0.1", 1)
            def send_bytes(self, data, ctype, name=None, status=200): self.out.append(status)
        old = C.GOOGLE_MAPS_API_KEY
        try:
            C.GOOGLE_MAPS_API_KEY = None
            h = H(); h.tiles3d(urllib.parse.urlparse("/v1/3dtiles/root.json")); self.assertEqual(h.out, [404])
            C.GOOGLE_MAPS_API_KEY = "k"
            h = H(); h.tiles3d(urllib.parse.urlparse("/v1/3dtiles/../secret")); self.assertEqual(h.out, [400])
        finally:
            C.GOOGLE_MAPS_API_KEY = old
