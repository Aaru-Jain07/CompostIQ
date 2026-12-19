"""CompostIQ - run everything with ONE command:   python dev_server.py
Zero installs: Python 3.9+ standard library only. Opens http://localhost:8000
Flags:  --reset     wipe the database and start again (demo world is rebuilt)
        --empty     start with no demo data (use with --reset) - only real devices and your own records
        --phone     also listen on your Wi-Fi so a phone (operator app) or a real ESP32 can reach the server
        --port N    use another port
        --no-sim    do not drive simulated units (only real ESP32 packets)"""
import os
import sys
import threading
import webbrowser
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from server import config as C  # noqa: E402

if "--phone" in sys.argv:
    C.HOST = "0.0.0.0"
if "--port" in sys.argv:
    C.PORT = int(sys.argv[sys.argv.index("--port") + 1])
    C.PUBLIC_URL = os.environ.get("PUBLIC_URL", f"http://localhost:{C.PORT}")
if "--no-sim" in sys.argv:
    C.SIM_ENABLED = False

from server import api, db, jobs, mqtt, seed, sim  # noqa: E402


def lan_ip():
    import socket
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return None


def main():
    if "--reset" in sys.argv and os.path.exists(db.DB_PATH):
        for ext in ("", "-wal", "-shm"):
            try:
                os.remove(db.DB_PATH + ext)
            except FileNotFoundError:
                pass
    db.init()
    fresh = seed.seed()
    if fresh and "--empty" not in sys.argv:
        print("[demo] building the labelled DEMO world (invented societies at real Mumbai localities)...")
        r = sim.load()
        print(f"[demo] {r['societies']} societies · {r['units']} units · {r['batches']} batches · {r['readings']:,} sensor readings · {r['orders']} verified orders")
    elif fresh:
        print("[setup] empty start - connect an ESP32 (firmware/compostiq_unit) or add records in the command centre")
    jobs.start()
    mqtt.start()
    api.prefetch_photos()
    srv = ThreadingHTTPServer((C.HOST, C.PORT), api.Handler)
    srv.daemon_threads = True
    url = f"http://localhost:{C.PORT}"
    ip = lan_ip()
    lan = f"http://{ip}:{C.PORT}" if ip and C.HOST in ("0.0.0.0", "") else "run  python dev_server.py --phone  to reach it from a phone / ESP32"
    print(f"""
   ___                            _   ___ ___
  / __|___ _ __  _ __  ___ ___| |_|_ _/ _ \\    Peel to soil. Proven.
 | (__/ _ \\ '  \\| '_ \\/ _ (_-<  _|| | (_) |   AI + IoT smart dustbin & decentralised compost platform
  \\___\\___/_|_|_| .__/\\___/__/\\__|___\\__\\_\\   team Table For Two
                |_|

  Open  {url}
  On your Wi-Fi: {lan}     operator app: /operator.html
  Demo logins (password {seed.DEMO_PASSWORD}):
    society@compostiq.demo     society administrator (approves listings, sees everything in the society)
    operator@compostiq.demo    processing operator (sensors, stirring, intake, inspections)
    operator2@compostiq.demo   second operator - the checker who approves harvests (maker-checker)
    buyer@compostiq.demo       compost buyer (marketplace, own orders)
    admin@compostiq.demo       platform administrator (all societies)
  Real ESP32: see firmware/compostiq_unit/README.md   ·   device secrets: data/devices.local.json
  Ctrl+C to stop.
""")
    if "--no-browser" not in sys.argv:
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")


if __name__ == "__main__":
    main()
