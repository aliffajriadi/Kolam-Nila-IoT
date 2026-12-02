# Backend Kolam Nila — Fuzzy Self-Tuning PID

Backend IoT kontrol kualitas air kolam ikan nila: menerima data ESP32 lewat MQTT, menyimpan ke database,
menyediakan REST API + SSE untuk web panel, mengirim perintah ke ESP32 (dengan ACK), dan menghitung
metrik pengujian (uji komunikasi MQTT, uji respon kontrol) untuk laporan TA.

```
apps/server       Fastify + MQTT client + job (satu proses) + web panel (public/)
apps/simulator    simulator ESP32 + broker MQTT dev (aedes)
packages/shared   konstanta topic, schema zod, tipe TS
packages/db       Prisma schema, migrasi, seed
docs/             MQTT_CONTRACT.md, API.md, panel-kolam-nila.html
```

Dokumen: [kontrak MQTT](docs/MQTT_CONTRACT.md) · [REST API](docs/API.md)

> **Catatan sementara**: database memakai **SQLite** (file `packages/db/prisma/dev.db`) dan untuk
> development ada broker MQTT kecil (`pnpm broker`) karena Mosquitto belum tersedia.
> Cara pindah ke MySQL dan Mosquitto ada di bawah.

## Setup lokal

Butuh Node.js ≥ 20.12 dan pnpm.

```bash
cp .env.example .env          # isi JWT_SECRET dan ADMIN_PASSWORD
pnpm install
pnpm db:migrate               # buat database + tabel
pnpm db:seed                  # device 01, threshold default, user admin dari .env
```

Jalankan (tiga terminal):

```bash
pnpm broker                   # broker MQTT dev di :1883 (lewati jika sudah ada Mosquitto)
pnpm dev                      # server di http://localhost:4000
pnpm sim                      # simulator ESP32
```

Web panel: buka **http://localhost:4000** lalu login dengan `ADMIN_USERNAME`/`ADMIN_PASSWORD`.
Panel disajikan oleh server yang sama (`apps/server/public/`), memakai REST API + SSE di atas.
`docs/panel-kolam-nila.html` tetap sebagai desain statis (data dummy).

Di panel → **Pengaturan**: koneksi broker MQTT bisa diubah langsung (tersimpan di database, menimpa `.env`,
tanpa restart), dan ada dokumentasi untuk ESP32 (host broker, topik, payload, perintah/ack, contoh kode Arduino)
plus daftar REST API.

Opsi simulator (setelah `pnpm sim`):

| Opsi | Arti |
|---|---|
| `--device 01` | id device |
| `--loss 0.02` | buang 2% paket sensor/kontrol/aktuator secara acak (untuk uji MQTT) |
| `--disturb suhu:-3` | 10 detik setelah start, suhu turun 3 °C (untuk uji respon) |

Unit test: `pnpm test` · cek tipe: `pnpm typecheck`

### `.env`

| Variabel | Contoh | Keterangan |
|---|---|---|
| `DATABASE_URL` | `file:./dev.db` | SQLite, relatif ke `packages/db/prisma/` |
| `MQTT_URL` | `mqtt://localhost:1883` | |
| `MQTT_USERNAME` / `MQTT_PASSWORD` | `server` / … | akun server di Mosquitto |
| `MQTT_CLIENT_ID` | `kolam-server` | tetap, karena `clean: false` |
| `DEVICE_IDS` | `01` | dipisah koma; device lain diabaikan |
| `PORT` | `4000` | |
| `JWT_SECRET` | string acak ≥ 16 karakter | `openssl rand -hex 32` |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | `admin` / … | dipakai `pnpm db:seed` |
| `CMD_ACK_TIMEOUT_MS` | `5000` | batas tunggu ACK |
| `DEVICE_OFFLINE_AFTER_MS` | `15000` | tanpa pesan selama ini → offline |
| `CORS_ORIGIN` | `http://localhost:3000` | origin frontend, dipisah koma |
| `SIM_MQTT_USERNAME` / `SIM_MQTT_PASSWORD` | `esp-kolam01` / … | dipakai simulator |

## Mengetes manual

Login dan ambil token:

```bash
TOKEN=$(curl -s -X POST localhost:4000/api/auth/login -H 'content-type: application/json' \
  -d '{"username":"admin","password":"admin123"}' | jq -r .data.token)

curl -s localhost:4000/api/devices/01/latest -H "authorization: Bearer $TOKEN" | jq
curl -N  localhost:4000/api/devices/01/stream -H "authorization: Bearer $TOKEN"     # SSE

# perintah: mode manual lalu nyalakan heater
curl -s -X POST localhost:4000/api/devices/01/commands -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"type":"set_mode","data":{"mode":"manual"}}'
curl -s -X POST localhost:4000/api/devices/01/commands -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"type":"override","data":{"aktuator":"heater","value":1}}'
curl -s localhost:4000/api/devices/01/commands -H "authorization: Bearer $TOKEN" | jq '.data[] | {type,status,latencyMs,msg}'
```

