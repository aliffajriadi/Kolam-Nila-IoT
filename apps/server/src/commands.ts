import { randomUUID } from 'node:crypto';
import { prisma } from '@kolam/db';
import { topic, type AckPayload, type CommandBody } from '@kolam/shared';
import { env } from './env.ts';
import { HttpError } from './errors.ts';
import { log } from './log.ts';
import { getMqtt } from './mqtt.ts';
import { emit, logActivity } from './state.ts';

const timers = new Map<string, NodeJS.Timeout>();

export async function sendCommand(deviceId: string, body: CommandBody, user: string) {
  const client = getMqtt();
  if (!client) throw new HttpError(503, 'MQTT_UNAVAILABLE', 'MQTT client belum berjalan');
  const id = randomUUID();
  const now = Date.now();
  const cmd = await prisma.command.create({
    data: { id, deviceId, type: body.type, data: body.data, status: 'pending', createdBy: user, createdAt: new Date(now) },
  });
  // QoS 1: bila broker sedang terputus, mqtt.js mengantrekan pesan; timeout tetap berlaku.
  client.publish(topic(deviceId, 'cmd'), JSON.stringify({ id, ts: now, type: body.type, data: body.data }), { qos: 1 });
  timers.set(id, setTimeout(() => markTimeout(id, deviceId), env.CMD_ACK_TIMEOUT_MS));
  await logActivity('user', 'command', `${body.type} ${JSON.stringify(body.data)}`, { actor: user, deviceId });
  return cmd;
}

async function markTimeout(id: string, deviceId: string) {
  timers.delete(id);
  const r = await prisma.command.updateMany({ where: { id, status: 'pending' }, data: { status: 'timeout' } });
  if (!r.count) return;
  const cmd = await prisma.command.findUnique({ where: { id } });
  emit(deviceId, 'ack', cmd);
  await logActivity('system', 'command_timeout', `${cmd?.type} tidak dibalas dalam ${env.CMD_ACK_TIMEOUT_MS} ms`, { deviceId });
}

export async function handleAck(deviceId: string, ack: AckPayload, receivedAt: number) {
  const cmd = await prisma.command.findUnique({ where: { id: ack.id } });
  if (!cmd || cmd.deviceId !== deviceId) {
    log.warn({ deviceId, id: ack.id }, 'ack untuk perintah yang tidak dikenal');
    return null;
  }
  const status = ack.ok ? 'ok' : 'rejected';
  const data = { status, msg: ack.msg || null, ackAt: new Date(receivedAt), latencyMs: receivedAt - cmd.createdAt.getTime() };
  const r = await prisma.command.updateMany({ where: { id: cmd.id, status: 'pending' }, data });
  if (!r.count) {
    log.warn({ id: cmd.id, status: cmd.status }, 'ack datang setelah perintah selesai/timeout, diabaikan');
    return null;
  }
  clearTimeout(timers.get(cmd.id));
  timers.delete(cmd.id);

  if (ack.ok && (cmd.type === 'set_setpoint' || cmd.type === 'set_gain')) {
    const { param, ...values } = cmd.data as { param: string; sp?: number; kp?: number; ki?: number; kd?: number };
    await prisma.controlSetting.upsert({
      where: { deviceId_param: { deviceId, param } },
      update: values,
      create: { deviceId, param, ...values },
    });
  }
  if (!ack.ok) await logActivity('device', 'command_rejected', `${cmd.type} ditolak: ${ack.msg}`, { deviceId });
  return { ...cmd, ...data };
}
