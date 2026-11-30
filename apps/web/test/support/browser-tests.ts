import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, test } from 'vitest';
import { chromium, type Browser, type BrowserContext, type Page, type ViewportSize } from 'playwright';
import { chromiumLaunchOptions, TEST_BASE_URL } from '../../../../test/browser-options.ts';
import { installSongFixtures } from './song-fixtures.ts';

export { TEST_BASE_URL };
export const check = (ok: unknown, message: string) => { if (!ok) throw new Error(message); };

type CaseOptions = { viewport?: ViewportSize; legacy?: boolean };
type SuiteOptions = {
  path: string;
  state: string;
  /** Runs after the routes are installed but before the first navigation, where the page exists. */
  route?: (page: Page) => Promise<unknown>;
  setup?: (page: Page) => Promise<unknown>;
};

// Each call registers one real Vitest test. Hooks also run on Vitest timeouts,
// unlike a finally block in a callback that may still be awaiting page input.
export function browserTests(options: SuiteOptions) {
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  let errors: Error[] = [];
  let tracing = false;

  beforeAll(async () => {
    browser = await chromium.launch({ ...chromiumLaunchOptions, headless: true });
  });
  afterAll(async () => {
    try { await context?.close(); }
    finally { await browser?.close(); }
  });
  afterEach(async ({ task }) => {
    try {
      check(errors.length === 0, `Uncaught browser pageerror: ${errors.map(e => e.stack || e.message).join('\n')}`);
    } finally {
      try {
        if (task.result?.state === 'fail' || errors.length) {
          const directory = fileURLToPath(new URL('../../../../test-results/e2e/', import.meta.url));
          await mkdir(directory, { recursive: true });
          const name = `${task.file.name.split('/').pop()}-${task.id}-${task.name}`.replace(/[^a-zA-Z0-9_.-]+/g, '-').slice(0, 180);
          // Try both artifacts even if a crashed page cannot be screenshotted.
          const artifacts = await Promise.allSettled([
            page && !page.isClosed() ? page.screenshot({ path: join(directory, `${name}.png`), fullPage: true, timeout: 5_000 }) : Promise.resolve(),
            tracing ? context!.tracing.stop({ path: join(directory, `${name}.trace.zip`) }) : Promise.resolve(),
          ]);
          for (const artifact of artifacts) {
            if (artifact.status === 'rejected') console.error('[e2e] Failure artifact unavailable:', artifact.reason);
          }
          console.error(`[e2e] Failure artifacts: ${directory}${name}.*`);
        } else if (tracing) {
          await context!.tracing.stop();
        }
      } finally {
        try { await context?.close(); }
        finally { context = undefined; page = undefined; errors = []; tracing = false; }
      }
    }
  });

  return (name: string, fn: (page: Page) => Promise<unknown>, caseOptions: CaseOptions = {}) => {
    test(name, async () => {
      context = await browser!.newContext({
        viewport: caseOptions.viewport || { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        reducedMotion: 'no-preference',
      });
      context.setDefaultTimeout(10_000);
      context.setDefaultNavigationTimeout(15_000);
      // Listen before navigation, and for every page created in this context.
      context.on('page', p => p.on('pageerror', error => errors.push(error)));
      await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
      tracing = true;
      if (caseOptions.legacy) {
        await context.addInitScript(origin => {
          // The script also runs on the opaque initial about:blank document.
          if (location.origin === origin) localStorage.setItem('wmai_judgeab', '20,-10');
        }, TEST_BASE_URL);
      }
      page = await context.newPage();
      // Chart/audio fixtures are not in `dist/`, so they have to be routed before the first load.
      await installSongFixtures(page);
      await options.route?.(page);
      await page.goto(`${TEST_BASE_URL}${options.path}`);
      await page.waitForFunction(state => (window as any).wmai?.state === state, options.state);
      await options.setup?.(page);
      await fn(page);
    });
  };
}
