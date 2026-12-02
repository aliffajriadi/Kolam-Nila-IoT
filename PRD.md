# Prompt: Backend + MQTT Consumer — Sistem Kontrol Kualitas Air Kolam Ikan Nila

## Konteks proyek

Kamu membangun **backend** untuk sistem IoT kontrol kualitas air kolam ikan nila (Tugas Akhir, metode Fuzzy Self-Tuning PID).

- ESP32 membaca sensor pH, suhu (DS18B20), dan Dissolved Oxygen (DO), menjalankan Fuzzy-PID, mengendalikan 4 aktuator (aerator PWM, heater, pompa buang, pompa isi), lalu mengirim data lewat **MQTT**.
- Broker: **Mosquitto** (sudah jalan di VPS yang sama, `localhost:1883`, auth username/password + ACL).
- Backend ini bertugas:
  1. Subscribe semua data dari ESP32 dan menyimpannya ke MySQL.
  2. Menyediakan REST API untuk web panel (frontend dibuat terpisah nanti).
  3. Mengirim perintah ke ESP32 lewat MQTT dan melacak konfirmasinya (ACK).
  4. Menghitung metrik pengujian (uji komunikasi MQTT dan uji respon kontrol) untuk laporan TA.

Referensi tampilan web yang akan memakai API ini ada di `docs/panel-kolam-nila.html` (desain statis, data dummy). Baca file itu untuk memahami data apa saja yang dibutuhkan tiap halaman. **Jangan** membangun frontend di tugas ini.

## Stack (wajib)

- Node.js 20+, TypeScript, **pnpm**
- **Fastify** untuk REST API
- **mqtt** (MQTT.js) untuk client MQTT
- **Prisma** + **MySQL**
- **zod** untuk validasi payload MQTT dan body request
- **pino** untuk logging (bawaan Fastify)
- Dijalankan dengan **pm2** di VPS (sertakan `ecosystem.config.cjs`)

API dan MQTT client berjalan dalam **satu proses** (`apps/server`). Struktur repo:

```
apps/server          → Fastify + MQTT client + job
apps/simulator       → script Node yang berpura-pura jadi ESP32
packages/shared      → konstanta topic, schema zod payload, tipe TS (dipakai server, simulator, dan frontend nanti)
packages/db          → Prisma schema + client
docs/                → MQTT_CONTRACT.md, API.md, panel-kolam-nila.html
```

## Konfigurasi (.env)

Jangan hardcode kredensial. Sediakan `.env.example`:

```
DATABASE_URL=mysql://user:pass@localhost:3306/kolam_nila
MQTT_URL=mqtt://localhost:1883
MQTT_USERNAME=server
MQTT_PASSWORD=
MQTT_CLIENT_ID=kolam-server
DEVICE_IDS=01
PORT=4000
JWT_SECRET=
ADMIN_USERNAME=admin
ADMIN_PASSWORD=
CMD_ACK_TIMEOUT_MS=5000
DEVICE_OFFLINE_AFTER_MS=15000
CORS_ORIGIN=http://localhost:3000
```

## Kontrak MQTT (sumber kebenaran — tulis juga ke `docs/MQTT_CONTRACT.md`)

Base topic: `kolam/{deviceId}/...` (deviceId saat ini `01`). Semua payload JSON. `ts` = epoch milidetik dari ESP32 (sinkron NTP). `seq` = nomor urut paket per jenis topic, naik terus, reset ke 0 saat ESP reboot.

| Topic | Arah | QoS | Retain | Frekuensi |
|---|---|---|---|---|
| `kolam/{id}/sensor` | ESP → | 0 | tidak | tiap 2 detik |
| `kolam/{id}/aktuator` | ESP → | 0 | tidak | saat berubah + tiap 10 detik |
| `kolam/{id}/kontrol` | ESP → | 0 | tidak | tiap 2 detik |
| `kolam/{id}/status` | ESP → | 1 | **ya** | saat connect + tiap 30 detik; juga Last Will |
| `kolam/{id}/cmd` | server → ESP | 1 | tidak | saat ada perintah |
| `kolam/{id}/ack` | ESP → | 1 | tidak | balasan tiap perintah |

