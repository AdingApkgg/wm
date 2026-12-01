import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

/**
 * The vendored engine hard-codes `/assets/maimai/chart/...` defaults and loads them from the
 * constructor, so a missing file is a 404 on every single play page. Read the defaults out of the
 * engine instead of repeating the paths here: a rename must fail this test, not production.
 */
const engine = (path: string) => new URL(`../../../packages/chart-engine/${path}`, import.meta.url);
const defaults = async (file: string) => {
  const source = await readFile(fileURLToPath(engine(file)), 'utf8');
  const found = [...source.matchAll(/"(\/assets\/[^"]+)"/g)].map(m => m[1]!);
  return found.filter(path => path.startsWith('/assets/maimai/chart/'));
};
const publicFile = (path: string) => fileURLToPath(new URL(`../public${path}`, import.meta.url));

const assets = [
  ...(await defaults('renderers/MainRenderer.ts')).map(path => ({ path, magic: 'WEBP' })),
  ...(await defaults('core/audio/AudioManager.ts')).map(path => ({ path, magic: 'WAVE' })),
];

describe('engine asset defaults', () => {
  test('the defaults are still found in the engine source', () => {
    expect(assets.map(a => a.path)).toEqual([
      '/assets/maimai/chart/sensor.webp',
      '/assets/maimai/chart/answer.wav',
    ]);
  });
  test.each(assets)('$path ships with the real payload', async ({ path, magic }) => {
    const bytes = await readFile(publicFile(path));
    expect(bytes.byteLength).toBeGreaterThan(1024);
    // Both are RIFF containers, so the type lives at 8..12 — a stub or an HTML error page cannot pass.
    expect(bytes.subarray(0, 4).toString('latin1')).toBe('RIFF');
    expect(bytes.subarray(8, 12).toString('latin1')).toBe(magic);
  });
});

/**
 * `/assets/*` is served immutable for a year. That is right for a hashed bundle and wrong for a miss:
 * a 404 cached for a year outlives the redeploy that adds the file, and only a per-client cache purge
 * clears it. `handle_errors` re-declares the header for error responses; `defer` is required, or the
 * block's own `Cache-Control` is written first and wins.
 */
describe('ops/Caddyfile', () => {
  const caddyfile = fileURLToPath(new URL('../../../ops/Caddyfile', import.meta.url));

  test('errors under /assets/* are not immutable', async () => {
    const source = await readFile(caddyfile, 'utf8');
    const errors = source.slice(source.indexOf('handle_errors {'), source.indexOf('handle /assets/*'));
    expect(errors).toContain('@assets path /assets/*');
    expect(errors).toContain('defer');
    expect(errors).toContain('Cache-Control "no-cache"');
  });
});
