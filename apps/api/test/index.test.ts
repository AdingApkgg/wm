import { afterEach, expect, it, vi } from 'vitest';

// Exercise the actual native export; never call Bun.serve or open a socket/port.
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
function env() {
  vi.stubEnv('WMAI_API_SOCKET', '');
  vi.stubEnv('WMAI_CATALOG_CACHE_FILE', '');
  vi.stubEnv('HOST', '127.0.0.1');
  vi.stubEnv('PORT', '3456');
}
it('exports a native fetch handler and loopback host/port without Bun globals', async () => {
  env();
  const { default: server } = await import('../src/index');
  expect(server).toMatchObject({ hostname: '127.0.0.1', port: 3456, fetch: expect.any(Function) });
  const r = await server.fetch(new Request('http://localhost/api/health'));
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ status: 'ok' });
});
it('defaults to loopback port 3102 to match the Vite proxy contract', async () => {
  env();
  vi.stubEnv('HOST', undefined);
  vi.stubEnv('PORT', undefined);
  const { default: server } = await import('../src/index');
  expect(server).toMatchObject({ hostname: '127.0.0.1', port: 3102 });
  const r = await server.fetch(new Request('http://localhost/api/health'));
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ status: 'ok' });
});
it('Unix socket takes precedence over host/port configuration', async () => {
  env();
  vi.stubEnv('WMAI_API_SOCKET', '/tmp/wmai-test-only.sock');
  vi.stubEnv('HOST', '0.0.0.0');
  vi.stubEnv('PORT', 'bad');
  const { default: server } = await import('../src/index');
  expect(server).toMatchObject({ unix: '/tmp/wmai-test-only.sock' });
  expect(server).not.toHaveProperty('port');
  expect(server).not.toHaveProperty('hostname');
});
it('refuses public binding and invalid ports', async () => {
  env();
  vi.stubEnv('HOST', '0.0.0.0');
  await expect(import('../src/index')).rejects.toThrow('loopback');
  vi.resetModules();
  vi.stubEnv('HOST', '::1');
  vi.stubEnv('PORT', '65536');
  await expect(import('../src/index')).rejects.toThrow('PORT');
});
