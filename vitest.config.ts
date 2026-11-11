import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import { chromiumLaunchOptions } from './test/browser-options.ts';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const browser = (reducedMotion: 'reduce' | 'no-preference' = 'no-preference') => ({
  enabled: true,
  headless: true,
  ui: false,
  viewport: { width: 320, height: 740 },
  provider: playwright({
    launchOptions: chromiumLaunchOptions,
    contextOptions: { reducedMotion, hasTouch: true },
  }),
  instances: [{ browser: 'chromium' as const }],
  screenshotDirectory: 'test-results/browser',
  screenshotFailures: true,
});

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@wmai\/gameplay$/, replacement: at('./packages/gameplay/src/index.ts') },
      { find: /^@wmai\/audio$/, replacement: at('./packages/audio/src/index.ts') },
      { find: /^@wmai\/chart-engine$/, replacement: at('./packages/chart-engine/index.ts') },
      { find: /^@wmai\/chart-engine\//, replacement: `${at('./packages/chart-engine')}/` },
    ],
  },
  server: { host: '127.0.0.1' },
  test: {
    attachmentsDir: 'test-results/attachments',
    projects: [
      {
        extends: true,
        test: {
          name: 'unit', environment: 'node',
          include: ['packages/*/test/**/*.test.ts', 'apps/web/test/**/*.test.ts', 'apps/api/test/**/*.test.ts', 'test/**/*.test.ts'],
          exclude: ['apps/web/test/calibration-guide.test.ts', 'apps/web/test/latency-view.test.ts', '**/*.browser.test.ts'],
          testTimeout: 20_000,
        },
      },
      {
        extends: true,
        test: {
          name: 'views', include: ['apps/web/test/calibration-guide.test.ts', 'apps/web/test/latency-view.test.ts'],
          browser: browser(),
        },
      },
      {
        extends: true,
        test: {
          name: 'storage-browser', include: ['apps/web/test/storage.browser.test.ts'],
          browser: browser(),
        },
      },
      ...(['no-preference', 'reduce'] as const).map(motion => ({
        extends: true as const,
        test: {
          name: motion === 'reduce' ? 'hud-reduced' : 'hud-normal',
          include: ['apps/web/test/hud.browser.mjs'],
          browser: browser(motion),
        },
      })),
      {
        extends: true,
        test: {
          name: 'e2e', environment: 'node',
          include: ['apps/web/test/*.browser.js'],
          globalSetup: ['apps/web/test/support/e2e-setup.ts'],
          fileParallelism: false,
          testTimeout: 30_000, hookTimeout: 30_000,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['packages/gameplay/src/**/*.ts', 'packages/audio/src/**/*.ts', 'apps/web/src/**/*.{ts,tsx}', 'apps/api/src/**/*.ts'],
      exclude: ['**/*.d.ts'],
      reporter: ['text-summary', 'html', 'lcov'],
      reportsDirectory: 'coverage',
    },
  },
});
