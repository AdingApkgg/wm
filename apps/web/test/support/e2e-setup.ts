import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { TEST_BASE_URL, TEST_PORT } from '../../../../test/browser-options.ts';

export default async function setup() {
  // Never attach to an existing application (especially the MCP/production ports).
  if (TEST_PORT === 3100 || TEST_PORT === 3101) {
    throw new Error('E2E refuses ports 3100/3101; choose an isolated WMAI_TEST_PORT');
  }
  const server = await createServer({
    root: fileURLToPath(new URL('../../', import.meta.url)),
    configFile: fileURLToPath(new URL('../../vite.config.ts', import.meta.url)),
    server: { host: '127.0.0.1', port: TEST_PORT, strictPort: true, open: false },
  });
  try {
    await server.listen();
    console.info(`[e2e] Managed Vite server: ${TEST_BASE_URL}`);
  } catch (error) {
    await server.close();
    throw new Error(`E2E could not start its own Vite server at ${TEST_BASE_URL}. The port must be free; use WMAI_TEST_PORT to select another isolated port.`, { cause: error });
  }
  return async () => { await server.close(); };
}
