import { createRelay } from './relay.mjs';

const DEFAULT_PORT = 8790;
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_ORIGINS = 'https://quietbeams.drew-gnr.xyz';

const port = Number(process.env.RELAY_PORT || DEFAULT_PORT);
const host = process.env.RELAY_HOST || DEFAULT_HOST;
const origins = (process.env.RELAY_ORIGINS || DEFAULT_ORIGINS).split(',').map((origin) => origin.trim()).filter(Boolean);
const ipHeader = (process.env.RELAY_IP_HEADER || 'x-forwarded-for').toLowerCase();

if (!Number.isInteger(port) || port <= 0) throw new Error(`RELAY_PORT must be a port number, got ${process.env.RELAY_PORT}`);

const relay = createRelay({ origins, ipHeader });
const address = await relay.listen(port, host);
console.log(`quiet beams relay listening on ${address.address}:${address.port} for ${origins.length} origin(s)`);

const stop = async () => {
  await relay.close();
  process.exit(0);
};
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
