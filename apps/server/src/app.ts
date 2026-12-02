import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import { prisma } from '@kolam/db';
import { CommandBody, Metode, Param } from '@kolam/shared';
import bcrypt from 'bcryptjs';
import Fastify, { type FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import { sendCommand } from './commands.ts';
import { env } from './env.ts';
import { HttpError } from './errors.ts';
import { log } from './log.ts';
import { bucketAvg } from './metrics.ts';
import { applyMqttConfig, getMqtt, getMqttConfig } from './mqtt.ts';
import { bus, devices, loadThresholds, logActivity, paramStatus } from './state.ts';
import {
  currentMqttTest,
  responseSeries,
  startMqttTest,
  startResponseTest,
  stopMqttTest,
  stopResponseTest,
} from './testing.ts';

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { sub: string };
    user: { sub: string };
  }
}

const PUBLIC = new Set(['/api/health', '/api/auth/login', '/api/auth/logout']);
const PUBLIC_DIR = path.resolve(import.meta.dirname, '../public');
const INTERVAL_MS = { '1m': 60_000, '5m': 300_000, '1h': 3_600_000 } as const;

const DeviceParams = z.object({ id: z.string() });
const Range = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});
const Interval = z.enum(['raw', '1m', '5m', '1h']).default('raw');
const Limit = (def: number) => z.coerce.number().int().min(1).max(500).default(def);

function deviceId(req: FastifyRequest) {
  const { id } = DeviceParams.parse(req.params);
  if (!devices.has(id)) throw new HttpError(404, 'DEVICE_NOT_FOUND', `Device ${id} tidak terdaftar`);
  return id;
}

/** Default rentang: 30 menit terakhir. */
function range(q: unknown) {
  const r = Range.parse(q);
  const to = r.to ?? new Date();
  return { gte: r.from ?? new Date(to.getTime() - 30 * 60_000), lte: to };
}

