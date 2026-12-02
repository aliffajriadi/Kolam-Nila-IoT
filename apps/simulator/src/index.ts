// Simulator ESP32: meniru firmware kolam (sensor, Fuzzy-PID sederhana, aktuator, cmd/ack).
// Pakai: pnpm sim -- --device 01 --loss 0.02 --disturb suhu:-3
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  CmdPayload,
  PARAMS,
  QOS,
  topic,
  type Actuator,
  type Metode,
  type Mode,
  type Param,
  type TopicKind,
} from '@kolam/shared';
import mqtt from 'mqtt';

try {
  process.loadEnvFile(path.resolve(import.meta.dirname, '../../../.env'));
} catch {}

const { values: args } = parseArgs({
  options: {
    device: { type: 'string', default: '01' },
    loss: { type: 'string', default: '0' },
    disturb: { type: 'string' }, // contoh suhu:-3 → setelah 10 detik suhu turun 3 °C
  },
});
const deviceId = args.device;
const loss = Number(args.loss);
if (!(loss >= 0 && loss < 1)) throw new Error('--loss harus 0 ≤ x < 1');

// ---------- Model kolam ----------
const pond = { ph: 7.3, suhu: 27.2, do: 4.6 };
const AMBIENT = 27; // suhu udara: air cenderung ke sini
const FRESH_PH = 7.6; // pH air isi ulang
let heatStore = 0; // inersia heater → menghasilkan overshoot yang realistis

let mode: Mode = 'auto';
let metode: Metode = 'fuzzy-pid';
const sp: Record<Param, number> = { ph: 7.5, suhu: 28, do: 5 };
const gain0: Record<Param, { kp: number; ki: number; kd: number }> = {
  ph: { kp: 2, ki: 0.05, kd: 0.5 },
  suhu: { kp: 40, ki: 0.4, kd: 10 },
  do: { kp: 30, ki: 1, kd: 5 },
};
const ERR_SCALE: Record<Param, number> = { ph: 0.5, suhu: 2, do: 1.5 };
const pid: Record<Param, { i: number; prevE: number }> = { ph: { i: 0, prevE: 0 }, suhu: { i: 0, prevE: 0 }, do: { i: 0, prevE: 0 } };

const act: Record<Actuator, number> = { aerator: 0, heater: 0, pompa_buang: 0, pompa_isi: 0 };
const manual: Record<Actuator, number> = { aerator: 0, heater: 0, pompa_buang: 0, pompa_isi: 0 };
const testUntil: Partial<Record<Actuator, number>> = {};

const noise = (a: number) => (Math.random() - 0.5) * 2 * a;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

function controlStep(dt: number) {
  const loops = PARAMS.map((p) => {
    const pv = pond[p];
    const e = sp[p] - pv;
    const de = (e - pid[p].prevE) / dt;
    pid[p].prevE = e;
    let { kp, ki, kd } = gain0[p];
    if (metode === 'fuzzy-pid') {
      // "Fuzzy" sederhana: error besar → Kp naik, Ki turun; error kecil → sebaliknya
      const big = Math.min(1, Math.abs(e) / ERR_SCALE[p]);
      kp *= 1 + 0.6 * big;
      ki *= 1 - 0.5 * big;
      kd *= 1 + 0.3 * big;
    }
    pid[p].i = clamp(pid[p].i + e * dt, -100 / Math.max(ki, 1e-6), 100 / Math.max(ki, 1e-6));
    // pH: pompa bekerja dua arah (ganti air), jadi pakai |u|
    const raw = kp * e + ki * pid[p].i + kd * de;
    const u = mode === 'auto' ? clamp(p === 'ph' ? Math.abs(raw) : raw, 0, 100) : 0;
    return { param: p, sp: sp[p], pv: round(pv), e: round(e, 3), de: round(de, 3), kp: round(kp), ki: round(ki, 3), kd: round(kd), u: round(u, 1) };
  });

  const u = Object.fromEntries(loops.map((l) => [l.param, l.u])) as Record<Param, number>;
  if (mode === 'auto') {
    act.aerator = Math.round(u.do);
    act.heater = u.suhu > 50 ? 1 : 0;
    const exchange = Math.abs(sp.ph - pond.ph) > 0.2 && u.ph > 20 ? 1 : 0;
    act.pompa_buang = exchange;
    act.pompa_isi = exchange;
  } else Object.assign(act, manual);
  for (const [a, until] of Object.entries(testUntil) as [Actuator, number][]) {
    if (Date.now() < until) act[a] = a === 'aerator' ? 100 : 1;
    else delete testUntil[a];
  }
  return loops;
}

function physicsStep(dt: number) {
  heatStore += ((act.heater ? 1 : 0) - heatStore) * 0.15 * dt;
  pond.suhu += (heatStore * 0.08 - (pond.suhu - AMBIENT) * 0.004) * dt + noise(0.02);
  pond.do += ((act.aerator / 100) * 0.12 * (9 - pond.do) - 0.025 - (pond.suhu - 27) * 0.003) * dt + noise(0.03);
  if (act.pompa_isi) pond.ph += (FRESH_PH - pond.ph) * 0.05 * dt;
  pond.ph += -0.0008 * dt + noise(0.01); // pH turun pelan (CO2 dari ikan)
  pond.do = clamp(pond.do, 0, 14);
}

