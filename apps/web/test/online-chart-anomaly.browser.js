import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFile, writeFile } from 'node:fs/promises';
import { browserTests, check, TEST_BASE_URL } from './support/browser-tests.ts';

const RED_LOG = '/tmp/wmai-online-anomaly-red.log';
const RAW_CATALOG_URL = 'https://raw.githubusercontent.com/AdingApkgg/adx-dl/main/data/catalog/index.json';
const TARGET_IDS = ['100022-in-chaos', '10-love-joy', '100121'];
const AUDIO_FIXTURE = `${TEST_BASE_URL}/songs/demo/track.mp3`;
const curl = promisify(execFile);

let liveCatalog; 
let liveInputsPromise;

let liveMaidata = new Map();
let liveMaidataResponse = new Map();

const digest = (body) => createHash('sha256').update(body).digest('hex').slice(0, 16);

async function fetchLive(_page, url, label) {
  const started = Date.now();
  try {
    const { stdout } = await curl('curl', ['-L', '--fail-with-body', '--max-time', '45', '--silent', '--show-error', url], {
      env: process.env, maxBuffer: 32 * 1024 * 1024,
    });
    const body = stdout;
    const record = {
      label, url, status: 200, ok: true, contentType: null,
      contentLength: null, etag: null,
      bytes: Buffer.byteLength(body), digest: digest(body), elapsedMs: Date.now() - started,
    };
    await appendFile(RED_LOG, `${JSON.stringify({ type: 'http', ...record })}\n`);
    return { body, record };
  } catch (error) {
    const detail = error?.stderr ? `${error}\n${error.stderr}` : String(error);
    await appendFile(RED_LOG, `${JSON.stringify({ type: 'http-error', label, url, error: detail, elapsedMs: Date.now() - started })}\n`);
    throw error;
  }
}

async function loadLiveInputs(page) {
  if (liveInputsPromise) return liveInputsPromise;
  liveInputsPromise = (async () => {
  await writeFile(RED_LOG, `# online chart anomaly regression ${new Date().toISOString()}\n`);
  const raw = await fetchLive(page, RAW_CATALOG_URL, 'raw-catalog');
  const parsed = JSON.parse(raw.body);
  liveCatalog = Object.fromEntries(TARGET_IDS.map(id => {
    const entry = parsed.entries.find(item => item.id === id);
    if (!entry) throw new Error(`catalog entry missing: ${id}`);
    return [id, entry];
  }));
  for (const id of TARGET_IDS) {
    const result = await fetchLive(page, liveCatalog[id].files.maidata, `maidata:${id}`);
    liveMaidata.set(id, result.body);
    liveMaidataResponse.set(id, result.record);
  }
  await appendFile(RED_LOG, `${JSON.stringify({ type: 'catalog-selection', ids: TARGET_IDS, entries: TARGET_IDS.map(id => ({
    id, title: liveCatalog[id].title, slots: liveCatalog[id].difficulties.map(d => d.slot), metadataNotes: liveCatalog[id].difficulties.map(d => d.notes?.total ?? null),
    maidata: liveCatalog[id].files.maidata,
  })) })}\n`);
  })();
  return liveInputsPromise;
}

function responseHeaders(record) {
  return {
    'content-type': record.contentType || 'text/plain; charset=utf-8',
    'x-online-status': String(record.status),
    'x-online-sha256': record.digest,
    'access-control-allow-origin': '*',
  };
}

async function installOnlineRoutes(page) {
  await page.route('**/api/catalog/**', async route => {
    const id = new URL(route.request().url()).pathname.split('/').pop();
    const entry = liveCatalog[id];
    if (!entry) return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { code: 'NOT_FOUND' } }) });
    const body = JSON.stringify(entry);
    await appendFile(RED_LOG, `${JSON.stringify({ type: 'browser-api', id, status: 200, bytes: body.length, headers: { 'content-type': 'application/json', 'x-online-source': RAW_CATALOG_URL } })}\n`);
    return route.fulfill({ status: 200, contentType: 'application/json', body, headers: { 'x-online-source': RAW_CATALOG_URL } });
  });
  for (const id of TARGET_IDS) {
    const entry = liveCatalog[id];
    await page.route(entry.files.maidata, async route => route.fulfill({
      status: liveMaidataResponse.get(id).status,
      headers: responseHeaders(liveMaidataResponse.get(id)),
      body: liveMaidata.get(id),
    }));
    await page.route(entry.files.audio, async route => route.fulfill({
      status: 200, contentType: 'audio/mpeg', body: await (await page.request.get(AUDIO_FIXTURE)).body(),
      headers: { 'x-online-audio-source': entry.files.audio, 'access-control-allow-origin': '*' },
    }));
    if (entry.media?.cover_webp || entry.files.background) {
      const cover = entry.media.cover_webp || entry.files.background;
      await page.route(cover, async route => route.fulfill({ status: 204, body: '' }));
    }
  }
}

