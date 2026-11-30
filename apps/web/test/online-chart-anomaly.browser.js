/**
 * Online (`adxdl:`) charts must load, render and keep the judge ring readable.
 *
 * Everything is served from `test/fixtures/online`: the real catalogue entries and the real
 * legacy chart text, recorded once from the live ADX catalogue. No network is touched, so the
 * suite runs offline; `entries.json` carries the upstream URLs and the recorded hashes.
 *
 * Covers the three reported shapes — modifier-heavy slides, a normal multi-difficulty chart and
 * a slide-only chart — plus the cover washout that hid the judge ring (see hud.browser.mjs for
 * the unit-level contract).
 */
import { readFile } from 'node:fs/promises';
import { appendFile, writeFile } from 'node:fs/promises';
import { browserTests, check, TEST_BASE_URL } from './support/browser-tests.ts';
import { readSongFixture } from './support/song-fixtures.ts';

const RED_LOG = '/tmp/wmai-online-anomaly.log';
const FIXTURE_ENTRY_BASE = 'https://fixture.online.invalid/';
const TARGET_IDS = ['100022-in-chaos', '10-love-joy', '100121'];

const fixture = (path) => new URL(`./fixtures/online/${path}`, import.meta.url);

/** Catalogue and chart text, keyed by id; loaded once per run. */
let catalog;
let charts;
let audio;

async function loadFixtures() {
  if (catalog) return;
  await writeFile(RED_LOG, `# online chart regression ${new Date().toISOString()} \n`);
  const recorded = JSON.parse(await readFile(fixture('entries.json'), 'utf8'));
  catalog = Object.fromEntries(TARGET_IDS.map((id) => {
    const entry = recorded[id];
    if (!entry) throw new Error(`fixture entry missing: ${id}`);
    return [id, entry];
  }));
  charts = Object.fromEntries(await Promise.all(TARGET_IDS.map(async (id) => [
    id, await readFile(fixture(`${id}/maidata.txt`), 'utf8'),
  ])));
  await appendFile(RED_LOG, `${JSON.stringify({ type: 'fixtures', ids: TARGET_IDS, slots: Object.fromEntries(TARGET_IDS.map((id) => [id, catalog[id].difficulties.map((d) => d.slot)])) })}\n`);
}

const covers = async (id) => {
  const cover = catalog[id].media?.cover_webp || catalog[id].files.background;
  try { return cover ? await readFile(fixture(`${id}/bg.webp`)) : null; }
  catch { return null; }
};

async function installOnlineRoutes(page) {
  // `page.request` bypasses the page's routes, so the stand-in track is read straight off disk.
  audio ??= await readSongFixture('demo', 'track.mp3');
  await page.route(`${FIXTURE_ENTRY_BASE}**`, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const id = TARGET_IDS.find((candidate) => path.startsWith(`/${candidate}/`));
    if (!id) return route.fulfill({ status: 404, body: '' });
    if (path.endsWith('/maidata.txt')) {
      return route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: charts[id], headers: { 'access-control-allow-origin': '*' } });
    }
    if (path.endsWith('/track.mp3')) {
      return route.fulfill({ status: 200, contentType: 'audio/mpeg', body: audio, headers: { 'access-control-allow-origin': '*' } });
    }
    const cover = await covers(id);
    return cover
      ? route.fulfill({ status: 200, contentType: 'image/webp', body: cover, headers: { 'access-control-allow-origin': '*' } })
      : route.fulfill({ status: 204, body: '' });
  });
  await page.route('**/api/catalog/**', async (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
    const entry = catalog[id];
    if (!entry) return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { code: 'NOT_FOUND', message: 'fixture entry missing' } }) });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(entry) });
  });
}

/** Alpha-free sanity: the canvas is sized and not a flat black/blank field. */
async function canvasPixels(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    const context = canvas?.getContext('2d');
    const pixels = context && canvas ? context.getImageData(0, 0, canvas.width, canvas.height).data : null;
    if (!pixels) return null;
    let nonBlack = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] || pixels[i + 1] || pixels[i + 2]) nonBlack++;
    return { width: canvas.width, height: canvas.height, nonBlack, pixels: pixels.length / 4 };
  });
}

async function inspectPage(page, id) {
  await page.evaluate(() => {
    const renderer = window.wmai.renderer;
    if (!renderer || renderer.__onlineAnomalyWrapped) return;
    const original = renderer.renderFrame.bind(renderer);
    renderer.__onlineAnomalyWrapped = true;
    renderer.__onlineAnomaly = { calls: 0, errors: [] };
    renderer.renderFrame = (...args) => {
      renderer.__onlineAnomaly.calls++;
      try { return original(...args); }
      catch (error) { renderer.__onlineAnomaly.errors.push(String(error)); throw error; }
    };
  });
  const ready = await page.evaluate(() => {
    const entry = document.querySelector('.wmai-bg');
    const veil = entry ? getComputedStyle(entry) : null;
    const times = window.wmai.notes.map((note) => note.time).filter(Number.isFinite);
    return {
      id: window.wmai.entryId, state: window.wmai.state,
      diffIndex: window.wmai.diff?.index, label: window.wmai.diff?.label,
      notes: window.wmai.notes.length, finiteTimes: times.length,
      timeMin: times.length ? Math.min(...times) : null,
      timeMax: times.length ? Math.max(...times) : null,
      backgroundImage: veil?.backgroundImage ?? null,
      veil: veil && { opacity: Number.parseFloat(veil.opacity), filter: veil.filter },
    };
  });
  ready.canvas = await canvasPixels(page);
  await appendFile(RED_LOG, `${JSON.stringify({ type: 'ready-state', id, ready })}\n`);
  return ready;
}

