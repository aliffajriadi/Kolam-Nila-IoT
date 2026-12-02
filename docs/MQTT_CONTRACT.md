# Kontrak MQTT — Kolam Nila

Sumber kebenaran untuk firmware ESP32, server, simulator, dan frontend.
Implementasi schema (zod): `packages/shared/src/index.ts`.

- Base topic: `kolam/{deviceId}/...` (deviceId saat ini `01`).
- Semua payload JSON (UTF-8).
- `ts` = epoch **milidetik** dari ESP32 (sinkron NTP).
- `seq` = nomor urut paket **per jenis topic**, naik terus, reset ke 0 saat ESP reboot.

| Topic | Arah | QoS | Retain | Frekuensi |
|---|---|---|---|---|
| `kolam/{id}/sensor` | ESP → server | 0 | tidak | tiap 2 detik |
| `kolam/{id}/aktuator` | ESP → server | 0 | tidak | saat berubah + tiap 10 detik |
| `kolam/{id}/kontrol` | ESP → server | 0 | tidak | tiap 2 detik |
| `kolam/{id}/status` | ESP → server | 1 | **ya** | saat connect + tiap 30 detik; juga Last Will |
| `kolam/{id}/cmd` | server → ESP | 1 | tidak | saat ada perintah |
| `kolam/{id}/ack` | ESP → server | 1 | tidak | balasan tiap perintah |

## sensor
```json
{ "seq": 1532, "ts": 1764688800123, "ph": 7.42, "suhu": 28.1, "do": 5.62 }
```
`ph`, `suhu`, `do` boleh `null` jika sensor error.

## aktuator
```json
{ "seq": 210, "ts": 1764688800123, "aerator": 46, "heater": 0, "pompa_buang": 0, "pompa_isi": 0 }
```
`aerator` = duty PWM 0–100 (%). `heater`, `pompa_buang`, `pompa_isi` = 0/1.

## kontrol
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
- `mode`: `auto` | `manual`
- `metode`: `fuzzy-pid` | `pid`
- `param`: `ph` | `suhu` | `do`; `u` = output kontrol 0–100; `pv` boleh `null` jika sensor error.

## status (retained)
```json
{ "online": true, "ts": 1764688800123, "fw": "1.0.0", "ip": "192.168.1.42", "rssi": -58, "uptime_s": 12345, "heap": 182000 }
```
Last Will (retained, QoS 1): `{ "online": false }`

## cmd (server → ESP)
```json
{ "id": "c8f4…uuid", "ts": 1764688800123, "type": "set_mode", "data": { "mode": "manual" } }
```

| `type` | `data` |
|---|---|
| `set_mode` | `{ "mode": "auto" \| "manual" }` |
| `set_metode` | `{ "metode": "fuzzy-pid" \| "pid" }` |
| `set_setpoint` | `{ "param": "ph" \| "suhu" \| "do", "sp": number }` |
| `set_gain` | `{ "param": "...", "kp": number, "ki": number, "kd": number }` (gain awal) |
| `override` | `{ "aktuator": "aerator" \| "heater" \| "pompa_buang" \| "pompa_isi", "value": number }` — hanya diterima saat mode `manual`; aerator 0–100, lainnya 0/1 |
| `test_aktuator` | `{ "aktuator": "...", "duration_s": 5 }` (1–60 detik) |
| `reboot` | `{}` |

## ack (ESP → server)
```json
{ "id": "c8f4…uuid", "ok": true, "msg": "", "ts": 1764688800300 }
```
`ok: false` + `msg` berisi alasan jika ditolak (misal override saat mode auto).
ESP wajib membalas **setiap** `cmd`. Jika server tidak menerima ack dalam `CMD_ACK_TIMEOUT_MS` (default 5 s), perintah dianggap `timeout`.

## Akun broker (ACL yang disarankan)

| User | Publish | Subscribe |
|---|---|---|
| `esp-kolam01` | `kolam/01/sensor`, `aktuator`, `kontrol`, `status`, `ack` | `kolam/01/cmd` |
| `server` | `kolam/+/cmd` | `kolam/+/sensor`, `aktuator`, `kontrol`, `status`, `ack` |
