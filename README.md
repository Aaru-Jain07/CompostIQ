<div align="center">

<img src="docs/hero.svg" alt="CompostIQ — Peel to soil. Proven." width="100%">

# CompostIQ

**AI-powered, IoT-enabled smart dustbin and decentralised organic waste-to-compost platform for housing societies.**
*Peel to soil. Proven.*

![python](https://img.shields.io/badge/python-3.9%2B%20stdlib%20only-7CFF6B?style=flat-square&labelColor=040604)
![install](https://img.shields.io/badge/install-none-D4FF5A?style=flat-square&labelColor=040604)
![esp32](https://img.shields.io/badge/ESP32-DS18B20%20·%20capacitive%20·%20HX711-FFB547?style=flat-square&labelColor=040604)
![tests](https://img.shields.io/badge/tests-17%20passing-7CFF6B?style=flat-square&labelColor=040604)
![interlocks](https://img.shields.io/badge/interlock%20suite-14%2F14-7CFF6B?style=flat-square&labelColor=040604)
![languages](https://img.shields.io/badge/languages-13%20Indian-4FC3F7?style=flat-square&labelColor=040604)

**Team Table For Two**: Aaradhya Jain & Aaditya Kore · DJ Sanghvi College of Engineering, Mumbai

</div>

---

## 60-second summary

Mumbai makes about **6,500 tonnes of waste a day, and 72.6% of it is wet**. Societies above 100 kg/day must compost on site, yet only **784 of 2,609** bulk generators actually process their wet waste. Most society compost pits can't show a batch record, a temperature log or a buyer.

**CompostIQ** gives every kitchen peel a passport:

1. A **smart bin** keeps wet and dry waste apart, weighs every deposit on a load cell, and logs it to a wing and a batch. Plastic, glass and metal are removed and counted.
2. An **ESP32** reads a waterproof **DS18B20**, a **capacitive moisture** probe and an **HX711 load cell** every minute, then signs each packet (HMAC-SHA256) and sends it by **HTTP or MQTT**.
3. A **deterministic rules engine** recommends stirring, a measured water spray (by mass balance) or dry leaves. Every motor or pump command passes **safety checks on the server and again on the device**, and moisture is **re-checked** after every correction.
4. **AI-assisted maturity estimation** gives a percentage with six named reasons, an ETA range and a minimum curing time. It is always labelled **ESTIMATE**.
5. A batch becomes **Ready for Harvest** only after an **inspection** and a **second person's approval with a one-time code** (maker-checker). A database trigger refuses any other route, and a SHA-256 fingerprint flags later changes.
6. Harvests are **weighed** (measured, kept apart from the prediction), packed into lots, **reused** in the society or **sold** through a **circular marketplace**. Buyers are matched by distance, demand, grade and price, order through a private link, and their orders turn **paid only after a signed gateway webhook**.
7. **Impact** reporting covers measured kg processed, produced, reused and sold, plus labelled estimates (CO₂e, landfill diversion). Everything sits in a **hash-chained audit log**.

## Run it (one command, nothing to install)

```bash
python dev_server.py            # opens http://localhost:8000 with a labelled demo world
python dev_server.py --reset    # rebuild the demo world
python dev_server.py --phone    # reachable from a phone (operator app) or a real ESP32 on your Wi-Fi
python -m unittest discover -s tests -v
```

| Demo login (password `Compost@2026`) | Role |
|---|---|
| `society@compostiq.demo` | Society administrator: lists compost, adds buyers and people, approves |
| `operator@compostiq.demo` | Processing operator: sensors, stirring, intake, inspections, phone app |
| `operator2@compostiq.demo` | Second operator, the checker who approves harvests |
| `buyer@compostiq.demo` | Compost buyer: marketplace and own orders |
| `admin@compostiq.demo` | Platform administrator: all six societies, fleet map, audit |

## 🧑‍⚖️ Judge's 5-minute tour

1. **Landing**: the ad flies God's-eye over Mumbai (Dadar market → Kanjurmarg → Deonar → a Powai society → a nursery → rooftops). Move over the **3D CompostIQ Core**: it glows with the pilot drum's live temperature. Hover to stir, click to drop peels in.
2. **03 · Try to break it**: push moisture above 55% and press *Spray*. The safety checks refuse it and name the rule. Then try *Lid open* and *Stir*.
3. Sign in as **operator** and go to **Control → ☀ Dry spell**. Watch moisture fall, the alert fire, the **automatic spray** queue, and the moisture **re-check** toast.
4. **Batches → MT-0005**: read *why* the maturity estimate is what it is. Record an inspection under **Quality** and request approval.
5. Sign in as **operator2**: get the code under **Quality** and approve. The batch is now **READY** with a fingerprint. Operator 1 cannot approve their own batch.
6. Harvest **MT-0004** on the load cell, pack it, list it, then open the **buyer link** (landing footer). Order and pay by UPI: the order turns PAID only when the webhook arrives.
7. Open **`/p/MT-0004`**, the public passport behind every bag's QR code.

## Architecture

```mermaid
flowchart LR
  subgraph Society["Housing society"]
    BIN["Smart bin<br/>wet / dry + load cell"] --> DRUM["60 L stirred drum<br/>DS18B20 · capacitive · HX711"]
    DRUM --> TRAY["Curing tray<br/>2nd probe"]
    ESP["ESP32 firmware<br/>HMAC-signed · offline buffer<br/>local interlocks"]
    DRUM -.sensors.-> ESP
    ESP -.relays.-> DRUM
  end
  ESP -- "HTTP POST /api/device/readings<br/>or MQTT compostiq/U01/readings" --> ING
  subgraph Server["python dev_server.py (stdlib)"]
    ING["Ingest<br/>validate · dedupe seq · anomaly"] --> ENG["Rules engine v1.3<br/>recommend · interlocks · maturity · yield"]
    ENG --> Q["Command queue<br/>STIR · SPRAY → device ack → re-check"]
    ENG --> DB[("SQLite<br/>stage triggers · append-only audit")]
    MKT["Marketplace<br/>match · price · orders"] --> PAY["Payments<br/>signed webhook only"]
    DB --- MKT
    SSE["SSE live bus"]
  end
  Q -- "commands in response / MQTT cmd" --> ESP
  SSE --> CC["Command centre<br/>digital twin"] & OP["Operator app<br/>offline queue"]
  MKT --> BUY["Buyer private link"]
  DB --> PASS["Public passport /p/MT-####<br/>QR on every bag"]
  WX["Open-Meteo"] --> ENG
```

```mermaid
stateDiagram-v2
  [*] --> ACTIVE: intake (wings, load cell)
  ACTIVE --> CURING: hot phase over (≥48 h at ≥55 °C, core < 46 °C)
  CURING --> ACTIVE: re-heats after turning
  CURING --> READY: passing inspection + SECOND person + one-time code
  READY --> CURING: failed re-check
  READY --> HARVESTED: measured final weight
  HARVESTED --> [*]: lots → reuse / sale (paid only on webhook)
```

## Features vs the problem statement

| Requirement | How CompostIQ does it |
|---|---|
| Smart dustbin + segregation | Wet/dry bins. Accepted organics are listed and rejects (plastic, glass, metal, foil…) are removed at the bin, weighed and counted per wing. |
| Batch management | Unique `MT-####` per batch with waste types, start weight, collection date and source wings. Intake is idempotent. |
| Temperature / moisture monitoring | DS18B20 and a capacitive probe with two-point calibration (`raw_to_pct`), shown live with history charts and reference bands. |
| ESP32 + live data | Signed HTTP (always on) or MQTT bridge (`MQTT_HOST`), sequence-number idempotency, offline buffer replay, connectivity ONLINE / STALE / OFFLINE. |
| Automatic stirring | Interval schedule plus earlier stirs when hot or wet. Interlocks: lid, over-current, cool-down, daily cap, run time. The firmware repeats them. |
| Moisture management + re-check | Water from mass balance toward 52%, dry material from the inverse balance. Per-spray and daily caps, no spraying at ≥55% or on stale data. Automatic re-check logs before and after. |
| AI-assisted maturity + anomalies | Six-factor explainable estimate with an ETA range and a minimum-curing gate. Robust z-score and step anomaly detection. Sensor-fault codes. |
| Output prediction | Normal-prior yield model that learns from every measured harvest. Always labelled PREDICTED, never shown as measured. |
| Quality + operator approval | Checklist with sensor-backed items, then maker-checker approval with a one-time code. A DB trigger blocks READY without approval. The fingerprint goes out of date if the record changes. |
| Inventory + circular marketplace | Lots and bags, internal reuse, listings at indicative prices, buyer matching, orders, dispatch and delivery, a buyer private link, UPI, a signed webhook. |
| Dashboard, RBAC, impact | Command centre with a live digital twin. Platform admin, society admin, operator and buyer roles scoped by society. Measured impact kept apart from labelled estimates. |
| Scalability | Multi-society data model, fleet map, MQTT for many devices, retention roll-up. |

**Extras:** a live 3D compost drum (raw WebGL, no library), a God's-eye ad over real Mumbai with a procedural soundtrack, a scroll 3D story on satellite buildings, VERMI the earthworm robot (voice and text, 13 languages), Indian-language operator notes checked against the sensor, live weather advice, a public batch passport with QR (our own QR encoder), Word/PDF/CSV exports, a test lab, a hash-chained audit log with CSV export, and an offline-first operator app.

## Honest capability matrix

| Area | Status |
|---|---|
| Rules engine, interlocks, maturity, prediction, marketplace, payments flow, audit | ✅ Working, unit-tested (17 tests, interlock suite 14/14) |
| Device protocol (signed HTTP, acks, idempotency) | ✅ Working, proven with `tools/device_sim.py` |
| ESP32 firmware | ✅ Written for the listed sensors and relays · ⚠️ calibrate pump flow, HX711 scale and moisture ADC on your hardware |
| Demo readings | ⚠️ **Simulated** (physics model) and stored as `SIM`. A connected ESP32 marks its unit `REAL`. |
| Maturity accuracy | ⚠️ 96.7% on **synthetic** histories, which shows consistency, not field accuracy. Real harvests feed the learning loop. |
| Grades | ⚠️ Internal grade only. A certification claim (e.g. FCO compost spec) needs a lab report attached. |
| Prices | ⚠️ Indicative, configurable table, not live market quotes |
| CO₂e | ⚠️ Estimate (0.5 kg CO₂e per kg diverted, order of magnitude); site-specific |
| Payments | Signed sandbox gateway by default · Razorpay test mode with keys |
| Email / SMS alerts | SMTP if configured (demo: only to `COMPOSTIQ_TEST_EMAIL`), otherwise logged as SANDBOX |

## Configuration (`.env`, all optional)

```ini
MQTT_HOST=test.mosquitto.org      # MQTT bridge (HTTP device ingest always works)
GEMINI_API_KEY=...                # VERMI phrasing only - numbers always come from the engine
RAZORPAY_KEY_ID=... / RAZORPAY_KEY_SECRET=...
SMTP_USER=... / SMTP_PASS=... / COMPOSTIQ_TEST_EMAIL=you@example.com
GOOGLE_CLIENT_ID=... / GITHUB_CLIENT_ID=... / GITHUB_CLIENT_SECRET=...
COMPOSTIQ_RETAIN_RAW_DAYS=120
```

Keys stay server-side in `.env` and never reach the browser.

## Repository map

```
dev_server.py            one command to run everything
server/engine.py         the rules engine (pure functions: sensors, corrections, interlocks, maturity, yield, grade, matching, notes)
server/ops.py            ingest, alerts, command queue + re-checks, lifecycle, approvals, inventory, orders, payments
server/sim.py            compost physics simulator + labelled demo world
server/api.py            HTTP API, device endpoints, RBAC, SSE, photo cache
server/mqtt.py · qr.py · docs.py · testlab.py · assistant.py
firmware/compostiq_unit/     ESP32 sketch + wiring guide
tools/device_sim.py      ESP32 emulator (same protocol)
web/                     landing, sign-in, command centre, operator app, buyer link, passport, guide, status
tests/test_compostiq.py
```

## Sources

Mumbai waste volume and composition: Free Press Journal (Oct 2025). Bulk-generator rule and compliance: BMC via Free Press Journal. Kanjurmarg methane plume: IndiaSpend / Newslaundry (Jun 2026). Photos: Wikimedia Commons under free licences, fetched once and credited at `/credits`. Satellite imagery: Esri World Imagery. Buildings and roads: © OpenStreetMap contributors.

## Deploying

- **Render (full experience, recommended):** New → Blueprint → this repo. Uses `render.yaml` + `Dockerfile`: one always-on server with live push updates and a background simulator.
- **Vercel (works too):** import the repo, framework preset "Other", no build command. `vercel.json` sends every URL to `api/index.py`. On Vercel the app runs in serverless mode: the demo world is built in `/tmp` on each cold start, the simulator advances on each request instead of in the background, the dashboard refreshes every few seconds instead of live push, and sign-in uses signed tokens. Set `COMPOSTIQ_SESSION_KEY` (any long random string) in Vercel's environment variables so sign-ins survive redeploys.