async function playShort(page, id) {
  const before = await page.evaluate(() => ({
    id: window.wmai.entryId, diffIndex: window.wmai.diff.index, notes: window.wmai.notes.length,
  }));
  await page.locator('[data-act="start"]').click();
  await page.waitForFunction(() => window.wmai.state === 'playing');
  await page.waitForTimeout(700);
  const result = await page.evaluate(() => ({
    id: window.wmai.entryId, state: window.wmai.state,
    diffIndex: window.wmai.diff.index, notes: window.wmai.notes.length,
    renderFrames: window.wmai.renderer.__onlineAnomaly?.calls ?? null,
    renderErrors: window.wmai.renderer.__onlineAnomaly?.errors ?? [],
  }));
  result.canvas = await canvasPixels(page);
  await page.screenshot({ path: `/tmp/wmai-online-${id}.png`, fullPage: true });
  await appendFile(RED_LOG, `${JSON.stringify({ type: 'playing-state', id, before, result })}\n`);
  return result;
}

const test = browserTests({
  path: '/play/builtin%3Ajudgetest',
  state: 'ready',
  setup: async (page) => { await loadFixtures(); await installOnlineRoutes(page); },
});

test('online ID 100022-in-chaos renders a short real run', async (page) => {
  await page.goto(`${TEST_BASE_URL}/play/${encodeURIComponent('adxdl:100022-in-chaos')}`);
  await page.waitForFunction(() => window.wmai?.state === 'ready');
  const online = await inspectPage(page, '100022-in-chaos');
  const expected = catalog['100022-in-chaos'].difficulties.at(-1);
  check(online.diffIndex === expected.slot, `online diff index differs from catalog metadata: ${JSON.stringify({ online, expected })}`);
  check(online.notes > 0 && online.timeMin !== null && online.timeMax > online.timeMin, `online notes/time range unavailable: ${JSON.stringify(online)}`);
  check(online.canvas?.pixels > 0, 'online canvas was unavailable');

  const playing = await playShort(page, '100022-in-chaos');
  check(playing.state === 'playing', `online start did not enter playing: ${JSON.stringify(playing)}`);
  check(playing.renderErrors.length === 0, `renderFrame threw during online play: ${JSON.stringify(playing)}`);
  check(playing.renderFrames > 0, `online play produced no renderer frames: ${JSON.stringify(playing)}`);
  check(playing.canvas?.nonBlack > 0, `online play canvas was all black: ${JSON.stringify(playing)}`);
});

test('the online cover never brightens past the watermark and stays dimmed', async (page) => {
  await page.goto(`${TEST_BASE_URL}/play/${encodeURIComponent('adxdl:100022-in-chaos')}`);
  await page.waitForFunction(() => window.wmai?.state === 'ready');
  const { backgroundImage, veil } = await inspectPage(page, '100022-in-chaos');
  // The cover must actually reach the HUD: without it this contract would pass on a blank layer.
  check(!!backgroundImage && backgroundImage !== 'none', `online cover was not applied to the HUD: ${backgroundImage}`);
  check(veil.opacity > 0 && veil.opacity <= 0.1, `cover veil is not the dim watermark: ${JSON.stringify(veil)}`);
  const brightness = Number.parseFloat(/brightness\(([\d.]+)\)/.exec(veil.filter)?.[1] ?? 'NaN');
  check(Number.isFinite(brightness) && brightness <= 0.45, `cover brightness is not dimmed: ${JSON.stringify(veil)}`);
});

test('online standard and complex-slider catalog entries parse notes and timeline ranges', async (page) => {
  for (const id of ['10-love-joy', '100121']) {
    await page.goto(`${TEST_BASE_URL}/play/${encodeURIComponent(`adxdl:${id}`)}`);
    await page.waitForFunction(() => window.wmai?.state === 'ready');
    const state = await page.evaluate(() => ({
      id: window.wmai.entryId, diffIndex: window.wmai.diff.index, label: window.wmai.diff.label,
      notes: window.wmai.notes.length,
      times: window.wmai.notes.map((note) => note.time).filter(Number.isFinite),
    }));
    const times = state.times;
    const record = {
      id, state: { ...state, times: undefined, timeMin: Math.min(...times), timeMax: Math.max(...times) },
      catalog: { slots: catalog[id].difficulties.map((d) => d.slot), totals: catalog[id].difficulties.map((d) => d.notes?.total ?? null) },
    };
    await appendFile(RED_LOG, `${JSON.stringify({ type: 'catalog-parse', ...record })}\n`);
    check(state.diffIndex === catalog[id].difficulties.at(-1).slot, `${id} selected unexpected difficulty: ${JSON.stringify(record)}`);
    check(state.notes > 0 && times.length === state.notes && Number.isFinite(Math.min(...times)) && Math.max(...times) > Math.min(...times), `${id} has invalid note time range: ${JSON.stringify(record)}`);
    if (id === '100121') check((catalog[id].difficulties.at(-1).notes?.slide ?? 0) >= 100, 'complex-slider catalog metadata did not identify a slide-heavy chart');
  }
});
