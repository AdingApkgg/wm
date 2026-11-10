import { existsSync } from 'node:fs';
import type { LaunchOptions } from 'playwright';

// Share Chromium selection between native Browser Mode and the E2E worker.
// Linux builders can reuse system Chromium; other hosts use Playwright's installed browser.
export const chromiumLaunchOptions: LaunchOptions = {
  executablePath: process.env.CHROMIUM || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
  args: process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : [],
};

export const TEST_PORT = Number(process.env.WMAI_TEST_PORT || 4173);
if (!Number.isInteger(TEST_PORT) || TEST_PORT < 1024 || TEST_PORT > 65535) {
  throw new Error('WMAI_TEST_PORT must be an integer between 1024 and 65535');
}
export const TEST_BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
