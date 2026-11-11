import process from 'node:process';
import { createApp } from './app';
import { CatalogStore } from './catalog';

const app = createApp(new CatalogStore({ cacheFile: process.env.WMAI_CATALOG_CACHE_FILE }));
const socket = process.env.WMAI_API_SOCKET;

function loopback() {
  const hostname = process.env.HOST ?? '127.0.0.1';
  if (!['127.0.0.1', '::1', 'localhost'].includes(hostname)) throw new Error('API HOST must be loopback');
  const rawPort = process.env.PORT ?? '3102';
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid API PORT');
  return { hostname, port };
}

// Bun's native entrypoint contract, without any dependency on Bun globals or Bun typings.
// Socket directory ownership/permissions, proxy environment and lifecycle belong to the host unit.
export default { fetch: app.fetch, ...(socket ? { unix: socket } : loopback()) };
