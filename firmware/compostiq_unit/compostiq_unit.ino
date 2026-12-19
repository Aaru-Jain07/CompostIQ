/*  CompostIQ unit firmware - ESP32 (Arduino core 2.x / 3.x)
    Reads: 2x DS18B20 (drum core + curing tray), 2x capacitive soil-moisture v2.0 (ADC), 4x load cell + HX711 (drum weight),
           reed switch on the lid, ACS712 current sensor on the stir motor.
    Drives: stir motor relay/MOSFET, 12 V spray pump relay.
    Talks: signed HTTPS/HTTP JSON to the CompostIQ server (HMAC-SHA256 over the exact body). Optional MQTT (same signature).
    Safety: EVERY command is re-checked here before a relay switches (lid, over-current, cool-down, run time, moisture, water caps).
            The server can only ask. If Wi-Fi is down, readings are buffered (sequence-numbered, replayed later, never double-counted)
            and the local stir schedule keeps running so the pile does not go anaerobic.
    Libraries (Library Manager): OneWire, DallasTemperature, HX711 (by Bogdan Necula). HMAC uses mbedtls (built into ESP32 core). */
#include <WiFi.h>
#include <HTTPClient.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <HX711.h>
#include <Preferences.h>
#include "mbedtls/md.h"
#include "time.h"
#include "secrets.h"          // copy secrets.h.example -> secrets.h (never commit it)

// ---------------- pins ----------------
#define PIN_ONEWIRE     4
#define PIN_MOIST_DRUM  34
#define PIN_MOIST_CURE  35
#define PIN_HX_DOUT     16
#define PIN_HX_SCK      17
#define PIN_MOTOR       26
#define PIN_PUMP        27
#define PIN_LID         25    // reed switch to GND, INPUT_PULLUP: LOW = lid closed
#define PIN_MOTOR_AMPS  32    // ACS712-05B analog out
#define PIN_LED         2

// ---------------- limits (mirror the server rules; device is the last line of defence) ----------------
const uint32_t REPORT_MS        = 60UL * 1000;
const uint32_t STIR_COOLDOWN_MS = 20UL * 60 * 1000;
const uint16_t STIR_MAX_S       = 120;
const float    MOTOR_TRIP_A     = 4.5;     // over-current trip (auger jammed)
const float    SPRAY_BLOCK_PCT  = 55.0;
const uint16_t SPRAY_MAX_ML     = 400;
const uint16_t WATER_DAY_MAX_ML = 1500;
const float    PUMP_ML_PER_S    = 18.0;    // calibrate: run pump 10 s into a jug, divide ml by 10
const uint32_t LOCAL_STIR_MS    = 6UL * 3600 * 1000;   // autonomous schedule when the server is unreachable
int MOIST_DRY_RAW = 3200, MOIST_WET_RAW = 1350;        // two-point calibration (air-dry vs in water)
float HX_SCALE = 21450.0;                              // calibrate with a known weight

OneWire oneWire(PIN_ONEWIRE);
DallasTemperature ds(&oneWire);
DeviceAddress probeDrum, probeCure;
HX711 scale;
Preferences prefs;

struct Reading { uint32_t seq; char chamber[5]; float t; int raw; float w; time_t ts; };
Reading buf[96];
int bufN = 0;
uint32_t seq = 0, lastReport = 0, lastStir = 0, lastServerOk = 0;
uint16_t waterToday = 0; int waterDay = -1;
bool motorFault = false;

String hmacHex(const String& msg) {
  byte out[32];
  mbedtls_md_context_t ctx;
  mbedtls_md_init(&ctx);
  mbedtls_md_setup(&ctx, mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), 1);
  mbedtls_md_hmac_starts(&ctx, (const unsigned char*)DEVICE_SECRET, strlen(DEVICE_SECRET));
  mbedtls_md_hmac_update(&ctx, (const unsigned char*)msg.c_str(), msg.length());
  mbedtls_md_hmac_finish(&ctx, out);
  mbedtls_md_free(&ctx);
  char hex[65];
  for (int i = 0; i < 32; i++) sprintf(hex + i * 2, "%02x", out[i]);
  return String(hex);
}

float moisturePct(int raw) {
  float p = (float)(MOIST_DRY_RAW - raw) / (MOIST_DRY_RAW - MOIST_WET_RAW) * 100.0;
  return constrain(p, 0, 100);
}

int readAdcAvg(int pin) { long s = 0; for (int i = 0; i < 16; i++) { s += analogRead(pin); delay(2); } return s / 16; }

