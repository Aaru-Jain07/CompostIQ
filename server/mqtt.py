"""Optional MQTT bridge (MQTT 3.1.1, QoS 0, stdlib sockets only). Off unless MQTT_HOST is set in .env.

Topics (prefix defaults to 'compostiq'):
  compostiq/<unit>/readings   device -> server   JSON {"body": "<the exact JSON the device signed>", "sig": "<hex HMAC-SHA256>"}
  compostiq/<unit>/cmd        server -> device   JSON [{"id":.., "kind":"STIR"|"SPRAY", "amount":..}]
  compostiq/<unit>/ack        device -> server   JSON {"body": "...", "sig": "..."}  body = {"action_id":.., "status":"DONE"|"REFUSED", ...}
The SAME HMAC device signature is required as over HTTP - a public broker cannot inject readings."""
import json
import socket
import struct
import threading
import time

from . import config as C

STATUS = {"enabled": bool(C.MQTT_HOST), "connected": False, "host": C.MQTT_HOST, "last_error": None, "messages": 0}
_sock = None
_lock = threading.Lock()


def _enc_str(s):
    b = s.encode()
    return struct.pack("!H", len(b)) + b


def _remaining(n):
    out = b""
    while True:
        d = n % 128
        n //= 128
        out += bytes([d | (0x80 if n else 0)])
        if not n:
            return out


def _packet(ptype, body):
    return bytes([ptype]) + _remaining(len(body)) + body


def _read(sock, n):
    buf = b""
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise ConnectionError("broker closed")
        buf += chunk
    return buf


def _read_packet(sock):
    h = _read(sock, 1)[0]
    mult, val = 1, 0
    while True:
        d = _read(sock, 1)[0]
        val += (d & 127) * mult
        mult *= 128
        if not d & 128:
            break
    return h, _read(sock, val) if val else b""


def publish(topic, payload):
    with _lock:
        if not _sock:
            return False
        body = _enc_str(topic) + (payload if isinstance(payload, bytes) else json.dumps(payload).encode())
        try:
            _sock.sendall(_packet(0x30, body))
            return True
        except Exception as e:
            STATUS["last_error"] = str(e)
            return False


def _handle(topic, payload):
    from . import ops
    parts = topic.split("/")
    if len(parts) != 3:
        return
    _, unit, kind = parts
    try:
        msg = json.loads(payload.decode())
        raw = msg["body"].encode()
        ops.verify_device(unit, raw, msg.get("sig"))
        body = json.loads(raw.decode())
        if kind == "readings":
            for r in (body.get("readings") or [body]):
                r.setdefault("transport", "MQTT")
                ops.ingest(unit, r.get("chamber", "DRUM"), r, "REAL")
            cmds = ops.pending_commands(unit, mark_sent=True)
            if cmds:
                publish(f"{C.MQTT_PREFIX}/{unit}/cmd", cmds)
        elif kind == "ack":
            ops.device_ack(unit, int(body["action_id"]), body.get("status", "DONE"), {k: v for k, v in body.items() if k not in ("action_id", "status")})
        STATUS["messages"] += 1
    except Exception as e:
        STATUS["last_error"] = f"{topic}: {type(e).__name__} {e}"


def _run():
    global _sock
    backoff = 2
    while True:
        try:
            s = socket.create_connection((C.MQTT_HOST, C.MQTT_PORT), timeout=10)
            flags = 0x02 | (0xC0 if C.MQTT_USER else 0)
            body = _enc_str("MQTT") + bytes([4, flags]) + struct.pack("!H", 60) + _enc_str("compostiq-server-" + str(int(time.time()) % 100000))
            if C.MQTT_USER:
                body += _enc_str(C.MQTT_USER) + _enc_str(C.MQTT_PASS or "")
            s.sendall(_packet(0x10, body))
            h, b = _read_packet(s)
            if h >> 4 != 2 or b[1] != 0:
                raise ConnectionError(f"CONNACK refused ({b[1] if len(b) > 1 else '?'})")
            for i, t in enumerate((f"{C.MQTT_PREFIX}/+/readings", f"{C.MQTT_PREFIX}/+/ack")):
                s.sendall(_packet(0x82, struct.pack("!H", i + 1) + _enc_str(t) + b"\x00"))
            with _lock:
                _sock = s
            STATUS.update(connected=True, last_error=None)
            backoff = 2
            s.settimeout(30)
            last_ping = time.time()
            while True:
                try:
                    h, b = _read_packet(s)
                except socket.timeout:
                    h = None
                if h is not None and h >> 4 == 3:
                    tl = struct.unpack("!H", b[:2])[0]
                    topic = b[2:2 + tl].decode()
                    off = 2 + tl + (2 if (h >> 1) & 3 else 0)
                    _handle(topic, b[off:])
                if time.time() - last_ping > 25:
                    with _lock:
                        s.sendall(b"\xc0\x00")
                    last_ping = time.time()
        except Exception as e:
            STATUS.update(connected=False, last_error=f"{type(e).__name__}: {e}")
            with _lock:
                _sock = None
            time.sleep(backoff)
            backoff = min(60, backoff * 2)


def start():
    if C.MQTT_HOST:
        threading.Thread(target=_run, daemon=True, name="compostiq-mqtt").start()
