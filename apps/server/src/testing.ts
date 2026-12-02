import { prisma } from '@kolam/db';
import type { Metode, Param } from '@kolam/shared';
import { sendCommand } from './commands.ts';
import { HttpError } from './errors.ts';
import { MqttStats, responseMetrics } from './metrics.ts';
import { flush } from './mqtt.ts';
import { devices, logActivity } from './state.ts';

// ---------- Uji komunikasi MQTT ----------
// shortcut: sesi aktif hanya di memori; bila server restart, sesi ditutup tanpa hasil (closeOrphanSessions).
const mqttSessions = new Map<string, { id: number; location: string; startedAt: Date; stats: MqttStats }>();

export function onSensorForTest(deviceId: string, seq: number, delayMs: number) {
  mqttSessions.get(deviceId)?.stats.add(seq, delayMs);
}

export async function closeOrphanSessions() {
  await prisma.mqttTestSession.updateMany({ where: { endedAt: null }, data: { endedAt: new Date() } });
}

export async function startMqttTest(deviceId: string, location: string, user: string) {
  if (mqttSessions.has(deviceId)) throw new HttpError(409, 'TEST_RUNNING', 'Sesi uji MQTT masih berjalan');
  const row = await prisma.mqttTestSession.create({ data: { deviceId, location } });
  mqttSessions.set(deviceId, { id: row.id, location, startedAt: row.startedAt, stats: new MqttStats() });
  await logActivity('user', 'mqtt_test_start', `Uji MQTT di "${location}"`, { actor: user, deviceId });
  return row;
}

export function currentMqttTest(deviceId: string) {
  const s = mqttSessions.get(deviceId);
  return s ? { id: s.id, deviceId, location: s.location, startedAt: s.startedAt, ...s.stats.summary() } : null;
}

export async function stopMqttTest(deviceId: string, user: string) {
  const s = mqttSessions.get(deviceId);
  if (!s) throw new HttpError(404, 'NO_TEST', 'Tidak ada sesi uji MQTT yang berjalan');
  mqttSessions.delete(deviceId);
  const sum = s.stats.summary();
  const row = await prisma.mqttTestSession.update({ where: { id: s.id }, data: { endedAt: new Date(), ...sum } });
  await logActivity('user', 'mqtt_test_stop', `Uji MQTT selesai: ${sum.received}/${sum.sent} paket, loss ${sum.lost}`, { actor: user, deviceId });
  return row;
}

// ---------- Uji respon kontrol ----------
// Status sesi disimpan di DB (status running), jadi tetap bisa dihentikan setelah server restart.

export async function startResponseTest(
  deviceId: string,
  body: { param: Param; metode: Metode; sp: number; band: number },
  user: string,
) {
  const running = await prisma.responseTest.findFirst({ where: { deviceId, status: 'running' } });
  if (running) throw new HttpError(409, 'TEST_RUNNING', `Uji respon #${running.id} masih berjalan`);
  const dev = devices.get(deviceId)!;
  const initialValue = dev.kontrol?.loops.find((l) => l.param === body.param)?.pv ?? dev.sensor?.[body.param] ?? null;
  const test = await prisma.responseTest.create({ data: { deviceId, ...body, initialValue, status: 'running' } });
  const commands = [
    await sendCommand(deviceId, { type: 'set_metode', data: { metode: body.metode } }, user),
    await sendCommand(deviceId, { type: 'set_setpoint', data: { param: body.param, sp: body.sp } }, user),
  ];
  return { test, commands };
}

async function seriesOf(t: { deviceId: string; param: string; startedAt: Date }, until: Date) {
  return prisma.controlReading.findMany({
    where: { deviceId: t.deviceId, param: t.param, ts: { gte: t.startedAt, lte: until } },
    orderBy: { ts: 'asc' },
    select: { ts: true, pv: true, sp: true, u: true },
  });
}

export async function stopResponseTest(deviceId: string, user: string) {
  const t = await prisma.responseTest.findFirst({ where: { deviceId, status: 'running' } });
  if (!t) throw new HttpError(404, 'NO_TEST', 'Tidak ada uji respon yang berjalan');
  await flush(); // pastikan data kontrol 2 detik terakhir sudah tersimpan
  const endedAt = new Date();
  const rows = await seriesOf(t, endedAt);
  const m = responseMetrics({
    samples: rows.filter((r) => r.pv !== null).map((r) => ({ t: r.ts.getTime(), pv: r.pv! })),
    sp: t.sp,
    band: t.band,
    initial: t.initialValue,
    startedAt: t.startedAt.getTime(),
    endedAt: endedAt.getTime(),
  });
  const row = await prisma.responseTest.update({ where: { id: t.id }, data: { endedAt, ...m } });
  await logActivity('user', 'response_test_stop', `Uji respon ${t.param} (${t.metode}): ${m.status}`, { actor: user, deviceId });
  return row;
}

export async function responseSeries(deviceId: string, testId: number) {
  const t = await prisma.responseTest.findFirst({ where: { id: testId, deviceId } });
  if (!t) throw new HttpError(404, 'NOT_FOUND', 'Uji respon tidak ditemukan');
  return { test: t, series: await seriesOf(t, t.endedAt ?? new Date()) };
}
