/**
 * Song fixtures: `maidata.txt` + stand-in audio served from disk instead of the site.
 *
 * `builtin:<dir>` still resolves `/songs/<dir>/maidata.txt` and `/songs/<dir>/track.mp3` relative
 * to the site, but nothing under `public/songs` ships any more — the charts live in
 * `test/fixtures/songs` and are fulfilled by a route. Routes installed before a navigation beat
 * the network, so `browserTests` runs this ahead of the first `goto`; a bare same-origin `fetch()`
 * inside the page goes through it too (Playwright's `page.request`, which does not, needs
 * `readSongFixture` instead).
 */
import { readFile } from 'node:fs/promises';
import type { Page } from 'playwright';

const TYPES: Record<string, string> = {
  txt: 'text/plain; charset=utf-8', mp3: 'audio/mpeg', wav: 'audio/wav', png: 'image/png', webp: 'image/webp',
};

/** `demo` is a real recording, used wherever a test needs decodable audio; `judgetest` / `slidetest`
 *  are hand-written 60 BPM charts whose `track.mp3` is a 17-byte ID3 shell for tests that stub
 *  `audio.play` and only want the chart. */
export const readSongFixture = (dir: string, file: string) =>
  readFile(new URL(`../fixtures/songs/${dir}/${file}`, import.meta.url));

export async function installSongFixtures(page: Page) {
  await page.route('**/songs/**', async (route) => {
    const [, dir = '', file = ''] = /\/songs\/([^/]+)\/([^/?#]+)/.exec(new URL(route.request().url()).pathname) ?? [];
    const type = TYPES[file.split('.').pop() ?? ''];
    if (!dir || !type) return route.fulfill({ status: 404, body: '' });
    let body: Buffer;
    try { body = await readSongFixture(dir, file); }
    catch { return route.fulfill({ status: 404, body: '' }); }
    return route.fulfill({ status: 200, contentType: type, body });
  });
}
