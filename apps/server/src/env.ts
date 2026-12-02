import path from 'node:path';
import { z } from 'zod';

// .env ada di root repo; di VPS boleh juga diisi lewat environment pm2.
try {
  process.loadEnvFile(path.resolve(import.meta.dirname, '../../../.env'));
} catch {}

const Env = z.object({
  DATABASE_URL: z.string().min(1),
  MQTT_URL: z.string().default('mqtt://localhost:1883'),
  MQTT_USERNAME: z.string().optional(),
  MQTT_PASSWORD: z.string().optional(),
  MQTT_CLIENT_ID: z.string().default('kolam-server'),
  DEVICE_IDS: z
    .string()
    .default('01')
    .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean)),
  PORT: z.coerce.number().int().default(4000),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET minimal 16 karakter'),
  CMD_ACK_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  DEVICE_OFFLINE_AFTER_MS: z.coerce.number().int().positive().default(15000),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  NODE_ENV: z.string().default('development'),
});

export const env = Env.parse(process.env);
