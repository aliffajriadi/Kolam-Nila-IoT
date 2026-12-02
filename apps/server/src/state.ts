import { EventEmitter } from 'node:events';
import { prisma } from '@kolam/db';
import {
  classify,
  PARAMS,
  type AktuatorPayload,
  type KontrolPayload,
  type Param,
  type ParamLevel,
  type SensorPayload,
  type StatusPayload,
  type ThresholdValues,
} from '@kolam/shared';
import { env } from './env.ts';
import { log } from './log.ts';

type Received<T> = T & { receivedAt: number };

export interface DeviceState {
  sensor?: Received<SensorPayload>;
  aktuator?: Received<AktuatorPayload>;
  kontrol?: Received<KontrolPayload>;
  status?: Received<StatusPayload>;
  online: boolean | null; // null = belum diketahui sejak server start
  lastSeenAt: number | null;
  levels: Partial<Record<Param, ParamLevel | null>>; // level terakhir yang sudah dicatat
  levelCandidate: Partial<Record<Param, { level: ParamLevel | null; count: number }>>;
}

/** State terakhir tiap device di memori, untuk endpoint "latest" tanpa query DB. */
export const devices = new Map<string, DeviceState>(
  env.DEVICE_IDS.map((id) => [id, { online: null, lastSeenAt: null, levels: {}, levelCandidate: {} }]),
);

export const thresholds = new Map<string, ThresholdValues>();

export async function loadThresholds() {
  for (const t of await prisma.threshold.findMany()) thresholds.set(t.param, t);
}

export function paramStatus(sensor: SensorPayload | undefined) {
  return Object.fromEntries(
    PARAMS.map((p) => {
      const t = thresholds.get(p);
      return [p, t ? classify(sensor?.[p], t) : null];
    }),
  ) as Record<Param, ParamLevel | null>;
}

/** Bus internal → SSE. event: sensor | aktuator | kontrol | status | ack | event */
export const bus = new EventEmitter().setMaxListeners(0);
export const emit = (deviceId: string, event: string, data: unknown) => bus.emit('msg', { deviceId, event, data });

export async function logActivity(
  source: 'user' | 'device' | 'broker' | 'system',
  event: string,
  detail: string,
  opts: { actor?: string; deviceId?: string } = {},
) {
  try {
    const row = await prisma.activityLog.create({ data: { source, event, detail, ...opts } });
    if (opts.deviceId) emit(opts.deviceId, 'event', row);
  } catch (err) {
    log.error({ err, event }, 'gagal menyimpan activity_log');
  }
}
