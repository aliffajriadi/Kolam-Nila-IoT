# REST API — Kolam Nila

Base URL: `http://<host>:4000/api`

- **Format sukses**: `{ "data": ... }`
- **Format error**: `{ "error": { "code": "...", "message": "..." } }` dengan status HTTP yang sesuai
  (`400 VALIDATION_ERROR`, `401 UNAUTHORIZED` / `INVALID_CREDENTIALS`, `404 NOT_FOUND` / `DEVICE_NOT_FOUND` / `NO_TEST`, `409 TEST_RUNNING`, `500 INTERNAL_ERROR`, `503 MQTT_UNAVAILABLE`).
- **Waktu**: query `from`/`to` menerima ISO 8601 (`2026-12-02T10:00:00Z`). Default rentang = 30 menit terakhir. Respons memakai ISO string.
- **Auth**: semua endpoint wajib login kecuali `GET /health` dan `POST /auth/login`.
  Kirim `Authorization: Bearer <token>` **atau** cookie httpOnly `token` (otomatis di-set saat login; perlu `credentials: 'include'` di frontend, dan untuk `EventSource` gunakan `{ withCredentials: true }`).

## Auth

### `POST /auth/login`
Body `{ "username": "admin", "password": "..." }` → `{ data: { token, username } }` + set cookie `token` (berlaku 7 hari).

### `POST /auth/logout` (publik)
Menghapus cookie `token`.

### `GET /auth/me`
`{ data: { username } }` — dipakai panel untuk cek sesi login.

## Ringkasan & realtime

### `GET /devices/:id/latest`
State terakhir dari memori (tanpa query DB).
```json
{ "data": {
  "deviceId": "01", "online": true, "lastSeenAt": "2026-12-02T10:00:02.000Z",
  "sensor":   { "seq": 12, "ts": 1764688800123, "ph": 7.42, "suhu": 28.1, "do": 5.62, "receivedAt": 1764688800140 },
  "aktuator": { "seq": 3, "ts": ..., "aerator": 46, "heater": 0, "pompa_buang": 0, "pompa_isi": 0, "receivedAt": ... },
  "kontrol":  { "seq": 12, "ts": ..., "mode": "auto", "metode": "fuzzy-pid", "loops": [ ... ], "receivedAt": ... },
  "status":   { "online": true, "fw": "1.0.0", "ip": "...", "rssi": -58, "uptime_s": 12345, "heap": 182000, ... },
  "paramStatus": { "ph": "aman", "suhu": "aman", "do": "waspada" }
} }
```
`paramStatus`: `aman` | `waspada` | `bahaya` | `null` (sensor error / belum ada data), berdasarkan tabel threshold.

### `GET /devices/:id/stream` — Server-Sent Events
Event yang dikirim begitu pesan MQTT diterima:

| event | data |
|---|---|
| `sensor` | payload sensor + `receivedAt`, `delayMs`, `paramStatus` |
| `aktuator` | payload aktuator + `receivedAt` |
| `kontrol` | payload kontrol + `receivedAt` |
| `status` | payload status + `online`, `lastSeenAt` |
| `ack` | record `Command` yang sudah diperbarui (`ok` / `rejected` / `timeout`) |
| `event` | baris baru `ActivityLog` untuk device ini |

Heartbeat komentar `: hb` tiap 15 detik.

### `GET /devices/:id/events?limit=20`
Kejadian terbaru (ActivityLog milik device ini), terbaru dulu. `limit` 1–500.

## Data historis

### `GET /devices/:id/sensor?from&to&interval=raw|1m|5m|1h`
- `raw`: `[{ ts, seq, delayMs, ph, suhu, do }]`
- selain raw: rata-rata per bucket `[{ ts, ph, suhu, do }]` (`ts` = awal bucket)

### `GET /devices/:id/aktuator?from&to`
`[{ ts, seq, aerator, heater, pompaBuang, pompaIsi }]`

### `GET /devices/:id/kontrol?param&from&to&interval`
- `raw`: `[{ ts, mode, metode, param, sp, pv, e, de, kp, ki, kd, u }]`
- selain raw: rata-rata per bucket per param `[{ ts, param, sp, pv, e, de, kp, ki, kd, u }]`

### `GET /devices/:id/export.csv?type=sensor|aktuator|kontrol&from&to`
File CSV di-stream (dibaca per 1000 baris).

## Kontrol

