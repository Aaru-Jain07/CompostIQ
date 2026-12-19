"""SQLite store. One writer lock (simple + safe under ThreadingHTTPServer).
The DATABASE is the final authority for the core invariants:
  - every batch has exactly one unique code; its stage only moves along the legal lifecycle (trigger)
  - a batch can only become READY after a recorded operator approval, and HARVESTED only with a measured final weight (trigger)
  - one reading per (unit, chamber, device sequence number) - a re-sent packet is never stored twice (UNIQUE)
  - intakes, orders and payments carry idempotency keys (UNIQUE) - a double click or retry counts once
  - payments: UNIQUE gateway reference + webhook event id - no double posting
  - lot inventory can never go negative (CHECK)
  - the audit log is append-only (UPDATE/DELETE blocked by triggers) and hash-chained"""
import json
import os
import sqlite3
import threading
from contextlib import contextmanager

from .config import DATA

DB_PATH = os.environ.get("COMPOSTIQ_DB", os.path.join(DATA, "compostiq_live.db"))
WRITE_LOCK = threading.RLock()
_local = threading.local()

STAGES = ["ACTIVE", "CURING", "READY", "HARVESTED"]
LEGAL = {
    "ACTIVE": ["CURING"],
    "CURING": ["ACTIVE", "READY"],          # back to ACTIVE when the pile re-heats after turning (not mature yet)
    "READY": ["CURING", "HARVESTED"],       # a failed re-check sends it back to curing
    "HARVESTED": [],
}


def _trigger_sql():
    pairs = [(a, b) for a, bs in LEGAL.items() for b in bs]
    allowed = " OR ".join(f"(OLD.stage='{a}' AND NEW.stage='{b}')" for a, b in pairs)
    return f"""
CREATE TRIGGER IF NOT EXISTS batch_stage_machine BEFORE UPDATE OF stage ON batches
WHEN OLD.stage <> NEW.stage AND NOT ({allowed})
BEGIN SELECT RAISE(ABORT, 'ILLEGAL_STAGE_TRANSITION'); END;
CREATE TRIGGER IF NOT EXISTS batch_ready_needs_approval BEFORE UPDATE OF stage ON batches
WHEN NEW.stage='READY' AND OLD.stage<>'READY' AND NEW.approved_at IS NULL
BEGIN SELECT RAISE(ABORT, 'APPROVAL_REQUIRED'); END;
CREATE TRIGGER IF NOT EXISTS batch_harvest_needs_weight BEFORE UPDATE OF stage ON batches
WHEN NEW.stage='HARVESTED' AND OLD.stage<>'HARVESTED' AND (NEW.final_kg IS NULL OR NEW.final_kg<=0)
BEGIN SELECT RAISE(ABORT, 'FINAL_WEIGHT_REQUIRED'); END;"""