### sensor
```json
{ "seq": 1532, "ts": 1764688800123, "ph": 7.42, "suhu": 28.1, "do": 5.62 }
```
Nilai sensor boleh `null` jika sensor error.

### aktuator
```json
{ "seq": 210, "ts": 1764688800123, "aerator": 46, "heater": 0, "pompa_buang": 0, "pompa_isi": 0 }
```
`aerator` = duty PWM 0–100 (%). Lainnya 0/1.

### kontrol
```json
{
  "seq": 1532, "ts": 1764688800123,
  "mode": "auto", "metode": "fuzzy-pid",
  "loops": [
    { "param": "ph",   "sp": 7.5, "pv": 7.42, "e": 0.08,  "de": -0.01, "kp": 2.43, "ki": 0.08, "kd": 0.61, "u": 35.2 },
    { "param": "suhu", "sp": 28,  "pv": 28.1, "e": -0.1,  "de": 0.02,  "kp": 4.10, "ki": 0.02, "kd": 1.20, "u": 0 },
    { "param": "do",   "sp": 5,   "pv": 5.62, "e": -0.62, "de": 0.03,  "kp": 3.50, "ki": 0.12, "kd": 0.42, "u": 46 }
  ]
}
```
`mode`: `auto` | `manual`. `metode`: `fuzzy-pid` | `pid`. `u` = output kontrol 0–100.

### status (retained)
```json
{ "online": true, "ts": 1764688800123, "fw": "1.0.0", "ip": "192.168.1.42", "rssi": -58, "uptime_s": 12345, "heap": 182000 }
```
Last Will (retained): `{ "online": false }`

### cmd (server → ESP)
```json
{ "id": "c8f4…uuid", "ts": 1764688800123, "type": "set_mode", "data": { "mode": "manual" } }
```
Jenis `type` dan isi `data`:
- `set_mode` → `{ "mode": "auto" | "manual" }`
- `set_metode` → `{ "metode": "fuzzy-pid" | "pid" }`
- `set_setpoint` → `{ "param": "ph"|"suhu"|"do", "sp": number }`
- `set_gain` → `{ "param": "...", "kp": number, "ki": number, "kd": number }` (gain awal)
- `override` → `{ "aktuator": "aerator"|"heater"|"pompa_buang"|"pompa_isi", "value": number }` (hanya diterima ESP saat mode manual)
- `test_aktuator` → `{ "aktuator": "...", "duration_s": 5 }`
- `reboot` → `{}`

### ack (ESP → server)
```json
{ "id": "c8f4…uuid", "ok": true, "msg": "", "ts": 1764688800300 }
```
`ok: false` + `msg` alasan jika ditolak (misal override saat mode auto).

## Perilaku MQTT client di server

- Connect dengan `clean: false`, `reconnectPeriod: 2000`, client id tetap. Log setiap connect/disconnect/error.
- Subscribe `kolam/+/sensor`, `kolam/+/aktuator`, `kolam/+/kontrol`, `kolam/+/status`, `kolam/+/ack`.
- Ambil `deviceId` dari topic. Abaikan device yang tidak ada di `DEVICE_IDS` (log warning).
- **Validasi setiap payload dengan zod**. Payload invalid: log + simpan ringkasan ke `activity_log` (jenis `invalid_payload`), jangan crash.
- Catat `receivedAt` (waktu server) untuk setiap pesan. `delayMs = receivedAt - ts` (boleh negatif kecil karena beda jam; simpan apa adanya).
- **Batch insert**: tampung sensor/kontrol di buffer, flush ke DB tiap 2 detik atau 200 baris (mana yang lebih dulu).
- Simpan state terakhir tiap device di memori (sensor, aktuator, kontrol, status, lastSeenAt) untuk endpoint "latest" tanpa query DB.
- Device dianggap **offline** jika status `online:false` diterima ATAU tidak ada pesan apa pun selama `DEVICE_OFFLINE_AFTER_MS`. Catat transisi online/offline ke `device_status_log` dan `activity_log`.
- Deteksi **kejadian** dari data dan simpan ke `activity_log` (sumber `device`), misal: parameter masuk zona waspada/bahaya, aktuator berubah nyala/mati, ganti mode/metode. Jangan spam: catat hanya saat status berubah.

## Perintah (command) dan ACK