### `POST /devices/:id/commands`
Body = salah satu bentuk di [MQTT_CONTRACT.md](./MQTT_CONTRACT.md#cmd-server--esp) (tanpa `id`/`ts`), contoh:
```json
{ "type": "override", "data": { "aktuator": "heater", "value": 1 } }
```
→ `201 { data: Command }` dengan `status: "pending"`. Status akhir datang lewat SSE `ack` atau `GET /commands`.

`Command`: `{ id, deviceId, type, data, status: pending|ok|rejected|timeout, msg, createdBy, createdAt, ackAt, latencyMs }`

### `GET /devices/:id/commands?limit=20`
Riwayat perintah, terbaru dulu.

### `GET /devices/:id/settings`
```json
{ "data": { "mode": "auto", "metode": "fuzzy-pid",
  "params": [ { "deviceId": "01", "param": "suhu", "sp": 28, "kp": 4.1, "ki": 0.02, "kd": 1.2, "updatedAt": "..." } ] } }
```
`mode`/`metode` dari data kontrol terakhir (atau perintah sukses terakhir bila ESP belum mengirim). `params` = nilai `set_setpoint`/`set_gain` terakhir yang di-ACK ok.

### `GET /thresholds`
`[{ param, safeMin, safeMax, warnMin, warnMax }]`

### `PUT /thresholds/:param`
Body `{ safeMin, safeMax, warnMin, warnMax }` dengan `warnMin ≤ safeMin < safeMax ≤ warnMax`.

## Pengujian

### Uji komunikasi MQTT
- `POST /devices/:id/tests/mqtt/start` body `{ "location": "Kolam belakang" }` → `201`; `409` bila masih ada sesi berjalan.
- `GET /devices/:id/tests/mqtt/current` → hasil live atau `null`:
  `{ id, location, startedAt, sent, received, lost, successRate, avgDelayMs, minDelayMs, maxDelayMs }`
- `POST /devices/:id/tests/mqtt/stop` → sesi tersimpan.
- `GET /devices/:id/tests/mqtt?limit=50` → riwayat.

Perhitungan dari pesan `sensor`: `sent` = Σ(seq terbesar − seq pertama + 1) per segmen, `received` = jumlah pesan unik, `lost = sent − received`, `successRate = received/sent × 100`. Seq yang turun (ESP reboot) memulai segmen baru.

### Uji respon kontrol
- `POST /devices/:id/tests/response/start` body `{ "param": "suhu", "metode": "fuzzy-pid", "sp": 28, "band": 0.05 }`
  → mengirim `set_metode` + `set_setpoint`, mencatat `initialValue` = pv terakhir. Respons `{ test, commands }`.
- `POST /devices/:id/tests/response/stop` → hitung metrik dari data kontrol selama sesi:
  - `overshootPct` = (puncak melewati sp searah respon − sp) / |sp − awal| × 100, minimal 0.
    "Awal" = simpangan terbesar dari sp (pv saat mulai pada uji step, titik terdalam pada uji gangguan).
  - `settlingTimeS` = detik sejak mulai sampai pv masuk dan tetap di sp ± band·|sp| sampai akhir.
  - `steadyStateErrorPct` = |sp − rata-rata pv 10% akhir sesi| / |sp| × 100.
  - `status` = `stable` bila settling time ditemukan, selain itu `not_stable`.
- `GET /devices/:id/tests/response?param&metode&limit` → riwayat.
- `GET /devices/:id/tests/response/:testId/series` → `{ test, series: [{ ts, pv, sp, u }] }` untuk grafik.

## Konfigurasi MQTT

### `GET /mqtt/config`
`{ data: { url, username, clientId, espHost, hasPassword, connected, deviceIds } }` — password tidak pernah dikirim.

### `PUT /mqtt/config`
Body `{ url, clientId, username?, password?, clearPassword?, espHost? }`. `password` kosong = pakai yang lama.
Disimpan di tabel `AppSetting` (menimpa nilai `.env`), server memutus koneksi lama lalu menyambung ulang dan menunggu maks. 15 detik.
Respons menambahkan `connected` dan `error`. `espHost` hanya dipakai untuk dokumentasi ESP32 di panel.

## Lain-lain

### `GET /activity?limit=50&before=<id>`
Log aktivitas semua sumber (`user` | `device` | `broker` | `system`), terbaru dulu.
Respons `{ data: [...], nextBefore }` — halaman berikutnya: `?before=<nextBefore>` (null bila habis).

### `GET /health` (publik)
`{ data: { db: "ok"|"error", mqtt: "connected"|"disconnected", uptimeS } }` — `503` bila DB error.