SCHEMA = """
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, email TEXT UNIQUE, phone TEXT UNIQUE, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('PLATFORM_ADMIN','SOCIETY_ADMIN','OPERATOR','BUYER')),
  pwd_hash TEXT, salt TEXT, society_id TEXT, buyer_id TEXT, provider TEXT DEFAULT 'password',
  tour_seen INTEGER DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS auth_codes(id INTEGER PRIMARY KEY, purpose TEXT, target TEXT, code_hash TEXT,
  expires_at TEXT, tries INTEGER DEFAULT 0, used INTEGER DEFAULT 0, created_at TEXT);
CREATE TABLE IF NOT EXISTS societies(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, area TEXT, city TEXT, lat REAL, lon REAL, flats INTEGER, wings TEXT,
  pilot INTEGER DEFAULT 0, synthetic INTEGER DEFAULT 0, created_at TEXT);
CREATE TABLE IF NOT EXISTS units(
  id TEXT PRIMARY KEY, society_id TEXT NOT NULL REFERENCES societies(id), name TEXT, model TEXT, capacity_kg REAL,
  secret_enc TEXT, key_hint TEXT, fw TEXT, mode TEXT DEFAULT 'SIM' CHECK(mode IN ('REAL','SIM')), last_seen TEXT, last_real TEXT,
  rssi INTEGER, lid_open INTEGER DEFAULT 0, motor_fault INTEGER DEFAULT 0, transport TEXT,
  stir_interval_h REAL DEFAULT 6, stir_seconds INTEGER DEFAULT 45, auto_stir INTEGER DEFAULT 1, auto_spray INTEGER DEFAULT 0,
  spray_max_ml INTEGER DEFAULT 400, water_day_max_ml INTEGER DEFAULT 1500, report_s INTEGER DEFAULT 60,
  moist_dry_raw INTEGER DEFAULT 3200, moist_wet_raw INTEGER DEFAULT 1350, created_at TEXT);
CREATE TABLE IF NOT EXISTS readings(
  id INTEGER PRIMARY KEY, unit_id TEXT NOT NULL, chamber TEXT NOT NULL DEFAULT 'DRUM', batch_id INTEGER, at TEXT NOT NULL, seq INTEGER NOT NULL,
  temp_c REAL, moisture_pct REAL, moist_raw INTEGER, weight_kg REAL, rssi INTEGER, source TEXT NOT NULL CHECK(source IN ('REAL','SIM','IMPORT','ROLLUP')),
  flags TEXT, UNIQUE(unit_id, chamber, seq));
CREATE TABLE IF NOT EXISTS batches(
  id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, unit_id TEXT NOT NULL, society_id TEXT NOT NULL, chamber TEXT DEFAULT 'DRUM',
  source TEXT, waste_types TEXT, start_kg REAL DEFAULT 0, collected_at TEXT, intake_closed_at TEXT,
  stage TEXT NOT NULL DEFAULT 'ACTIVE', stage_at TEXT, predicted_kg REAL, predicted_lo REAL, predicted_hi REAL,
  final_kg REAL, maturity REAL, maturity_band TEXT, eta_days REAL, grade TEXT,
  approved_by TEXT, approved_at TEXT, approval_fp TEXT, approval_snapshot TEXT,
  synthetic INTEGER DEFAULT 0, created_by TEXT, created_at TEXT, updated_at TEXT, version INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS intakes(
  id INTEGER PRIMARY KEY, batch_id INTEGER NOT NULL REFERENCES batches(id), unit_id TEXT, at TEXT, wing TEXT, flat_tag TEXT,
  kg REAL, accepted_kg REAL, rejected_kg REAL DEFAULT 0, contaminants TEXT, waste_type TEXT, source TEXT,
  idem_key TEXT UNIQUE, by_user TEXT, synthetic INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY, batch_id INTEGER, unit_id TEXT, at TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT, actor TEXT, auto INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS actions(
  id INTEGER PRIMARY KEY, unit_id TEXT NOT NULL, batch_id INTEGER, kind TEXT NOT NULL CHECK(kind IN ('STIR','SPRAY','DRY_ADD','AIRFLOW','INSPECT')),
  amount REAL, unit_label TEXT, status TEXT NOT NULL CHECK(status IN ('QUEUED','SENT','DONE','REFUSED','EXPIRED','MANUAL_DONE')),
  reason TEXT, interlocks TEXT, requested_by TEXT, requested_at TEXT, sent_at TEXT, done_at TEXT, expires_at TEXT,
  moisture_before REAL, moisture_after REAL, recheck_at TEXT, recheck_result TEXT, auto INTEGER DEFAULT 0, idem_key TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS alerts(
  id INTEGER PRIMARY KEY, unit_id TEXT, batch_id INTEGER, at TEXT, kind TEXT, severity TEXT CHECK(severity IN ('INFO','WARN','CRITICAL')),
  msg TEXT, data TEXT, state TEXT DEFAULT 'OPEN' CHECK(state IN ('OPEN','ACK','RESOLVED')), resolved_at TEXT, by_user TEXT, dedupe TEXT);
CREATE TABLE IF NOT EXISTS inspections(
  id INTEGER PRIMARY KEY, batch_id INTEGER NOT NULL, at TEXT, inspector TEXT, checks TEXT, result TEXT CHECK(result IN ('PASS','FAIL')),
  grade TEXT, notes TEXT, lab_report TEXT, synthetic INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS approvals(
  id INTEGER PRIMARY KEY, batch_id INTEGER NOT NULL, kind TEXT CHECK(kind IN ('HARVEST','LISTING')), requested_by TEXT, requested_at TEXT,
  inspection_id INTEGER, approver TEXT, decided_at TEXT, decision TEXT CHECK(decision IN ('PENDING','APPROVED','REJECTED')), note TEXT, fingerprint TEXT);
CREATE TABLE IF NOT EXISTS lots(
  id INTEGER PRIMARY KEY, code TEXT UNIQUE, batch_id INTEGER NOT NULL, kg REAL, kg_left REAL CHECK(kg_left >= 0), bag_kg REAL, bags INTEGER,
  grade TEXT, packed_at TEXT, status TEXT DEFAULT 'AVAILABLE', by_user TEXT, synthetic INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS buyers(
  id TEXT PRIMARY KEY, name TEXT, kind TEXT, area TEXT, lat REAL, lon REAL, demand_kg_month REAL, max_price REAL, min_grade TEXT,
  contact_enc TEXT, contact_masked TEXT, email TEXT, token_hash TEXT UNIQUE, token_hint TEXT, lang TEXT DEFAULT 'en',
  synthetic INTEGER DEFAULT 0, created_at TEXT);
CREATE TABLE IF NOT EXISTS listings(
  id INTEGER PRIMARY KEY, lot_id INTEGER NOT NULL, batch_id INTEGER, kg_listed REAL, price_per_kg REAL, price_basis TEXT, grade TEXT,
  status TEXT DEFAULT 'OPEN' CHECK(status IN ('OPEN','CLOSED')), created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS orders(
  id INTEGER PRIMARY KEY, code TEXT UNIQUE, listing_id INTEGER, lot_id INTEGER, buyer_id TEXT, kg REAL, price_per_kg REAL, amount REAL,
  status TEXT CHECK(status IN ('PLACED','CONFIRMED','PAID','DISPATCHED','DELIVERED','CANCELLED')), delivery TEXT,
  idem_key TEXT UNIQUE, created_by TEXT, created_at TEXT, updated_at TEXT, synthetic INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS payments(
  id INTEGER PRIMARY KEY, order_id INTEGER, amount REAL, method TEXT, status TEXT CHECK(status IN ('INITIATED','VERIFIED','FAILED','EXCEPTION')),
  gateway TEXT, gateway_order TEXT UNIQUE, gateway_ref TEXT UNIQUE, receipt_no TEXT UNIQUE, created_at TEXT, verified_at TEXT, synthetic INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS webhook_events(event_id TEXT PRIMARY KEY, source TEXT, received_at TEXT, verified INTEGER, outcome TEXT, payload TEXT);
CREATE TABLE IF NOT EXISTS reuse(id INTEGER PRIMARY KEY, lot_id INTEGER, kg REAL, purpose TEXT, at TEXT, by_user TEXT, synthetic INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY, batch_id INTEGER, unit_id TEXT, at TEXT, lang TEXT, text TEXT, observations TEXT,
  method TEXT, by_user TEXT);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, at TEXT, actor TEXT, role TEXT, action TEXT, entity TEXT,
  entity_id TEXT, detail TEXT, ip TEXT, prev_hash TEXT, hash TEXT);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'AUDIT_APPEND_ONLY'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'AUDIT_APPEND_ONLY'); END;
CREATE TABLE IF NOT EXISTS outbox(id INTEGER PRIMARY KEY, kind TEXT, target TEXT, payload TEXT, status TEXT DEFAULT 'PENDING',
  attempts INTEGER DEFAULT 0, next_at TEXT, last_error TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS idx_read_unit ON readings(unit_id, chamber, at);
CREATE INDEX IF NOT EXISTS idx_read_batch ON readings(batch_id, at);
CREATE INDEX IF NOT EXISTS idx_events_batch ON events(batch_id, at);
CREATE INDEX IF NOT EXISTS idx_alerts_state ON alerts(state, at);
"""


def conn():
    c = getattr(_local, "c", None)
    if c is None:
        os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
        c = sqlite3.connect(DB_PATH, timeout=30, isolation_level=None, check_same_thread=False)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA foreign_keys=ON")
        c.execute("PRAGMA busy_timeout=30000")
        _local.c = c
    return c


def init():
    c = conn()
    c.executescript(SCHEMA)
    c.executescript(_trigger_sql())


@contextmanager
def tx():
    with WRITE_LOCK:
        c = conn()
        c.execute("BEGIN IMMEDIATE")
        try:
            yield c
            c.execute("COMMIT")
        except Exception:
            c.execute("ROLLBACK")
            raise


def q(sql, args=()):
    return [dict(r) for r in conn().execute(sql, args).fetchall()]


def q1(sql, args=()):
    r = conn().execute(sql, args).fetchone()
    return dict(r) if r else None


def scalar(sql, args=()):
    r = conn().execute(sql, args).fetchone()
    return r[0] if r else None


def get_setting(key, default=None):
    r = q1("SELECT value FROM settings WHERE key=?", (key,))
    return json.loads(r["value"]) if r else default


def set_setting(c, key, value):
    c.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
              (key, json.dumps(value)))
