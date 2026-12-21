"""Bake the real streets around every ad stop (OpenStreetMap via Overpass) so the ad never waits on a live query.
Usage (needs internet once):  python tools/bake_streets.py      -> web/data/streets/<slug>.json
Data: OpenStreetMap contributors, ODbL. Re-run after changing a stop's place in data/photos.json."""
import json, math, os, sys, time, urllib.parse, urllib.request
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "web", "data", "streets")
MIRRORS = ["https://overpass-api.de/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter", "https://overpass.private.coffee/api/interpreter"]
R = 600
def h(n): x = math.sin(n * 12.9898 + 4.1414) * 43758.5453; return x - math.floor(x)
def query(lat, lon):
    a = f"(around:{R},{lat:.5f},{lon:.5f})"
    q = (f'[out:json][timeout:60];(way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|service|footway|pedestrian)$"]{a};'
         f'way["building"]{a};node["highway"~"^(crossing|traffic_signals|bus_stop)$"]{a};node["natural"="tree"]{a};);out body geom;')
    for url in MIRRORS:
        for attempt in range(3):
            try:
                req = urllib.request.Request(url, data=urllib.parse.urlencode({"data": q}).encode(), headers={"User-Agent": "CompostIQ-bake/1.0"})
                with urllib.request.urlopen(req, timeout=90) as r:
                    return json.loads(r.read())
            except Exception as e:
                print("  ", url, "failed:", e); time.sleep(2 * 2 ** attempt)
    raise SystemExit("all Overpass mirrors failed")
def compact(osm, lat0, lon0):
    kx, ky = 111320 * math.cos(math.radians(lat0)), 110574
    P = lambda la, lo: [round((lo - lon0) * kx, 1), round(-(la - lat0) * ky, 1)]
    out = {"source": "OpenStreetMap contributors (ODbL), fetched " + time.strftime("%Y-%m-%d"), "origin": {"lat": lat0, "lon": lon0}, "roads": [], "buildings": [], "points": []}
    for e in osm.get("elements", []):
        t = e.get("tags", {})
        if e["type"] == "way" and e.get("geometry"):
            p = [P(g["lat"], g["lon"]) for g in e["geometry"]]
            if "building" in t:
                try: hgt = float(t.get("height", "x"))
                except ValueError:
                    try: hgt = float(t.get("building:levels", "x")) * 3.2
                    except ValueError: hgt = 6 + math.floor(h(e["id"]) * 7) * 3.2
                out["buildings"].append({"id": e["id"], "h": round(hgt, 1), "p": p})
            elif "highway" in t:
                try: lanes = int(t.get("lanes", "0").split(";")[0])
                except ValueError: lanes = 0
                out["roads"].append({"id": e["id"], "k": t["highway"], "l": lanes, "o": 1 if t.get("oneway") == "yes" else 0, "p": p})
        elif e["type"] == "node":
            out["points"].append({"k": t.get("highway") or t.get("natural") or t.get("amenity"), "p": P(e["lat"], e["lon"])})
    return out
if __name__ == "__main__":
    shots = json.load(open(os.path.join(ROOT, "data", "photos.json"), encoding="utf-8"))
    shots = shots if isinstance(shots, list) else shots.get("photos", [])
    os.makedirs(OUT, exist_ok=True)
    only = set(sys.argv[1:])
    for s in shots:
        if s.get("lat") is None or (only and s["slug"] not in only): continue
        print(s["slug"], s["lat"], s["lon"])
        d = compact(query(s["lat"], s["lon"]), s["lat"], s["lon"])
        json.dump(d, open(os.path.join(OUT, s["slug"] + ".json"), "w"), separators=(",", ":"))
        print(f"   roads {len(d['roads'])}, buildings {len(d['buildings'])}, points {len(d['points'])}")
        time.sleep(3)