// ---------- MQTT ----------
const client = mqtt.connect(process.env.MQTT_URL ?? 'mqtt://localhost:1883', {
  clientId: `esp32-kolam${deviceId}`,
  username: process.env.SIM_MQTT_USERNAME || undefined,
  password: process.env.SIM_MQTT_PASSWORD || undefined,
  reconnectPeriod: 2000,
  will: { topic: topic(deviceId, 'status'), payload: Buffer.from(JSON.stringify({ online: false })), qos: 1, retain: true },
});

const seq: Partial<Record<TopicKind, number>> = {};
let dropped = 0;
let sentCount = 0;
function publish(kind: 'sensor' | 'aktuator' | 'kontrol', body: object) {
  const s = (seq[kind] = (seq[kind] ?? -1) + 1);
  sentCount++;
  if (Math.random() < loss) return void dropped++; // simulasi paket hilang (seq tetap naik)
  client.publish(topic(deviceId, kind), JSON.stringify({ seq: s, ts: Date.now(), ...body }), { qos: QOS[kind] });
}

const bootAt = Date.now();
function publishStatus() {
  const status = { online: true, ts: Date.now(), fw: '1.0.0-sim', ip: '127.0.0.1', rssi: -55 + Math.round(noise(5)), uptime_s: Math.round((Date.now() - bootAt) / 1000), heap: 180000 + Math.round(noise(2000)) };
  client.publish(topic(deviceId, 'status'), JSON.stringify(status), { qos: 1, retain: true });
}

client.on('connect', () => {
  console.log(`[sim ${deviceId}] terhubung, loss=${loss}`);
  client.subscribe(topic(deviceId, 'cmd'), { qos: 1 });
  publishStatus();
});
client.on('error', (err) => console.error(`[sim] MQTT error: ${err.message}`));

client.on('message', (_t, payload) => {
  let ok = true;
  let msg = '';
  let id = '';
  try {
    const raw = JSON.parse(payload.toString());
    id = String(raw?.id ?? '');
    const cmd = CmdPayload.parse(raw);
    switch (cmd.type) {
      case 'set_mode':
        mode = cmd.data.mode;
        if (mode === 'manual') Object.assign(manual, act); // mulai dari kondisi sekarang
        break;
      case 'set_metode':
        metode = cmd.data.metode;
        break;
      case 'set_setpoint':
        sp[cmd.data.param] = cmd.data.sp;
        break;
      case 'set_gain':
        gain0[cmd.data.param] = { kp: cmd.data.kp, ki: cmd.data.ki, kd: cmd.data.kd };
        break;
      case 'override':
        if (mode !== 'manual') [ok, msg] = [false, 'override hanya diterima saat mode manual'];
        else manual[cmd.data.aktuator] = cmd.data.value;
        break;
      case 'test_aktuator':
        testUntil[cmd.data.aktuator] = Date.now() + cmd.data.duration_s * 1000;
        break;
      case 'reboot':
        setTimeout(() => {
          for (const k of Object.keys(seq)) delete seq[k as TopicKind];
          console.log(`[sim ${deviceId}] reboot (seq direset)`);
          publishStatus();
        }, 500);
        break;
    }
    console.log(`[sim ${deviceId}] cmd ${cmd.type} ${JSON.stringify(cmd.data)} → ${ok ? 'ok' : 'ditolak'}`);
  } catch (err) {
    [ok, msg] = [false, `perintah tidak valid: ${(err as Error).message.slice(0, 120)}`];
  }
  if (!id) return;
  setTimeout(
    () => client.publish(topic(deviceId, 'ack'), JSON.stringify({ id, ok, msg, ts: Date.now() }), { qos: 1 }),
    100 + Math.random() * 200,
  );
});

// ---------- Jadwal publish ----------
let prevAct = '';
let tick = 0;
setInterval(() => {
  if (!client.connected) return;
  const loops = controlStep(2);
  physicsStep(2);
  publish('sensor', { ph: round(pond.ph), suhu: round(pond.suhu), do: round(pond.do) });
  publish('kontrol', { mode, metode, loops });
  const actJson = JSON.stringify(act);
  if (actJson !== prevAct || tick % 5 === 0) publish('aktuator', { ...act });
  prevAct = actJson;
  if (++tick % 15 === 0) publishStatus();
  if (tick % 30 === 0) console.log(`[sim ${deviceId}] ${JSON.stringify(pond, (_k, v) => (typeof v === 'number' ? round(v) : v))} drop ${dropped}/${sentCount}`);
}, 2000);

if (args.disturb) {
  const [p, delta] = args.disturb.split(':');
  if (!(PARAMS as readonly string[]).includes(p) || isNaN(Number(delta))) throw new Error('--disturb contoh: suhu:-3');
  setTimeout(() => {
    pond[p as Param] += Number(delta);
    console.log(`[sim ${deviceId}] gangguan: ${p} ${Number(delta) > 0 ? '+' : ''}${delta}`);
  }, 10_000);
}

process.once('SIGINT', () => {
  // Matikan tanpa disconnect bersih agar broker mengirim Last Will (meniru ESP mati listrik)
  client.stream.destroy();
  process.exit(0);
});