float motorAmps() {   // ACS712-05B: 185 mV/A around Vcc/2 (through a 2:3 divider on 5 V modules)
  long s = 0; for (int i = 0; i < 20; i++) s += analogRead(PIN_MOTOR_AMPS);
  float v = (s / 20.0) / 4095.0 * 3.3 * 1.5;
  return fabs(v - 2.5) / 0.185;
}

bool lidClosed() { return digitalRead(PIN_LID) == LOW; }

String isoTime(time_t t) { struct tm tm; localtime_r(&t, &tm); char b[32]; strftime(b, sizeof(b), "%Y-%m-%dT%H:%M:%S+05:30", &tm); return String(b); }

void sample() {
  ds.requestTemperatures();
  float tDrum = ds.getTempC(probeDrum), tCure = ds.getTempC(probeCure);
  if (tDrum == DEVICE_DISCONNECTED_C) tDrum = -127.0;      // server flags TEMP_SENSOR_DISCONNECTED
  if (tCure == DEVICE_DISCONNECTED_C) tCure = -127.0;
  float w = scale.is_ready() ? scale.get_units(10) : NAN;
  time_t now; time(&now);
  if (bufN >= 96) { memmove(buf, buf + 1, sizeof(Reading) * 95); bufN = 95; }   // oldest dropped only after 96 min offline
  buf[bufN++] = { ++seq, "DRUM", tDrum, readAdcAvg(PIN_MOIST_DRUM), w, now };
  if (bufN >= 96) { memmove(buf, buf + 1, sizeof(Reading) * 95); bufN = 95; }
  buf[bufN++] = { ++seq, "CURE", tCure, readAdcAvg(PIN_MOIST_CURE), NAN, now };
  prefs.putUInt("seq", seq);
}

String bodyJson() {
  String b = "{\"readings\":[";
  for (int i = 0; i < bufN; i++) {
    Reading& r = buf[i];
    b += "{\"seq\":" + String(r.seq) + ",\"chamber\":\"" + r.chamber + "\",\"temp_c\":" + String(r.t, 2) + ",\"moist_raw\":" + String(r.raw);
    if (!isnan(r.w)) b += ",\"weight_kg\":" + String(r.w, 2);
    b += ",\"rssi\":" + String(WiFi.RSSI()) + ",\"lid_open\":" + String(lidClosed() ? 0 : 1) + ",\"motor_fault\":" + String(motorFault ? 1 : 0);
    b += ",\"ts\":\"" + isoTime(r.ts) + "\",\"fw\":\"compostiq-fw 1.2.0\"}";
    if (i < bufN - 1) b += ",";
  }
  return b + "]}";
}

void ack(long id, const char* status, const String& extra) {
  if (id < 0) { Serial.printf("[local] %s %s\n", status, extra.c_str()); return; }   // locally scheduled action: nothing to acknowledge
  String body = "{\"action_id\":" + String(id) + ",\"status\":\"" + status + "\"" + extra + "}";
  HTTPClient http; http.begin(String(SERVER_URL) + "/api/device/ack");
  http.addHeader("Content-Type", "application/json"); http.addHeader("X-Device-Id", DEVICE_ID); http.addHeader("X-Signature", hmacHex(body));
  http.POST(body); http.end();
}

void runStir(long id, int secs) {
  if (!lidClosed()) { ack(id, "REFUSED", ",\"reason\":\"lid open\""); return; }
  if (motorFault) { ack(id, "REFUSED", ",\"reason\":\"motor fault latched\""); return; }
  if (millis() - lastStir < STIR_COOLDOWN_MS && lastStir) { ack(id, "REFUSED", ",\"reason\":\"cooldown\""); return; }
  secs = constrain(secs, 5, STIR_MAX_S);
  uint32_t t0 = millis(); digitalWrite(PIN_MOTOR, HIGH);
  float peak = 0; const char* why = nullptr;
  while (millis() - t0 < (uint32_t)secs * 1000) {
    float a = motorAmps(); peak = max(peak, a);
    if (millis() - t0 > 800 && a > MOTOR_TRIP_A) { why = "over-current trip"; motorFault = true; break; }   // ignore inrush
    if (!lidClosed()) { why = "lid opened during stir"; break; }
    delay(50);
  }
  digitalWrite(PIN_MOTOR, LOW); lastStir = millis();
  String extra = ",\"ran_ms\":" + String(millis() - t0) + ",\"peak_amps\":" + String(peak, 2);
  if (why) ack(id, "REFUSED", extra + ",\"reason\":\"" + why + "\""); else ack(id, "DONE", extra);
}

