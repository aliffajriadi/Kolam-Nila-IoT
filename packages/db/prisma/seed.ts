import { DEFAULT_THRESHOLDS } from '@kolam/shared';
import bcrypt from 'bcryptjs';
import { prisma } from '../src/index.ts';

const deviceIds = (process.env.DEVICE_IDS ?? '01').split(',').map((s) => s.trim()).filter(Boolean);
for (const id of deviceIds) {
  await prisma.device.upsert({ where: { id }, update: {}, create: { id, name: `Kolam ${id}` } });
}

for (const [param, t] of Object.entries(DEFAULT_THRESHOLDS)) {
  await prisma.threshold.upsert({ where: { param }, update: {}, create: { param, ...t } });
}

const username = process.env.ADMIN_USERNAME ?? 'admin';
const password = process.env.ADMIN_PASSWORD;
if (!password) throw new Error('ADMIN_PASSWORD wajib diisi di .env');
const passwordHash = await bcrypt.hash(password, 10);
await prisma.user.upsert({ where: { username }, update: { passwordHash }, create: { username, passwordHash } });

console.log(`Seed selesai: device ${deviceIds.join(', ')}, threshold default, user ${username}`);
await prisma.$disconnect();