### Dengan mosquitto_pub / mosquitto_sub (atau MQTTX)

Tanpa simulator, kirim data seolah-olah dari ESP:

```bash
mosquitto_pub -h localhost -u esp-kolam01 -P '<pass>' -t kolam/01/sensor \
  -m "{\"seq\":1,\"ts\":$(date +%s%3N),\"ph\":7.4,\"suhu\":28.1,\"do\":5.6}"

mosquitto_pub -h localhost -u esp-kolam01 -P '<pass>' -t kolam/01/status -r -q 1 \
  -m "{\"online\":true,\"ts\":$(date +%s%3N),\"fw\":\"1.0.0\"}"

# lihat perintah dari server, lalu balas ack dengan id yang sama
mosquitto_sub -h localhost -u esp-kolam01 -P '<pass>' -t kolam/01/cmd -q 1 -v
mosquitto_pub -h localhost -u esp-kolam01 -P '<pass>' -t kolam/01/ack -q 1 \
  -m "{\"id\":\"<id-dari-cmd>\",\"ok\":true,\"msg\":\"\",\"ts\":$(date +%s%3N)}"

# payload rusak → tercatat sebagai invalid_payload, server tidak crash
mosquitto_pub -h localhost -u esp-kolam01 -P '<pass>' -t kolam/01/sensor -m 'bukan json'
```

Di MQTTX: buat koneksi ke `localhost:1883` dengan user di atas, subscribe `kolam/#`, lalu publish JSON yang sama.

### Skenario pengujian TA

- **Uji komunikasi MQTT**: `pnpm sim --loss 0.02`, lalu `POST /api/devices/01/tests/mqtt/start` `{"location":"..."}`,
  tunggu beberapa menit, `POST .../tests/mqtt/stop` → `lost`/`successRate` ≈ 2%.
- **Uji respon**: `POST /api/devices/01/tests/response/start` `{"param":"suhu","metode":"fuzzy-pid","sp":28,"band":0.02}`,
  jalankan `pnpm sim --disturb suhu:-3`, tunggu sampai stabil, lalu `POST .../tests/response/stop`.
  Grafik: `GET .../tests/response/<id>/series`.
- **Offline**: matikan simulator (Ctrl+C) → ≤ 15 detik device `offline`, tercatat di `GET /api/activity`.

## Deploy ke VPS (pm2)

```bash
git clone <repo> kolam && cd kolam
cp .env.example .env && nano .env      # NODE_ENV tidak perlu, sudah di ecosystem
pnpm install --frozen-lockfile
pnpm db:deploy                          # jalankan migrasi (tanpa membuat migrasi baru)
pnpm db:seed
pm2 start ecosystem.config.cjs
pm2 save && pm2 startup                 # jalan otomatis setelah reboot
pm2 logs kolam-server
```

Update: `git pull && pnpm install && pnpm db:deploy && pm2 restart kolam-server`.

Jika dipasang di belakang nginx, matikan buffering untuk SSE (server sudah mengirim `X-Accel-Buffering: no`)
dan pakai HTTPS agar cookie `secure` bekerja (`NODE_ENV=production`).

### Mosquitto

Contoh akun dan ACL (sesuai [kontrak](docs/MQTT_CONTRACT.md#akun-broker-acl-yang-disarankan)):

```bash
sudo mosquitto_passwd -c /etc/mosquitto/passwd server
sudo mosquitto_passwd    /etc/mosquitto/passwd esp-kolam01
```

`/etc/mosquitto/conf.d/kolam.conf`:
```
listener 1883
allow_anonymous false
password_file /etc/mosquitto/passwd
acl_file /etc/mosquitto/acl
persistence true
```

`/etc/mosquitto/acl`:
```
user server
topic read kolam/+/sensor
topic read kolam/+/aktuator
topic read kolam/+/kontrol
topic read kolam/+/status
topic read kolam/+/ack
topic write kolam/+/cmd

user esp-kolam01
topic write kolam/01/sensor
topic write kolam/01/aktuator
topic write kolam/01/kontrol
topic readwrite kolam/01/status
topic write kolam/01/ack
topic read kolam/01/cmd
```

Setelah Mosquitto jalan, `pnpm broker` tidak perlu lagi; isi `MQTT_USERNAME`/`MQTT_PASSWORD` di `.env`.

### Pindah ke MySQL

1. Di `packages/db/prisma/schema.prisma` ganti `provider = "sqlite"` → `"mysql"`.
2. `.env`: `DATABASE_URL=mysql://user:pass@localhost:3306/kolam_nila`
3. Hapus folder `packages/db/prisma/migrations` (SQL-nya khusus SQLite), lalu `pnpm db:migrate --name init` dan `pnpm db:seed`.

Kode server tidak perlu diubah (tidak ada SQL mentah selain `SELECT 1` di health check).
