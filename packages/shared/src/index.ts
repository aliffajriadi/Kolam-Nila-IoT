import { z } from 'zod';

// ---------- Topic ----------
export const TOPIC_KINDS = ['sensor', 'aktuator', 'kontrol', 'status', 'cmd', 'ack'] as const;
export type TopicKind = (typeof TOPIC_KINDS)[number];

export const topic = (deviceId: string, kind: TopicKind) => `kolam/${deviceId}/${kind}`;

/** Topic yang di-subscribe server (semua device). */
export const SERVER_SUBSCRIPTIONS = (['sensor', 'aktuator', 'kontrol', 'status', 'ack'] as const).map(
  (k) => `kolam/+/${k}`,
);

/** `kolam/01/sensor` → { deviceId: '01', kind: 'sensor' } */
export function parseTopic(t: string): { deviceId: string; kind: TopicKind } | null {
  const m = /^kolam\/([^/]+)\/([^/]+)$/.exec(t);
  if (!m || !(TOPIC_KINDS as readonly string[]).includes(m[2])) return null;
  return { deviceId: m[1], kind: m[2] as TopicKind };
}

export const QOS: Record<TopicKind, 0 | 1> = { sensor: 0, aktuator: 0, kontrol: 0, status: 1, cmd: 1, ack: 1 };

// ---------- Enum ----------
export const PARAMS = ['ph', 'suhu', 'do'] as const;
export const ACTUATORS = ['aerator', 'heater', 'pompa_buang', 'pompa_isi'] as const;
export const MODES = ['auto', 'manual'] as const;
export const METODES = ['fuzzy-pid', 'pid'] as const;

export const Param = z.enum(PARAMS);
export const Actuator = z.enum(ACTUATORS);
export const Mode = z.enum(MODES);
export const Metode = z.enum(METODES);

const seq = z.number().int().nonnegative();
const ts = z.number().int().positive();
const onOff = z.union([z.literal(0), z.literal(1)]);

// ---------- Payload ESP → server ----------
export const SensorPayload = z.object({
  seq,
  ts,
  ph: z.number().nullable(),
  suhu: z.number().nullable(),
  do: z.number().nullable(),
});

export const AktuatorPayload = z.object({
  seq,
  ts,
  aerator: z.number().min(0).max(100),
  heater: onOff,
  pompa_buang: onOff,
  pompa_isi: onOff,
});

export const ControlLoop = z.object({
  param: Param,
  sp: z.number(),
  pv: z.number().nullable(),
  e: z.number(),
  de: z.number(),
  kp: z.number(),
  ki: z.number(),
  kd: z.number(),
  u: z.number().min(0).max(100),
});

export const KontrolPayload = z.object({
  seq,
  ts,
  mode: Mode,
  metode: Metode,
  loops: z.array(ControlLoop).min(1),
});

export const StatusPayload = z.union([
  z.object({
    online: z.literal(true),
    ts,
    fw: z.string().optional(),
    ip: z.string().optional(),
    rssi: z.number().int().optional(),
    uptime_s: z.number().int().nonnegative().optional(),
    heap: z.number().int().nonnegative().optional(),
  }),
  // Last Will: { online: false } (ts opsional)
  z.object({ online: z.literal(false), ts: ts.optional() }),
]);

export const AckPayload = z.object({
  id: z.string().min(1),
  ok: z.boolean(),
  msg: z.string().default(''),
  ts,
});

// ---------- Command server → ESP ----------
export const CommandBody = z.discriminatedUnion('type', [
  z.object({ type: z.literal('set_mode'), data: z.object({ mode: Mode }) }),
  z.object({ type: z.literal('set_metode'), data: z.object({ metode: Metode }) }),
  z.object({ type: z.literal('set_setpoint'), data: z.object({ param: Param, sp: z.number() }) }),
  z.object({
    type: z.literal('set_gain'),
    data: z.object({ param: Param, kp: z.number().min(0), ki: z.number().min(0), kd: z.number().min(0) }),
  }),
  z.object({
    type: z.literal('override'),
    data: z
      .object({ aktuator: Actuator, value: z.number() })
      .refine((d) => (d.aktuator === 'aerator' ? d.value >= 0 && d.value <= 100 : d.value === 0 || d.value === 1), {
        message: 'aerator 0–100, aktuator lain 0/1',
      }),
  }),
  z.object({
    type: z.literal('test_aktuator'),
    data: z.object({ aktuator: Actuator, duration_s: z.number().int().min(1).max(60) }),
  }),
  z.object({ type: z.literal('reboot'), data: z.object({}).strict().default({}) }),
]);

export const CmdPayload = z.intersection(z.object({ id: z.string().min(1), ts }), CommandBody);

export type SensorPayload = z.infer<typeof SensorPayload>;
export type AktuatorPayload = z.infer<typeof AktuatorPayload>;
export type KontrolPayload = z.infer<typeof KontrolPayload>;
export type ControlLoop = z.infer<typeof ControlLoop>;
export type StatusPayload = z.infer<typeof StatusPayload>;
export type AckPayload = z.infer<typeof AckPayload>;
export type CommandBody = z.infer<typeof CommandBody>;
export type CmdPayload = z.infer<typeof CmdPayload>;
export type Param = z.infer<typeof Param>;
export type Actuator = z.infer<typeof Actuator>;
export type Mode = z.infer<typeof Mode>;
export type Metode = z.infer<typeof Metode>;

/** Schema per topic masuk (dipakai server untuk validasi). */
export const INBOUND_SCHEMAS = {
  sensor: SensorPayload,
  aktuator: AktuatorPayload,
  kontrol: KontrolPayload,
  status: StatusPayload,
  ack: AckPayload,
} as const;

// ---------- Status parameter ----------
export type ParamLevel = 'aman' | 'waspada' | 'bahaya';
export interface ThresholdValues {
  safeMin: number;
  safeMax: number;
  warnMin: number;
  warnMax: number;
}

/** aman: di dalam [safeMin, safeMax]; waspada: di dalam [warnMin, warnMax]; bahaya: di luar. */
export function classify(value: number | null | undefined, t: ThresholdValues): ParamLevel | null {
  if (value == null) return null;
  if (value >= t.safeMin && value <= t.safeMax) return 'aman';
  if (value >= t.warnMin && value <= t.warnMax) return 'waspada';
  return 'bahaya';
}

export const DEFAULT_THRESHOLDS: Record<Param, ThresholdValues> = {
  ph: { safeMin: 7.0, safeMax: 8.0, warnMin: 6.5, warnMax: 8.5 },
  suhu: { safeMin: 25, safeMax: 30, warnMin: 23, warnMax: 32 },
  do: { safeMin: 5, safeMax: 8, warnMin: 3.5, warnMax: 9 },
};