- `POST /api/devices/:id/commands` → validasi body sesuai `type`, buat record `command` status `pending`, publish ke `kolam/{id}/cmd` (QoS 1), kembalikan record.
- Saat ACK dengan `id` sama diterima → update status `ok`/`rejected`, simpan `ackAt`, `latencyMs`, `msg`.
- Tidak ada ACK dalam `CMD_ACK_TIMEOUT_MS` → status `timeout`.
- Setiap perintah dicatat ke `activity_log` (sumber `user`, dengan username).
- `set_setpoint` dan `set_gain` yang sukses juga memperbarui tabel `control_setting` (nilai konfigurasi terakhir yang diketahui).

## Skema database (Prisma, sesuaikan nama kalau perlu)

- `Device` — id ("01"), name, createdAt
- `SensorReading` — id, deviceId, seq, ts (DateTime dari ESP), receivedAt, delayMs, ph?, suhu?, do? — index (deviceId, ts)
- `ActuatorReading` — id, deviceId, seq, ts, receivedAt, aerator, heater, pompaBuang, pompaIsi
- `ControlReading` — id, deviceId, seq, ts, receivedAt, mode, metode, param, sp, pv, e, de, kp, ki, kd, u — index (deviceId, param, ts). Satu baris per loop.
- `DeviceStatusLog` — id, deviceId, online, fw?, ip?, rssi?, uptimeS?, heap?, at
- `Command` — id (uuid), deviceId, type, data (Json), status (pending|ok|rejected|timeout), msg?, createdBy, createdAt, ackAt?, latencyMs?
- `ControlSetting` — deviceId + param (unik), sp, kp, ki, kd, updatedAt
- `Threshold` — param (unik), safeMin, safeMax, warnMin, warnMax (status: aman di dalam safe, waspada di dalam warn, bahaya di luar warn). Seed default: pH 7.0–8.0 / 6.5–8.5; suhu 25–30 / 23–32; DO 5–8 / 3.5–9.
- `MqttTestSession` — id, deviceId, location, startedAt, endedAt?, sent, received, lost, avgDelayMs, minDelayMs, maxDelayMs, successRate
- `ResponseTest` — id, deviceId, param, metode, sp, band (misal 0.05), startedAt, endedAt?, initialValue, finalValue, overshootPct, settlingTimeS, steadyStateErrorPct, status (running|stable|not_stable)
- `ActivityLog` — id, at, source (user|device|broker|system), actor?, event, detail
- `User` — id, username (unik), passwordHash (bcrypt/argon2), createdAt

Sediakan migrasi dan `prisma/seed.ts` (device 01, threshold default, user admin dari env).

## REST API (prefix `/api`, tulis juga ke `docs/API.md`)

Auth: `POST /api/auth/login` → JWT (httpOnly cookie atau Bearer). Semua endpoint lain wajib login, kecuali `GET /api/health`.

Ringkasan & realtime:
- `GET /api/devices/:id/latest` → sensor, aktuator, kontrol, status, online, lastSeenAt, status per parameter (aman/waspada/bahaya berdasarkan `Threshold`)
- `GET /api/devices/:id/stream` → **Server-Sent Events** yang mengirim event `sensor`, `aktuator`, `kontrol`, `status`, `ack`, `event` begitu diterima dari MQTT (cadangan jika frontend tidak memakai MQTT over WebSocket)
- `GET /api/devices/:id/events?limit=20` → kejadian terbaru dari `activity_log`

Data historis:
- `GET /api/devices/:id/sensor?from&to&interval=raw|1m|5m|1h` → agregasi rata-rata per bucket bila interval bukan raw
- `GET /api/devices/:id/aktuator?from&to`
- `GET /api/devices/:id/kontrol?param&from&to&interval`
- `GET /api/devices/:id/export.csv?type=sensor|aktuator|kontrol&from&to` → stream CSV (jangan load semua ke memori)

Kontrol:
- `POST /api/devices/:id/commands`, `GET /api/devices/:id/commands?limit=20`
- `GET /api/devices/:id/settings` → mode/metode terakhir + `ControlSetting` per parameter
- `GET /api/thresholds`, `PUT /api/thresholds/:param`