void runSpray(long id, int ml) {
  float m = moisturePct(readAdcAvg(PIN_MOIST_DRUM));
  struct tm tm; time_t now; time(&now); localtime_r(&now, &tm);
  if (tm.tm_yday != waterDay) { waterDay = tm.tm_yday; waterToday = 0; }
  if (m >= SPRAY_BLOCK_PCT) { ack(id, "REFUSED", ",\"reason\":\"moisture " + String(m, 1) + "% - too wet\""); return; }
  if (ml <= 0 || ml > SPRAY_MAX_ML) { ack(id, "REFUSED", ",\"reason\":\"per-spray cap\""); return; }
  if (waterToday + ml > WATER_DAY_MAX_ML) { ack(id, "REFUSED", ",\"reason\":\"daily water cap\""); return; }
  uint32_t ms = (uint32_t)(ml / PUMP_ML_PER_S * 1000);
  digitalWrite(PIN_PUMP, HIGH); delay(ms); digitalWrite(PIN_PUMP, LOW);
  waterToday += ml;
  ack(id, "DONE", ",\"ran_ms\":" + String(ms) + ",\"moisture_before\":" + String(m, 1));
}

void handleCommands(const String& resp) {   // minimal parser for [{"id":N,"kind":"STIR","amount":45}, ...]
  int p = resp.indexOf("\"commands\"");
  while ((p = resp.indexOf("\"id\":", p)) > 0) {
    long id = resp.substring(p + 5).toInt();
    int k = resp.indexOf("\"kind\":\"", p); String kind = resp.substring(k + 8, resp.indexOf("\"", k + 8));
    int a = resp.indexOf("\"amount\":", p); int amount = (int)resp.substring(a + 9).toFloat();
    if (kind == "STIR") runStir(id, amount); else if (kind == "SPRAY") runSpray(id, amount); else ack(id, "REFUSED", ",\"reason\":\"unknown command\"");
    p = a + 9;
  }
}

bool upload() {
  if (WiFi.status() != WL_CONNECTED || bufN == 0) return false;
  String body = bodyJson();
  HTTPClient http; http.begin(String(SERVER_URL) + "/api/device/readings"); http.setTimeout(8000);
  http.addHeader("Content-Type", "application/json"); http.addHeader("X-Device-Id", DEVICE_ID); http.addHeader("X-Signature", hmacHex(body));
  int code = http.POST(body);
  String resp = code > 0 ? http.getString() : "";
  http.end();
  if (code == 200) { bufN = 0; lastServerOk = millis(); handleCommands(resp); digitalWrite(PIN_LED, LOW); return true; }
  Serial.printf("[upload] HTTP %d %s\n", code, resp.c_str());
  digitalWrite(PIN_LED, HIGH);
  return false;
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_MOTOR, OUTPUT); pinMode(PIN_PUMP, OUTPUT); digitalWrite(PIN_MOTOR, LOW); digitalWrite(PIN_PUMP, LOW);   // relays OFF first
  pinMode(PIN_LID, INPUT_PULLUP); pinMode(PIN_LED, OUTPUT);
  analogReadResolution(12); analogSetAttenuation(ADC_11db);
  prefs.begin("compostiq", false); seq = prefs.getUInt("seq", 0) + 10;   // jump ahead after a reboot so no sequence number is reused
  ds.begin(); ds.setResolution(12);
  if (!ds.getAddress(probeDrum, 0)) Serial.println("[ds18b20] drum probe missing");
  if (!ds.getAddress(probeCure, 1)) Serial.println("[ds18b20] cure probe missing");
  scale.begin(PIN_HX_DOUT, PIN_HX_SCK); scale.set_scale(HX_SCALE); scale.tare();
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  for (int i = 0; i < 40 && WiFi.status() != WL_CONNECTED; i++) delay(250);
  configTime(19800, 0, "pool.ntp.org", "time.google.com");   // IST
  Serial.printf("[compostiq] %s up, wifi %s\n", DEVICE_ID, WiFi.status() == WL_CONNECTED ? "ok" : "offline (buffering)");
}

void loop() {
  if (millis() - lastReport >= REPORT_MS || lastReport == 0) {
    lastReport = millis();
    sample();
    if (WiFi.status() != WL_CONNECTED) WiFi.reconnect();
    upload();
  }
  // autonomous safety net: server unreachable for > 1 h -> keep the local stir schedule (all local interlocks still apply)
  if (millis() - lastServerOk > 3600UL * 1000 && millis() - lastStir > LOCAL_STIR_MS && lidClosed() && !motorFault) {
    Serial.println("[local] server unreachable - scheduled stir");
    runStir(-1, 45);
  }
  delay(200);
}
