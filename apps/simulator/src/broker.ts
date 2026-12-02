// Broker MQTT kecil untuk development saja (tanpa auth/ACL), pengganti Mosquitto selama belum ada.
// Jangan dipakai di produksi — di VPS tetap pakai Mosquitto.
import { createServer } from 'node:net';
import { Aedes } from 'aedes';

const port = Number(process.env.BROKER_PORT ?? 1883);
const broker = await Aedes.createBroker();
broker.on('client', (c) => console.log(`[broker] connect    ${c.id}`));
broker.on('clientDisconnect', (c) => console.log(`[broker] disconnect ${c.id}`));
createServer(broker.handle).listen(port, () => console.log(`[broker] dev MQTT broker di mqtt://localhost:${port}`));