async function inspectPage(page, id) {
  await page.evaluate(() => {
    const game = window.wmai;
    const renderer = game.renderer;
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
    const canvas = document.querySelector('canvas');
    const context = canvas?.getContext('2d');
    const pixels = context && canvas ? context.getImageData(0, 0, canvas.width, canvas.height).data : null;
    let nonBlack = 0;
    if (pixels) for (let i = 0; i < pixels.length; i += 4) if (pixels[i] || pixels[i + 1] || pixels[i + 2]) nonBlack++;
    const times = window.wmai.notes.map(note => note.time).filter(Number.isFinite);
    return {
      id: window.wmai.entryId, state: window.wmai.state,
      diffIndex: window.wmai.diff?.index, label: window.wmai.diff?.label,
      notes: window.wmai.notes.length, finiteTimes: times.length,
      timeMin: times.length ? Math.min(...times) : null,
      timeMax: times.length ? Math.max(...times) : null,
      canvas: canvas && pixels ? { width: canvas.width, height: canvas.height, nonBlack, pixels: pixels.length / 4 } : null,
    };
  });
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
  const result = await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    const context = canvas?.getContext('2d');
    const pixels = context && canvas ? context.getImageData(0, 0, canvas.width, canvas.height).data : null;
    let nonBlack = 0;
    if (pixels) for (let i = 0; i < pixels.length; i += 4) if (pixels[i] || pixels[i + 1] || pixels[i + 2]) nonBlack++;
    const renderer = window.wmai.renderer;
    return {
      id: window.wmai.entryId, state: window.wmai.state,
      diffIndex: window.wmai.diff.index, notes: window.wmai.notes.length,
      renderFrames: renderer.__onlineAnomaly?.calls ?? null,
      renderErrors: renderer.__onlineAnomaly?.errors ?? [],
      canvas: canvas && pixels ? { width: canvas.width, height: canvas.height, nonBlack, pixels: pixels.length / 4 } : null,
    };
  });
  await page.screenshot({ path: `/tmp/wmai-online-${id}.png`, fullPage: true });
  await appendFile(RED_LOG, `${JSON.stringify({ type: 'playing-state', id, before, result })}\n`);
  return result;
}

const test = browserTests({
  path: '/play/builtin%3Ademo',
  state: 'ready',
  setup: async page => { await loadLiveInputs(page); await installOnlineRoutes(page); },
});

test('online ID 100022-in-chaos renders a short real run', async page => {
  await page.goto(`${TEST_BASE_URL}/play/${encodeURIComponent('adxdl:100022-in-chaos')}`);
  await page.waitForFunction(() => window.wmai?.state === 'ready');
  const online = await inspectPage(page, '100022-in-chaos');
  const expected = liveCatalog['100022-in-chaos'].difficulties.at(-1);
  check(online.diffIndex === expected.slot, `online diff index differs from catalog metadata: ${JSON.stringify({ online, expected })}`);
  check(online.notes > 0 && online.timeMin !== null && online.timeMax > online.timeMin, `online notes/time range unavailable: ${JSON.stringify(online)}`);
  check(online.canvas?.pixels > 0, 'online canvas was unavailable');

  const playing = await playShort(page, '100022-in-chaos');
  check(playing.state === 'playing', `online start did not enter playing: ${JSON.stringify(playing)}`);
  check(playing.renderErrors.length === 0, `renderFrame threw during online play: ${JSON.stringify(playing)}`);
  check(playing.renderFrames > 0, `online play produced no renderer frames: ${JSON.stringify(playing)}`);
  check(playing.canvas?.nonBlack > 0, `online play canvas was all black: ${JSON.stringify(playing)}`);
});

test('online standard and complex-slider catalog entries parse notes and timeline ranges', async page => {
  for (const id of ['10-love-joy', '100121']) {
    await page.goto(`${TEST_BASE_URL}/play/${encodeURIComponent(`adxdl:${id}`)}`);
    await page.waitForFunction(() => window.wmai?.state === 'ready');
    const state = await page.evaluate(() => ({
      id: window.wmai.entryId, diffIndex: window.wmai.diff.index, label: window.wmai.diff.label,
      notes: window.wmai.notes.length,
      times: window.wmai.notes.map(note => note.time).filter(Number.isFinite),
    }));
    const times = state.times;
    const record = {
      id, state: { ...state, times: undefined, timeMin: Math.min(...times), timeMax: Math.max(...times) },
      catalog: { slots: liveCatalog[id].difficulties.map(d => d.slot), totals: liveCatalog[id].difficulties.map(d => d.notes?.total ?? null), maidata: liveMaidataResponse.get(id) },
    };
    await appendFile(RED_LOG, `${JSON.stringify({ type: 'catalog-parse', ...record })}\n`);
    check(state.diffIndex === liveCatalog[id].difficulties.at(-1).slot, `${id} selected unexpected difficulty: ${JSON.stringify(record)}`);
    check(state.notes > 0 && times.length === state.notes && Number.isFinite(Math.min(...times)) && Math.max(...times) > Math.min(...times), `${id} has invalid note time range: ${JSON.stringify(record)}`);
    if (id === '100121') check((liveCatalog[id].difficulties.at(-1).notes?.slide ?? 0) >= 100, 'complex-slider catalog metadata did not identify a slide-heavy chart');
  }
});