Pengujian:
- `POST /api/devices/:id/tests/mqtt/start` (body: location) → buat sesi; selama sesi aktif, hitung dari pesan `sensor`: `sent` = selisih seq terbesar − seq pertama + 1, `received` = jumlah pesan unik, `lost` = sent − received, delay min/avg/max, successRate. Tangani seq reset (ESP reboot) sebagai segmen baru.
- `POST /api/devices/:id/tests/mqtt/stop`, `GET /api/devices/:id/tests/mqtt` (riwayat), `GET /api/devices/:id/tests/mqtt/current` (live)
- `POST /api/devices/:id/tests/response/start` (body: param, metode, sp, band) → kirim `set_metode` dan `set_setpoint` lewat mekanisme command, catat `initialValue` = pv terakhir
- `POST /api/devices/:id/tests/response/stop` → hitung dari `ControlReading` dalam rentang sesi:
  - overshoot % = (puncak melewati sp searah respon − sp) / |sp − initial| × 100, minimal 0
  - settling time = waktu sejak start sampai pv masuk dan **tetap** di dalam sp ± band·sp hingga akhir sesi
  - steady-state error % = |sp − rata-rata pv di 10% akhir sesi| / sp × 100
  - status `stable` jika settling time ditemukan
- `GET /api/devices/:id/tests/response` (riwayat + bisa difilter param/metode), `GET /api/devices/:id/tests/response/:testId/series` (data pv & sp untuk grafik)

Lain-lain:
- `GET /api/activity?limit&before` (log aktivitas, paginasi kursor)
- `GET /api/health` → status DB, status koneksi MQTT, uptime

Semua response JSON konsisten: sukses `{ data }`, error `{ error: { code, message } }` dengan status HTTP yang tepat.

## Simulator (`apps/simulator`)

Script yang berpura-pura jadi ESP32 memakai user `esp-kolam01`, supaya backend bisa dites tanpa alat:
- Publish `status` (retained) + set Last Will saat connect.
- Model sederhana: pH, suhu, DO bergerak pelan dengan noise menuju setpoint; aktuator ikut bereaksi (DO turun → aerator naik, suhu rendah → heater nyala).
- Publish `sensor`, `kontrol`, `aktuator` sesuai frekuensi kontrak, dengan `seq` dan `ts`.
- Subscribe `cmd`, terapkan perubahan (mode, metode, setpoint, gain, override hanya saat manual), balas `ack` setelah 100–300 ms. Tolak override saat mode auto dengan `ok:false`.
- Opsi CLI: `--loss 0.01` (drop paket acak), `--disturb suhu:-3` (beri gangguan untuk uji respon), `--device 01`.

## Kriteria selesai

1. `pnpm install && pnpm db:migrate && pnpm db:seed && pnpm dev` menjalankan server; `pnpm sim` menjalankan simulator.
2. Dengan simulator jalan: data masuk ke tabel, `GET /latest` berubah tiap 2 detik, SSE mengalirkan event.
3. Kirim `set_mode manual` lalu `override heater 1` → command berstatus `ok` dengan latency; override saat mode auto → `rejected`.
4. Matikan simulator → dalam ≤15 detik device menjadi offline dan tercatat di log.
5. Sesi uji MQTT dengan `--loss 0.02` menghasilkan packet loss ≈2%.
6. Uji respon dengan `--disturb suhu:-3` menghasilkan overshoot, settling time, dan SSE yang masuk akal.
7. Payload rusak tidak membuat server crash.
8. Ada unit test (vitest) untuk: schema zod, perhitungan metrik MQTT, perhitungan overshoot/settling/SSE.
9. `README.md`: cara setup lokal, deploy ke VPS dengan pm2, contoh `.env`, dan cara mengetes dengan MQTTX / mosquitto_pub.

## Aturan kerja

- Mulai dengan menulis `packages/shared` (konstanta topic + schema zod) dan `docs/MQTT_CONTRACT.md`, karena itu dipakai bersama oleh server, simulator, firmware, dan frontend.
- Kerjakan bertahap dan commit per bagian: shared → db → mqtt consumer → API → command/ack → pengujian → simulator → test → README.
- Kode dan nama variabel dalam bahasa Inggris; komentar yang menjelaskan logika kontrol/pengujian boleh bahasa Indonesia supaya mudah dijelaskan saat sidang.
- Jangan menambah fitur di luar dokumen ini tanpa bertanya.
