import { prisma, type Prisma } from '@kolam/db';
import {
  ACTUATORS,
  INBOUND_SCHEMAS,
  PARAMS,
  parseTopic,
  SERVER_SUBSCRIPTIONS,
  type AckPayload,
  type AktuatorPayload,
  type KontrolPayload,
  type SensorPayload,
  type StatusPayload,
} from '@kolam/shared';
import mqtt, { type MqttClient } from 'mqtt';
import { handleAck } from './commands.ts';
import { env } from './env.ts';
import { log } from './log.ts';
import { devices, emit, logActivity, paramStatus, type DeviceState } from './state.ts';
import { onSensorForTest } from './testing.ts';

let client: MqttClient | null = null;
export const getMqtt = () => client;

export interface MqttConfig {
  url: string;
  username?: string;
  password?: string;
  clientId: string;
  espHost?: string; // alamat broker yang dipakai ESP32 (hanya untuk dokumentasi di panel)
}
let config: MqttConfig;
export const getMqttConfig = () => config;

/** Konfigurasi dari .env, ditimpa nilai yang disimpan dari web panel (tabel AppSetting key "mqtt"). */
export async function loadMqttConfig() {
  const row = await prisma.appSetting.findUnique({ where: { key: 'mqtt' } });
  config = {
    url: env.MQTT_URL,
    username: env.MQTT_USERNAME || undefined,
    password: env.MQTT_PASSWORD || undefined,
    clientId: env.MQTT_CLIENT_ID,
    ...(row ? (JSON.parse(row.value) as Partial<MqttConfig>) : {}),
  };
}

export function startMqtt() {
  connect();
  setInterval(checkOffline, 1000).unref();
  setInterval(flush, 2000).unref();
}

function connect() {
  const c = mqtt.connect(config.url, {
    clientId: config.clientId,
    username: config.username || undefined,
    password: config.password || undefined,
    clean: false,
    reconnectPeriod: 2000,
    connectTimeout: 10_000, // broker remote bisa lambat membalas CONNACK
  });
  client = c;
  let wasConnected = false;
  c.on('connect', () => {
    wasConnected = true;
    log.info({ url: config.url }, 'MQTT terhubung');
    logActivity('broker', 'mqtt_connected', `Server terhubung ke ${config.url}`);
    c.subscribe(SERVER_SUBSCRIPTIONS, { qos: 1 }, (err) => {
      if (err) log.error({ err }, 'MQTT subscribe gagal');
    });
  });
  c.on('close', () => {
    if (!wasConnected) return; // jangan spam log saat broker memang belum ada
    wasConnected = false;
    log.warn('MQTT terputus');
    logActivity('broker', 'mqtt_disconnected', 'Koneksi server ke broker terputus');
  });
  c.on('error', (err) => log.error({ err: err.message }, 'MQTT error'));
  c.on('message', (t, payload) => {
    handleMessage(t, payload, Date.now()).catch((err) => log.error({ err, topic: t }, 'gagal memproses pesan'));
  });
  return c;
}

/** Simpan konfigurasi baru, putus koneksi lama, sambung ulang, tunggu hasilnya maks. 15 detik. */
export async function applyMqttConfig(next: MqttConfig) {
  await prisma.appSetting.upsert({
    where: { key: 'mqtt' },
    update: { value: JSON.stringify(next) },
    create: { key: 'mqtt', value: JSON.stringify(next) },
  });
  config = next;
  client?.end(true);
  const c = connect();
  return new Promise<{ connected: boolean; error: string | null }>((resolve) => {
    const done = (r: { connected: boolean; error: string | null }) => {
      clearTimeout(timer);
      c.off('connect', onConnect);
      c.off('error', onError);
      resolve(r);
    };
    let lastError: string | null = null;
    const onConnect = () => done({ connected: true, error: null });
    // Error jaringan (mis. connack timeout) dibiarkan: mqtt.js mencoba lagi tiap 2 detik.
    // Ditolak broker (user/password/ACL salah) langsung dilaporkan karena mencoba lagi percuma.
    const onError = (err: Error) => {
      lastError = err.message;
      if (/authori|password|identifier/i.test(err.message)) done({ connected: false, error: err.message });
    };
    const timer = setTimeout(() => done({ connected: c.connected, error: c.connected ? null : (lastError ?? 'Tidak ada respon dari broker (timeout)') }), 15_000);
    c.on('connect', onConnect);
    c.on('error', onError);
  });
}