export async function buildApp() {
  const app = Fastify({ loggerInstance: log });

  await app.register(cors, { origin: env.CORS_ORIGIN.split(',').map((s) => s.trim()), credentials: true });
  await app.register(cookie);
  await app.register(jwt, { secret: env.JWT_SECRET, cookie: { cookieName: 'token', signed: false } });

  app.addHook('onRequest', async (req) => {
    const url = req.routeOptions.url;
    if (url && url.startsWith('/api') && !PUBLIC.has(url)) await req.jwtVerify();
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: z.prettifyError(err) } });
    }
    const status: number = err.statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    const code = err instanceof HttpError ? err.code : status === 401 ? 'UNAUTHORIZED' : status >= 500 ? 'INTERNAL_ERROR' : (err.code ?? 'BAD_REQUEST');
    reply.status(status).send({ error: { code, message: status >= 500 ? 'Terjadi kesalahan di server' : err.message } });
  });
  app.setNotFoundHandler((req, reply) => {
    reply.status(404).send({ error: { code: 'NOT_FOUND', message: `${req.method} ${req.url} tidak ada` } });
  });

  // ---------- Auth ----------
  app.post('/api/auth/login', async (req, reply) => {
    const body = z.object({ username: z.string(), password: z.string() }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { username: body.username } });
    if (!user || !(await bcrypt.compare(body.password, user.passwordHash))) {
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Username atau password salah');
    }
    const token = app.jwt.sign({ sub: user.username }, { expiresIn: '7d' });
    reply.setCookie('token', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
      path: '/',
      maxAge: 7 * 24 * 3600,
    });
    await logActivity('user', 'login', `${user.username} login`, { actor: user.username });
    return { data: { token, username: user.username } };
  });

  app.post('/api/auth/logout', async (_req, reply) => {
    reply.clearCookie('token', { path: '/' });
    return { data: { ok: true } };
  });

  app.get('/api/auth/me', async (req) => ({ data: { username: req.user.sub } }));

  // ---------- Web panel (file statis, same origin supaya cookie login ikut terkirim) ----------
  app.get('/', async (_req, reply) => reply.type('text/html; charset=utf-8').send(await readFile(path.join(PUBLIC_DIR, 'index.html'))));
  app.get('/app.js', async (_req, reply) => reply.type('text/javascript; charset=utf-8').send(await readFile(path.join(PUBLIC_DIR, 'app.js'))));

  // ---------- Ringkasan & realtime ----------
  app.get('/api/devices/:id/latest', async (req) => {
    const id = deviceId(req);
    const d = devices.get(id)!;
    return {
      data: {
        deviceId: id,
        online: d.online ?? false,
        lastSeenAt: d.lastSeenAt ? new Date(d.lastSeenAt) : null,
        sensor: d.sensor ?? null,
        aktuator: d.aktuator ?? null,
        kontrol: d.kontrol ?? null,
        status: d.status ?? null,
        paramStatus: paramStatus(d.sensor),
      },
    };
  });

  app.get('/api/devices/:id/stream', (req, reply) => {
    const id = deviceId(req);
    reply.hijack();
    reply.raw.writeHead(200, {
      ...(reply.getHeaders() as Record<string, string>), // header CORS dari @fastify/cors
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no', // agar tidak di-buffer nginx
    });
    reply.raw.write(': connected\n\n');
    const onMsg = (m: { deviceId: string; event: string; data: unknown }) => {
      if (m.deviceId === id) reply.raw.write(`event: ${m.event}\ndata: ${JSON.stringify(m.data)}\n\n`);
    };
    bus.on('msg', onMsg);
    const hb = setInterval(() => reply.raw.write(': hb\n\n'), 15_000);
    req.raw.on('close', () => {
      bus.off('msg', onMsg);
      clearInterval(hb);
    });
  });

  app.get('/api/devices/:id/events', async (req) => {
    const id = deviceId(req);
    const { limit } = z.object({ limit: Limit(20) }).parse(req.query);
    return { data: await prisma.activityLog.findMany({ where: { deviceId: id }, orderBy: { id: 'desc' }, take: limit }) };
  });

  // ---------- Data historis ----------
  app.get('/api/devices/:id/sensor', async (req) => {
    const id = deviceId(req);
    const { interval } = z.object({ interval: Interval }).parse(req.query);
    const rows = await prisma.sensorReading.findMany({
      where: { deviceId: id, ts: range(req.query) },
      orderBy: { ts: 'asc' },
      select: { ts: true, seq: true, delayMs: true, ph: true, suhu: true, do: true },
    });
    return { data: interval === 'raw' ? rows : bucketAvg(rows, INTERVAL_MS[interval], ['ph', 'suhu', 'do']) };
  });

  app.get('/api/devices/:id/aktuator', async (req) => {
    const id = deviceId(req);
    return {
      data: await prisma.actuatorReading.findMany({
        where: { deviceId: id, ts: range(req.query) },
        orderBy: { ts: 'asc' },
        select: { ts: true, seq: true, aerator: true, heater: true, pompaBuang: true, pompaIsi: true },
      }),
    };
  });

  app.get('/api/devices/:id/kontrol', async (req) => {
    const id = deviceId(req);
    const q = z.object({ param: Param.optional(), interval: Interval }).parse(req.query);
    const rows = await prisma.controlReading.findMany({
      where: { deviceId: id, param: q.param, ts: range(req.query) },
      orderBy: { ts: 'asc' },
      select: { ts: true, mode: true, metode: true, param: true, sp: true, pv: true, e: true, de: true, kp: true, ki: true, kd: true, u: true },
    });
    if (q.interval === 'raw') return { data: rows };
    return { data: bucketAvg(rows, INTERVAL_MS[q.interval], ['sp', 'pv', 'e', 'de', 'kp', 'ki', 'kd', 'u'], 'param') };
  });

  const CSV = {
    sensor: ['ts', 'receivedAt', 'seq', 'delayMs', 'ph', 'suhu', 'do'],
    aktuator: ['ts', 'receivedAt', 'seq', 'aerator', 'heater', 'pompaBuang', 'pompaIsi'],
    kontrol: ['ts', 'receivedAt', 'seq', 'mode', 'metode', 'param', 'sp', 'pv', 'e', 'de', 'kp', 'ki', 'kd', 'u'],
  } as const;

  app.get('/api/devices/:id/export.csv', async (req, reply) => {
    const id = deviceId(req);
    const { type } = z.object({ type: z.enum(['sensor', 'aktuator', 'kontrol']) }).parse(req.query);
    const where = { deviceId: id, ts: range(req.query) };
    const cols = CSV[type];
    const page = (cursor: number) => {
      const args = { where: { ...where, id: { gt: cursor } }, orderBy: { id: 'asc' as const }, take: 1000 };
      if (type === 'sensor') return prisma.sensorReading.findMany(args);
      if (type === 'aktuator') return prisma.actuatorReading.findMany(args);
      return prisma.controlReading.findMany(args);
    };
    // Dibaca per 1000 baris supaya tidak memuat semua data ke memori
    async function* lines() {
      yield cols.join(',') + '\n';
      for (let cursor = 0; ; ) {
        const rows: Record<string, unknown>[] = await page(cursor);
        if (!rows.length) return;
        for (const r of rows) {
          yield cols.map((c) => (r[c] instanceof Date ? (r[c] as Date).toISOString() : (r[c] ?? ''))).join(',') + '\n';
        }
        cursor = rows.at(-1)!.id as number;
      }
    }
    reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${type}-${id}.csv"`);
    return reply.send(Readable.from(lines()));
  });

  // ---------- Kontrol ----------
  app.post('/api/devices/:id/commands', async (req, reply) => {
    const id = deviceId(req);
    const body = CommandBody.parse(req.body);
    reply.status(201);
    return { data: await sendCommand(id, body, req.user.sub) };
  });

  app.get('/api/devices/:id/commands', async (req) => {
    const id = deviceId(req);
    const { limit } = z.object({ limit: Limit(20) }).parse(req.query);
    return { data: await prisma.command.findMany({ where: { deviceId: id }, orderBy: { createdAt: 'desc' }, take: limit }) };
  });

  app.get('/api/devices/:id/settings', async (req) => {
    const id = deviceId(req);
    const kontrol = devices.get(id)!.kontrol;
    // Bila ESP belum kirim data kontrol sejak server start, pakai perintah terakhir yang sukses
    const lastOk = (type: string) =>
      prisma.command.findFirst({ where: { deviceId: id, type, status: 'ok' }, orderBy: { createdAt: 'desc' } });
    const mode = kontrol?.mode ?? ((await lastOk('set_mode'))?.data as { mode?: string } | null)?.mode ?? null;
    const metode = kontrol?.metode ?? ((await lastOk('set_metode'))?.data as { metode?: string } | null)?.metode ?? null;
    const settings = await prisma.controlSetting.findMany({ where: { deviceId: id } });
    return { data: { mode, metode, params: settings } };
  });

  app.get('/api/thresholds', async () => ({ data: await prisma.threshold.findMany() }));

  app.put('/api/thresholds/:param', async (req) => {
    const { param } = z.object({ param: Param }).parse(req.params);
    const body = z
      .object({ safeMin: z.number(), safeMax: z.number(), warnMin: z.number(), warnMax: z.number() })
      .refine((t) => t.warnMin <= t.safeMin && t.safeMin < t.safeMax && t.safeMax <= t.warnMax, {
        message: 'Harus warnMin ≤ safeMin < safeMax ≤ warnMax',
      })
      .parse(req.body);
    const row = await prisma.threshold.upsert({ where: { param }, update: body, create: { param, ...body } });
    await loadThresholds();
    await logActivity('user', 'threshold_updated', `${param}: aman ${body.safeMin}–${body.safeMax}, waspada ${body.warnMin}–${body.warnMax}`, { actor: req.user.sub });
    return { data: row };
  });

  // ---------- Pengujian ----------
  app.post('/api/devices/:id/tests/mqtt/start', async (req, reply) => {
    const id = deviceId(req);
    const { location } = z.object({ location: z.string().min(1).max(100) }).parse(req.body);
    reply.status(201);
    return { data: await startMqttTest(id, location, req.user.sub) };
  });
  app.post('/api/devices/:id/tests/mqtt/stop', async (req) => ({ data: await stopMqttTest(deviceId(req), req.user.sub) }));
  app.get('/api/devices/:id/tests/mqtt/current', async (req) => ({ data: currentMqttTest(deviceId(req)) }));
  app.get('/api/devices/:id/tests/mqtt', async (req) => {
    const id = deviceId(req);
    const { limit } = z.object({ limit: Limit(50) }).parse(req.query);
    return { data: await prisma.mqttTestSession.findMany({ where: { deviceId: id }, orderBy: { id: 'desc' }, take: limit }) };
  });

  app.post('/api/devices/:id/tests/response/start', async (req, reply) => {
    const id = deviceId(req);
    const body = z
      .object({ param: Param, metode: Metode, sp: z.number(), band: z.number().gt(0).lt(1).default(0.05) })
      .parse(req.body);
    reply.status(201);
    return { data: await startResponseTest(id, body, req.user.sub) };
  });
  app.post('/api/devices/:id/tests/response/stop', async (req) => ({ data: await stopResponseTest(deviceId(req), req.user.sub) }));
  app.get('/api/devices/:id/tests/response', async (req) => {
    const id = deviceId(req);
    const q = z.object({ param: Param.optional(), metode: Metode.optional(), limit: Limit(50) }).parse(req.query);
    return {
      data: await prisma.responseTest.findMany({
        where: { deviceId: id, param: q.param, metode: q.metode },
        orderBy: { id: 'desc' },
        take: q.limit,
      }),
    };
  });
  app.get('/api/devices/:id/tests/response/:testId/series', async (req) => {
    const id = deviceId(req);
    const { testId } = z.object({ testId: z.coerce.number().int() }).parse(req.params);
    return { data: await responseSeries(id, testId) };
  });

  // ---------- Konfigurasi MQTT (diubah dari web panel) ----------
  const publicConfig = () => {
    const { password, ...c } = getMqttConfig();
    return { ...c, hasPassword: !!password, connected: !!getMqtt()?.connected, deviceIds: env.DEVICE_IDS };
  };
  app.get('/api/mqtt/config', async () => ({ data: publicConfig() }));
  app.put('/api/mqtt/config', async (req) => {
    const body = z
      .object({
        url: z.string().regex(/^(mqtts?|wss?):\/\/[^\s/]+/, 'URL harus diawali mqtt://, mqtts://, ws://, atau wss://'),
        username: z.string().max(100).optional(),
        password: z.string().max(200).optional(), // kosong/tidak dikirim = pakai password lama
        clearPassword: z.boolean().optional(),
        clientId: z.string().min(1).max(64),
        espHost: z.string().max(200).optional(),
      })
      .parse(req.body);
    const prev = getMqttConfig();
    const password = body.clearPassword ? undefined : body.password || prev.password;
    const result = await applyMqttConfig({
      url: body.url,
      username: body.username || undefined,
      password,
      clientId: body.clientId,
      espHost: body.espHost || undefined,
    });
    await logActivity('user', 'mqtt_config_updated', `Broker ${body.url} (user ${body.username || '-'}): ${result.connected ? 'terhubung' : `gagal — ${result.error}`}`, { actor: req.user.sub });
    return { data: { ...publicConfig(), ...result } };
  });

  // ---------- Lain-lain ----------
  app.get('/api/activity', async (req) => {
    const q = z.object({ limit: Limit(50), before: z.coerce.number().int().optional() }).parse(req.query);
    const rows = await prisma.activityLog.findMany({
      where: q.before ? { id: { lt: q.before } } : {},
      orderBy: { id: 'desc' },
      take: q.limit,
    });
    // kursor halaman berikutnya: ?before=<nextBefore>
    return { data: rows, nextBefore: rows.length === q.limit ? rows.at(-1)!.id : null };
  });

  app.get('/api/health', async (req, reply) => {
    const db = await prisma.$queryRaw`SELECT 1`.then(() => 'ok').catch(() => 'error');
    const mqtt = getMqtt()?.connected ? 'connected' : 'disconnected';
    if (db !== 'ok') reply.status(503);
    return { data: { db, mqtt, uptimeS: Math.round(process.uptime()) } };
  });

  return app;
}
