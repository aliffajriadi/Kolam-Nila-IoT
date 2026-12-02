import { env } from './env.ts';
import { prisma } from '@kolam/db';
import { buildApp } from './app.ts';
import { log } from './log.ts';
import { flush, getMqtt, loadMqttConfig, startMqtt } from './mqtt.ts';
import { loadThresholds, logActivity } from './state.ts';
import { closeOrphanSessions } from './testing.ts';

process.on('unhandledRejection', (err) => log.error({ err }, 'unhandledRejection'));

await loadThresholds();
await closeOrphanSessions();
await loadMqttConfig();
const app = await buildApp();
startMqtt();
await app.listen({ port: env.PORT, host: '0.0.0.0' });
await logActivity('system', 'server_start', `Server berjalan di port ${env.PORT}`);

async function shutdown(signal: string) {
  log.info({ signal }, 'mematikan server');
  await app.close();
  await flush(); // simpan sisa buffer sebelum keluar
  getMqtt()?.end();
  await prisma.$disconnect();
  process.exit(0);
}
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