// ---------- Batch insert ----------
const sensorBuf: Prisma.SensorReadingCreateManyInput[] = [];
const controlBuf: Prisma.ControlReadingCreateManyInput[] = [];
const BATCH_MAX = 200;
const BUF_CAP = 20_000; // batas agar memori tidak meledak bila DB mati lama
let flushing: Promise<void> | null = null;

export function flush(): Promise<void> {
  flushing ??= (async () => {
    const s = sensorBuf.splice(0);
    const c = controlBuf.splice(0);
    try {
      if (s.length) await prisma.sensorReading.createMany({ data: s });
    } catch (err) {
      log.error({ err, rows: s.length }, 'flush sensor gagal, dicoba lagi');
      sensorBuf.unshift(...s.slice(-BUF_CAP));
    }
    try {
      if (c.length) await prisma.controlReading.createMany({ data: c });
    } catch (err) {
      log.error({ err, rows: c.length }, 'flush kontrol gagal, dicoba lagi');
      controlBuf.unshift(...c.slice(-BUF_CAP));
    }
  })().finally(() => (flushing = null));
  return flushing;
}

const maybeFlush = () => sensorBuf.length + controlBuf.length >= BATCH_MAX && flush();

// ---------- Online / offline ----------
async function setOnline(deviceId: string, dev: DeviceState, online: boolean, reason: string, status?: StatusPayload) {
  const changed = dev.online !== online;
  dev.online = online;
  // Setiap pesan status disimpan; transisi lain (timeout / data masuk lagi) juga dicatat.
  if (status || changed) {
    const s = status?.online ? status : undefined;
    await prisma.deviceStatusLog
      .create({ data: { deviceId, online, fw: s?.fw, ip: s?.ip, rssi: s?.rssi, uptimeS: s?.uptime_s, heap: s?.heap } })
      .catch((err) => log.error({ err }, 'gagal simpan device_status_log'));
  }
  if (!changed) return;
  log.info({ deviceId, online, reason }, 'status device berubah');
  emit(deviceId, 'status', { ...dev.status, online, lastSeenAt: dev.lastSeenAt });
  await logActivity('device', online ? 'device_online' : 'device_offline', `Device ${deviceId} ${online ? 'online' : 'offline'} (${reason})`, { deviceId });
}

function checkOffline() {
  const now = Date.now();
  for (const [id, dev] of devices) {
    if (dev.online && dev.lastSeenAt && now - dev.lastSeenAt > env.DEVICE_OFFLINE_AFTER_MS) {
      setOnline(id, dev, false, `tidak ada pesan ${env.DEVICE_OFFLINE_AFTER_MS / 1000} detik`);
    }
  }
}

// ---------- Handler pesan ----------
export async function handleMessage(topicStr: string, payload: Buffer, receivedAt: number) {
  const t = parseTopic(topicStr);
  if (!t || t.kind === 'cmd') return;
  const dev = devices.get(t.deviceId);
  if (!dev) {
    log.warn({ topic: topicStr }, 'device tidak terdaftar di DEVICE_IDS, diabaikan');
    return;
  }

  let json: unknown;
  try {
    json = JSON.parse(payload.toString());
  } catch {
    return invalid(t.deviceId, topicStr, 'bukan JSON', payload);
  }
  const parsed = INBOUND_SCHEMAS[t.kind].safeParse(json);
  if (!parsed.success) {
    const why = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    return invalid(t.deviceId, topicStr, why, payload);
  }

  // Retained LWT {online:false} bukan tanda device hidup
  const isOfflineStatus = t.kind === 'status' && !(parsed.data as StatusPayload).online;
  if (!isOfflineStatus) {
    dev.lastSeenAt = receivedAt;
    if (t.kind !== 'status' && dev.online !== true) await setOnline(t.deviceId, dev, true, `menerima ${t.kind}`);
  }

  switch (t.kind) {
    case 'sensor':
      return onSensor(t.deviceId, dev, parsed.data as SensorPayload, receivedAt);
    case 'aktuator':
      return onAktuator(t.deviceId, dev, parsed.data as AktuatorPayload, receivedAt);
    case 'kontrol':
      return onKontrol(t.deviceId, dev, parsed.data as KontrolPayload, receivedAt);
    case 'status': {
      const s = parsed.data as StatusPayload;
      dev.status = { ...s, receivedAt };
      emit(t.deviceId, 'status', { ...s, lastSeenAt: dev.lastSeenAt });
      return setOnline(t.deviceId, dev, s.online, s.online ? 'pesan status' : 'Last Will / status offline', s);
    }
    case 'ack': {
      const updated = await handleAck(t.deviceId, parsed.data as AckPayload, receivedAt);
      emit(t.deviceId, 'ack', updated ?? parsed.data);
      return;
    }
  }
}

