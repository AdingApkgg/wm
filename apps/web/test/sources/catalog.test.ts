import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { meta } from '../../src/storage';
import { type Catalog, type CatalogEntry, fetchEntrySong, loadCatalog } from '../../src/sources/catalog';

const entry: CatalogEntry = {
  id: '42', title: 'Test song', title_en: 'Test song', artist: 'Test artist', aliases: [],
  bpm: 120, genre: 'Test', version: 'Test', cabinet: 'DX',
  difficulties: [{ slot: 7, name: 'Utage', level: '14+?', designer: 'Test' }],
  files: {
    maidata: 'https://charts.example/42/maidata.txt', maidata_dx: '',
    audio: 'https://media.example/42/track.mp3', background: 'https://media.example/42/bg.jpg', pv: '',
  },
  media: {
    entry_base_url: 'https://media.example/42/', cover_url: 'https://media.example/42/cover.jpg',
    cover_webp: 'https://media.example/42/cover.webp', cover_avif: 'https://media.example/42/cover.avif',
    audio_url: 'https://different.example/42/audio.mp3',
  },
  page_url: 'https://catalog.example/42',
};
const rawCatalog = {
  generatedAt: '2026-01-01', attribution: 'ADX catalogue — CC BY 4.0',
  source: 'https://catalog.example', entries: [entry],
  total: 1, matched: 1, offset: 0, nextOffset: null, revision: 'rev-1', stale: false,
};
const chart = '&title=Test song\n&wholebpm=120\n&inote_7=\n(120){4}1,2,3,4,E';
let stored: Map<string, unknown>;

