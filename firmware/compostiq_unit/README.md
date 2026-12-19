# CompostIQ unit — ESP32 build guide

## Wiring

| Part | ESP32 pin | Notes |
|---|---|---|
| DS18B20 ×2 (drum core, curing tray) | GPIO 4 (shared OneWire bus) | 4.7 kΩ pull-up from data to 3.3 V. Use waterproof steel probes and push them into the pile core. |
| Capacitive moisture v2.0 (drum) | GPIO 34 (ADC1) | 3.3 V supply. Calibrate dry (in air) and wet (in a cup of water). Set `MOIST_DRY_RAW` / `MOIST_WET_RAW` here **and** in Units → settings. |
| Capacitive moisture v2.0 (tray) | GPIO 35 (ADC1) | Same calibration. |
| HX711 DOUT / SCK | GPIO 16 / 17 | Four 50 kg half-bridge load cells under the drum frame, in a Wheatstone bridge. |
| Stir motor relay/MOSFET | GPIO 26 | 12 V geared DC motor driving the auger. Flyback diode across the motor. |
| Spray pump relay | GPIO 27 | 12 V diaphragm pump with a mist nozzle. Calibrate `PUMP_ML_PER_S`. |
| Lid reed switch | GPIO 25 | To GND, with INPUT_PULLUP. LOW means the lid is closed, and the motor runs only then. |
| ACS712-05B motor current | GPIO 32 | Trips at 4.5 A (jammed auger), which latches `motor_fault`. |

## Flash

1. In the Arduino IDE, install the ESP32 board package and these libraries: **OneWire**, **DallasTemperature**, **HX711** (Bogdan Necula).
2. Copy `secrets.h.example` to `secrets.h` and fill in your Wi-Fi, server URL, unit ID and device secret.
3. On the laptop, run `python dev_server.py --phone` so the ESP32 can reach it on your Wi-Fi.
4. Flash the sketch. Once the first signed packet arrives, the unit switches from **SIM** to **REAL** in the command centre.

## Protocol (also used by `tools/device_sim.py`)

- `POST /api/device/readings` with headers `X-Device-Id` and `X-Signature = hex(HMAC-SHA256(body, secret))`. The body is `{"readings":[{seq, chamber, temp_c, moist_raw, weight_kg, rssi, lid_open, motor_fault, ts, fw}, …]}`. The response carries pending `commands`.
- `POST /api/device/ack` with a signed body `{action_id, status: DONE|REFUSED, ran_ms, reason?}`.
- Sequence numbers are idempotent. A buffered packet replayed after an outage is never stored twice.
- MQTT (optional, set `MQTT_HOST` on the server): publish `{"body": "<signed json>", "sig": "<hex>"}` to `compostiq/<unit>/readings`, and subscribe to `compostiq/<unit>/cmd`.

## Safety on the device (independent of the server)

The motor needs the lid closed, no over-current trip, a 20-minute cool-down and runs for at most 120 s. The pump is refused when moisture is 55% or higher, a spray is capped at 400 ml, and daily water at 1,500 ml. Relays start OFF at boot. If the server has been unreachable for more than an hour, the unit keeps its own 6-hour stir schedule, with all local checks still applied.