function invalid(deviceId: string, topicStr: string, why: string, payload: Buffer) {
  log.warn({ topic: topicStr, why }, 'payload invalid');
  const sample = payload.toString().slice(0, 200);
  return logActivity('system', 'invalid_payload', `${topicStr}: ${why} — ${sample}`, { deviceId });
}

const LEVEL_HOLD = 3;

const LABEL: Record<string, string> = {
  ph: 'pH',
  suhu: 'Suhu',
  do: 'DO',
  aerator: 'Aerator',
  heater: 'Heater',
  pompa_buang: 'Pompa buang',
  pompa_isi: 'Pompa isi',
};

async function onSensor(deviceId: string, dev: DeviceState, d: SensorPayload, receivedAt: number) {
  const delayMs = receivedAt - d.ts; // boleh negatif kecil (beda jam ESP vs server)
  dev.sensor = { ...d, receivedAt };
  sensorBuf.push({ deviceId, seq: d.seq, ts: new Date(d.ts), receivedAt: new Date(receivedAt), delayMs, ph: d.ph, suhu: d.suhu, do: d.do });
  maybeFlush();
  onSensorForTest(deviceId, d.seq, delayMs);

  // Kejadian: hanya saat level berubah (aman/waspada/bahaya/error) dan bertahan LEVEL_HOLD pembacaan
  // berturut-turut, supaya nilai yang naik-turun tepat di batas tidak membanjiri log.
  const levels = paramStatus(d);
  for (const p of PARAMS) {
    const prev = dev.levels[p];
    const now = levels[p];
    const cand = dev.levelCandidate[p];
    dev.levelCandidate[p] = now === prev ? undefined : { level: now, count: cand?.level === now ? cand.count + 1 : 1 };
    if (now === prev || dev.levelCandidate[p]!.count < LEVEL_HOLD) continue;
    dev.levels[p] = now;
    dev.levelCandidate[p] = undefined;
    if (prev === undefined && now === 'aman') continue;
    const detail = now === null ? `${LABEL[p]}: sensor error` : `${LABEL[p]} ${d[p]} → ${now}${prev ? ` (sebelumnya ${prev})` : ''}`;
    await logActivity('device', now === null ? 'sensor_error' : `param_${now}`, detail, { deviceId });
  }
  emit(deviceId, 'sensor', { ...d, receivedAt, delayMs, paramStatus: levels });
}

async function onAktuator(deviceId: string, dev: DeviceState, d: AktuatorPayload, receivedAt: number) {
  const prev = dev.aktuator;
  dev.aktuator = { ...d, receivedAt };
  prisma.actuatorReading
    .create({
      data: { deviceId, seq: d.seq, ts: new Date(d.ts), receivedAt: new Date(receivedAt), aerator: d.aerator, heater: d.heater, pompaBuang: d.pompa_buang, pompaIsi: d.pompa_isi },
    })
    .catch((err) => log.error({ err }, 'gagal simpan aktuator'));
  if (prev) {
    for (const a of ACTUATORS) {
      const on = d[a] > 0;
      if (on === prev[a] > 0) continue;
      const extra = a === 'aerator' && on ? ` (${d[a]}%)` : '';
      await logActivity('device', on ? 'aktuator_on' : 'aktuator_off', `${LABEL[a]} ${on ? 'nyala' : 'mati'}${extra}`, { deviceId });
    }
  }
  emit(deviceId, 'aktuator', dev.aktuator);
}

async function onKontrol(deviceId: string, dev: DeviceState, d: KontrolPayload, receivedAt: number) {
  const prev = dev.kontrol;
  dev.kontrol = { ...d, receivedAt };
  const base = { deviceId, seq: d.seq, ts: new Date(d.ts), receivedAt: new Date(receivedAt), mode: d.mode, metode: d.metode };
  for (const l of d.loops) controlBuf.push({ ...base, ...l });
  maybeFlush();
  if (prev && prev.mode !== d.mode) await logActivity('device', 'mode_changed', `Mode ${prev.mode} → ${d.mode}`, { deviceId });
  if (prev && prev.metode !== d.metode) await logActivity('device', 'metode_changed', `Metode ${prev.metode} → ${d.metode}`, { deviceId });
  emit(deviceId, 'kontrol', dev.kontrol);
}