beforeEach(() => {
  // Only the persistence boundary is replaced: keep cache decisions and transformations real.
  // Node has no browser IndexedDB. These doubles preserve get/set side effects across calls.
  stored = new Map();
  vi.spyOn(meta, 'get').mockImplementation(async <T>(key: string) => stored.get(key) as T | undefined);
  vi.spyOn(meta, 'set').mockImplementation(async (key, value) => { stored.set(key, value); });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const catalogUrl = '/api/catalog?q=&offset=0&limit=60';
const cacheKey = 'adxdl-catalog-page-v2';
function mockHttp(handler: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>) {
  // Replace only HTTP; Response consumption, abort handling and cache logic stay real.
  vi.spyOn(globalThis, 'fetch').mockImplementation(handler);
}
function respond(body: string | null, init?: ResponseInit, url = 'https://charts.example/42/maidata.txt') {
  mockHttp(async (input) => {
    if (String(input) !== url) throw new Error(`Unexpected HTTP request: ${input}`);
    const response = new Response(body, init);
    if (body?.startsWith('\uFEFF')) {
      // Bun's Response.text() retained the fixture's BOM; Node's UTF-8 decoder strips it.
      // Preserve that decoded-text input to test fetchEntrySong's unchanged pass-through
      // contract, while still consuming the real body (not mocking catalog business logic).
      response.text = async () => new TextDecoder('utf-8', { ignoreBOM: true })
        .decode(await response.arrayBuffer());
    }
    return response;
  });
}
function respondCatalog(body: string | null, init?: ResponseInit) {
  mockHttp(async (input) => {
    if (![catalogUrl, `${catalogUrl}&refresh=1`].includes(String(input))) {
      throw new Error(`Unexpected HTTP request: ${input}`);
    }
    return new Response(body, init);
  });
}

// Simulate HTTP headers never arriving, or a body stalling after headers. Real Response
// consumption remains in use; like browser fetch, abort errors its body stream as well.
function stall(phase: 'headers' | 'body', url = 'https://charts.example/42/maidata.txt') {
  mockHttp(async (input, init) => {
    if (String(input) !== url) throw new Error(`Unexpected HTTP request: ${input}`);
    const signal = init?.signal;
    if (phase === 'headers') {
      return new Promise<Response>((_resolve, reject) => {
        if (signal?.aborted) reject(signal.reason);
        else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    return new Response(new ReadableStream({
      start(controller) {
        if (signal?.aborted) controller.error(signal.reason);
        else signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
      },
    }));
  });
}

function observe<T>(promise: Promise<T>) {
  const result: { value?: T; error?: unknown } = {};
  void promise.then(value => { result.value = value; }, error => { result.error = error; });
  return result;
}
async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

describe('fetchEntrySong HTTP boundary', () => {
  // Catches overvalidation (mandatory metadata/section markers or trusting MIME over content).
  for (const [name, text, contentType] of [
    ['Utage with BOM and CRLF', `\uFEFF${chart.replaceAll('\n', '\r\n')}`, 'text/plain'],
    ['legacy single chart', '(120){4}1,2,3,4,E', 'application/octet-stream'],
    ['HTML-looking title, incorrectly labelled MIME', '&title=<html>\n&inote_5=(120){4}1,E', 'text/html'],
  ]) {
    test(`returns ${name} unchanged using the old one-argument call`, async () => {
      respond(text!, { headers: { 'content-type': contentType! } });
      const song = await fetchEntrySong(entry);
      expect(song.name).toBe('Test song');
      expect(song.maidata).toBe(text);
      // A substituted media.audio_url, or eager media download, would break the existing audio path.
      expect(song.trackUrl).toBe('https://media.example/42/track.mp3');
      expect(song.bgUrl).toBe('https://media.example/42/cover.webp');
      expect(song.audioBlob).toBeUndefined();
      song.release();
    });
  }

  // Catches accepting successful HTTP responses that cannot be chart text.
  for (const [name, body, message] of [
    ['empty body', '', /empty/i],
    ['whitespace body', '\uFEFF \r\n\t', /empty/i],
    ['HTML login page', '<!DOCTYPE html><html><body>Sign in</body></html>', /HTML/i],
    ['HTML without doctype', '\n<html lang="en"><body>Not found</body></html>', /HTML/i],
    ['HTML after a proxy comment', '<!-- gateway -->\n<html><body>Error</body></html>', /HTML/i],
    ['HTML error fragment', '<h1>Bad Gateway</h1><p>Try again later</p>', /HTML/i],
  ] as const) {
    test(`rejects ${name} with song and maidata context`, async () => {
      respond(body, { headers: { 'content-type': 'text/plain' } });
      await expect(fetchEntrySong(entry)).rejects.toThrow(message);
      await expect(fetchEntrySong(entry)).rejects.toThrow(/Test song.*maidata/i);
    });
  }
  test('rejects a 204 with no chart', async () => {
    respond(null, { status: 204 });
    await expect(fetchEntrySong(entry)).rejects.toThrow(/empty/i);
  });
  test('keeps HTTP status errors readable', async () => {
    respond('Not found', { status: 404 });
    await expect(fetchEntrySong(entry)).rejects.toThrow(/Test song.*maidata.*404/);
  });

  // Catches ignoring an already-aborted signal even when HTTP would succeed.
  test('rejects a pre-aborted signal', async () => {
    respond(chart);
    const controller = new AbortController();
    controller.abort();
    await expect(fetchEntrySong(entry, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
  for (const phase of ['headers', 'body'] as const) {
    // Catches forwarding cancellation only to the headers, or not at all.
    test(`cancels while waiting for ${phase}`, async () => {
      stall(phase);
      const controller = new AbortController();
      const result = observe(fetchEntrySong(entry, controller.signal));
      await flush();
      controller.abort();
      await flush();
      expect(result.error).toMatchObject({ name: 'AbortError' });
    });
    // Catches unbounded requests, including a timer cleared before body consumption.
    test(`times out stalled ${phase} within a minute`, async () => {
      vi.useFakeTimers();
      stall(phase);
      const result = observe(fetchEntrySong(entry));
      await flush();
      vi.advanceTimersByTime(60_000);
      await flush();
      expect(result.error).toMatchObject({ name: 'TimeoutError' });
      expect(String(result.error)).toMatch(/Test song.*maidata.*timed out/i);
    });
  }
});

describe('loadCatalog HTTP boundary and cache', () => {
  // Keep attribution and all legacy entry fields (including Utage slot 7).
  // Unplayable API entries are rejected below, not filtered out of a counted page.
  test('reads the API page and keeps attribution', async () => {
    respondCatalog(JSON.stringify(rawCatalog));
    const catalog = await loadCatalog(true);
    expect(catalog).toEqual(rawCatalog);
    expect(catalog.entries[0]).toEqual(entry);
  });
  test.each([
    ['missing files', undefined],
    ['missing audio', { ...entry.files, audio: undefined }],
    ['empty audio', { ...entry.files, audio: '' }],
    ['empty maidata', { ...entry.files, maidata: '' }],
    ['blank maidata', { ...entry.files, maidata: '  ' }],
  ])('rejects %s rather than hiding it by filtering and corrupting pagination', async (_name, files) => {
    const badEntry = { ...entry, id: 'bad', files };
    for (const metadata of [
      { total: 2, matched: 2, nextOffset: null },
      { total: 3, matched: 3, nextOffset: 2 },
    ]) {
      stored.set(cacheKey, rawCatalog);
      respondCatalog(JSON.stringify({ ...rawCatalog, ...metadata, entries: [entry, badEntry] }));
      await expect(loadCatalog(true)).rejects.toThrow(/catalog.*invalid/i);
      expect(stored.get(cacheKey)).toEqual(rawCatalog);
      expect(meta.set).not.toHaveBeenCalled();
    }
  });
  // Catches losing read-through caching: an offline second call must still return its data.
  test('returns cached data offline, while force refresh reports network errors', async () => {
    respondCatalog(JSON.stringify(rawCatalog));
    await loadCatalog();
    mockHttp(async () => { throw new TypeError('offline'); });
    const catalog = await loadCatalog();
    expect(catalog.entries[0]?.id).toBe('42');
    expect(catalog.attribution).toBe('ADX catalogue — CC BY 4.0');
    expect(catalog.stale).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    await expect(loadCatalog(true)).rejects.toThrow(/offline/);
  });
  test('an older refresh cannot replace the newer cached catalogue', async () => {
    let older!: (response: Response) => void;
    let newer!: (response: Response) => void;
    let calls = 0;
    mockHttp(async () => new Promise<Response>((resolve) => {
      if (++calls === 1) older = resolve;
      else newer = resolve;
    }));
    const first = loadCatalog(true);
    const second = loadCatalog(true);
    newer(new Response(JSON.stringify({ ...rawCatalog, generatedAt: '2026-02-02' })));
    await second;
    older(new Response(JSON.stringify({ ...rawCatalog, generatedAt: '2026-01-01' })));
    await first;
    mockHttp(async () => { throw new TypeError('offline'); });
    expect((await loadCatalog()).generatedAt).toBe('2026-02-02');
  });
  test('does not mistake the old full-library cache for an API page', async () => {
    stored.set('adxdl-catalog', {
      generatedAt: 'old', attribution: 'Old attribution', source: 'old source', entries: [entry],
    } satisfies Catalog);
    respondCatalog('broken');
    await expect(loadCatalog()).rejects.toThrow(/JSON/);
    expect(meta.get).not.toHaveBeenCalledWith('adxdl-catalog');
  });
  test('storage denial does not reject a successful download', async () => {
    vi.spyOn(meta, 'get').mockRejectedValue(new Error('denied'));
    vi.spyOn(meta, 'set').mockRejectedValue(new Error('denied'));
    respondCatalog(JSON.stringify(rawCatalog));
    expect((await loadCatalog()).attribution).toBe('ADX catalogue — CC BY 4.0');
  });
  for (const [name, body, message] of [
    ['empty response', '', /catalog.*empty/i],
    ['whitespace response', ' \n\t', /catalog.*empty/i],
    ['HTML response', '<!doctype html><html><body>Error</body></html>', /catalog.*HTML/i],
    ['malformed JSON', '{bad json', /catalog.*JSON/i],
    ['wrong JSON shape', '{}', /catalog.*invalid/i],
    ['null entries', JSON.stringify({ ...rawCatalog, entries: null }), /catalog.*invalid/i],
  ] as const) {
    // Catches raw parser/TypeErrors and accidentally replacing a good cache with a fake success.
    test(`reports ${name} without replacing a good cache`, async () => {
      stored.set(cacheKey, { ...rawCatalog, generatedAt: 'old', attribution: 'Cached credit' });
      respondCatalog(body);
      await expect(loadCatalog(true)).rejects.toThrow(message);
      expect((await loadCatalog()).attribution).toBe('Cached credit');
      expect(stored.get(cacheKey)).toMatchObject({ generatedAt: 'old' });
    });
  }
  test('reports catalog HTTP status', async () => {
    respondCatalog('Unavailable', { status: 503 });
    await expect(loadCatalog(true)).rejects.toThrow(/catalog.*503/);
  });
  for (const phase of ['headers', 'body'] as const) {
    test(`times out catalog ${phase} within a minute`, async () => {
      vi.useFakeTimers();
      stall(phase, `${catalogUrl}&refresh=1`);
      const result = observe(loadCatalog(true));
      await flush();
      vi.advanceTimersByTime(60_000);
      await flush();
      expect(result.error).toMatchObject({ name: 'TimeoutError' });
      expect(String(result.error)).toMatch(/catalog.*timed out/i);
    });
  }
});
