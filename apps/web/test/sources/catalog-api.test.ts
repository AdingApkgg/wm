import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { meta } from '../../src/storage';
import {
  CatalogRequestError, coverUrl, entryLevels, fetchCatalogEntry, fetchEntrySong, loadCatalog,
  type CatalogEntry,
} from '../../src/sources/catalog';

const entry: CatalogEntry = {
  id: '42', title: 'Test', title_en: '', artist: 'Artist', aliases: ['alias'], bpm: 120,
  genre: '', version: '', cabinet: 'DX',
  difficulties: [{ slot: 7, name: 'Utage', level: '14+?', designer: 'designer', notes: { total: 42 } }],
  files: { maidata: 'https://remote.example/maidata.txt', maidata_dx: '', audio: 'https://remote.example/audio.mp3', background: 'https://remote.example/bg.jpg', pv: '' },
  media: { entry_base_url: 'https://remote.example/', cover_url: 'https://remote.example/cover.jpg', cover_webp: 'https://remote.example/cover.webp', cover_avif: 'https://remote.example/cover.avif', audio_url: 'https://remote.example/other.mp3' },
  page_url: 'https://remote.example/42',
};
const page = {
  generatedAt: '2026-01-01', attribution: 'CC BY 4.0', source: 'ADX', entries: [entry],
  total: 1, matched: 1, offset: 0, nextOffset: null, revision: 'r1', stale: false,
};
const cacheKey = 'adxdl-catalog-page-v2';
let stored: Map<string, unknown>;
beforeEach(() => {
  stored = new Map();
  vi.spyOn(meta, 'get').mockImplementation(async <T>(key: string) => stored.get(key) as T | undefined);
  vi.spyOn(meta, 'set').mockImplementation(async (key, value) => { stored.set(key, value); });
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
function json(value: unknown, status = 200) {
  // Deliberately wrong MIME: content, not the header, determines validity.
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'text/html' } });
}
function http(value: unknown = page) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json(value));
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
async function flush() { for (let i = 0; i < 30; i++) await Promise.resolve(); }
function observe<T>(promise: Promise<T>) {
  const result: { value?: T; error?: unknown } = {};
  void promise.then(value => { result.value = value; }, error => { result.error = error; });
  return result;
}
function urlAt(index = 0) {
  return new URL(String(vi.mocked(fetch).mock.calls[index]![0]), 'https://same-origin.example');
}

describe('same-origin paginated catalog API', () => {
  test('network first, even with a valid stored page; default URL and remote fields stay intact', async () => {
    stored.set(cacheKey, { ...page, revision: 'old' });
    http();
    expect(await loadCatalog()).toEqual(page);
    expect(urlAt().origin).toBe('https://same-origin.example');
    expect(urlAt().pathname).toBe('/api/catalog');
    expect([...urlAt().searchParams]).toEqual([['q', ''], ['offset', '0'], ['limit', '60']]);
    expect(meta.set).toHaveBeenCalledWith(cacheKey, page);
    expect(coverUrl(entry)).toBe(entry.media.cover_avif);
    expect(entryLevels(entry)).toBe('14+?');
  });
  test('search/pagination/revision/refresh use URLSearchParams without losing special characters', async () => {
    http({ ...page, total: 200, matched: 62, offset: 60, nextOffset: 61 });
    await loadCatalog(true, { query: '初音 & +/?', offset: 60, revision: 'r/+ &?' });
    expect(urlAt().pathname).toBe('/api/catalog');
    expect(Object.fromEntries(urlAt().searchParams)).toEqual({
      q: '初音 & +/?', offset: '60', limit: '60', revision: 'r/+ &?', refresh: '1',
    });
    expect(meta.set).not.toHaveBeenCalled();
    expect(meta.get).not.toHaveBeenCalled();
  });
  test('empty revision is omitted and empty result is a valid cacheable page', async () => {
    const empty = { ...page, total: 0, matched: 0, entries: [] };
    http(empty);
    expect(await loadCatalog(false, { revision: '' })).toEqual(empty);
    expect(urlAt().searchParams.has('revision')).toBe(false);
    expect(stored.get(cacheKey)).toEqual(empty);
  });
  test('rejects a response for the wrong page instead of caching it as the default page', async () => {
    http({ ...page, total: 61, matched: 61, offset: 60 });
    await expect(loadCatalog(true)).rejects.toThrow(/catalog.*invalid/i);
    expect(meta.set).not.toHaveBeenCalled();
  });
  test('only requests JSON and the selected maidata, never audio or cover', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url = String(input);
      if (url.startsWith('/api/catalog?')) return json(page);
      if (url === '/api/catalog/42') return json(entry);
      if (url === entry.files.maidata) return new Response('&title=Test\n&inote_7=(120){4}1,E');
      throw new Error(`Unwanted download: ${url}`);
    });
    await loadCatalog();
    const selected = await fetchCatalogEntry('42');
    expect(selected).toEqual(entry);
    const song = await fetchEntrySong(selected!);
    expect(song.trackUrl).toBe(entry.files.audio);
    expect(song.bgUrl).toBe(entry.media.cover_webp);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  test.each([
    ['total absent', { total: undefined }], ['negative total', { total: -1 }],
    ['fractional total', { total: 1.2 }], ['unsafe total', { total: Number.MAX_SAFE_INTEGER + 1 }],
    ['matched absent', { matched: undefined }], ['matched exceeds total', { matched: 2 }],
    ['offset absent', { offset: undefined }], ['offset string', { offset: '0' }],
    ['negative offset', { offset: -1 }], ['nextOffset absent', { nextOffset: undefined }],
    ['nextOffset string', { nextOffset: '60' }], ['nextOffset backwards', { nextOffset: 0 }],
    ['nextOffset past matched', { nextOffset: 60 }],
    ['revision absent', { revision: undefined }], ['empty revision', { revision: '' }],
    ['stale absent', { stale: undefined }], ['stale string', { stale: 'false' }],
    ['generatedAt absent', { generatedAt: undefined }], ['attribution absent', { attribution: undefined }],
    ['source absent', { source: undefined }], ['entries wrong', { entries: {} }],
  ])('rejects invalid HTTP metadata: %s', async (_name, patch) => {
    http({ ...page, ...patch });
    await expect(loadCatalog(true)).rejects.toThrow(/catalog.*invalid/i);
    expect(meta.set).not.toHaveBeenCalled();
  });
  test.each([
    ['false last page', { total: 2, matched: 2, nextOffset: null }],
    ['false empty last page', { entries: [], nextOffset: null }],
    ['unnecessary next page at matched', { nextOffset: 1 }],
  ])('rejects inconsistent pagination: %s', async (_name, patch) => {
    http({ ...page, ...patch });
    await expect(loadCatalog(true)).rejects.toThrow(/catalog.*invalid/i);
    expect(meta.set).not.toHaveBeenCalled();
  });
  test.each([1, 2])('allows an empty page at/past matched (offset %i)', async offset => {
    const empty = { ...page, entries: [], offset };
    http(empty);
    expect(await loadCatalog(false, { offset })).toEqual(empty);
    expect(meta.set).not.toHaveBeenCalled();
  });
  test('accepts 60 entries with a real next page but rejects 61', async () => {
    const entries = Array.from({ length: 60 }, (_, i) => ({ ...entry, id: String(i) }));
    const full = { ...page, entries, total: 61, matched: 61, nextOffset: 60 };
    http(full);
    expect(await loadCatalog(true)).toEqual(full);
    const priorWrites = vi.mocked(meta.set).mock.calls.length;
    vi.mocked(fetch).mockImplementation(async () => json({ ...full, entries: [...entries, { ...entry, id: '60' }], nextOffset: null }));
    await expect(loadCatalog(true)).rejects.toThrow(/catalog.*invalid/i);
    expect(meta.set).toHaveBeenCalledTimes(priorWrites);
    expect(stored.get(cacheKey)).toEqual(full);
  });
  test('accepts server stale metadata but never replaces a good offline page with it', async () => {
    stored.set(cacheKey, page);
    http({ ...page, revision: 'stale', stale: true });
    expect((await loadCatalog()).stale).toBe(true);
    expect(stored.get(cacheKey)).toEqual(page);
  });
  test('409 exposes code/status and cannot be hidden by offline fallback', async () => {
    stored.set(cacheKey, page);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({
      error: { code: 'CATALOG_CHANGED', message: '目录已更新，请重新搜索' },
    }, 409));
    const result = await loadCatalog(false, { revision: 'old' }).catch(error => error);
    expect(result).toBeInstanceOf(CatalogRequestError);
    expect(result).toMatchObject({ status: 409, code: 'CATALOG_CHANGED' });
    expect(result.message).toMatch(/目录已更新/);
  });
  test('other structured errors keep the HTTP status and server message', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ error: { code: 'UPSTREAM_DOWN', message: 'Try later' } }, 503));
    await expect(loadCatalog(true)).rejects.toMatchObject({ status: 503, code: 'UPSTREAM_DOWN', message: expect.stringMatching(/503.*Try later/) });
  });
});

describe('offline page cache and concurrency', () => {
  test.each([{ query: 'Test' }, { offset: 60 }])('never substitutes the default offline page for %j', async options => {
    stored.set(cacheKey, page);
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    await expect(loadCatalog(false, options)).rejects.toThrow(/offline/);
    expect(meta.get).not.toHaveBeenCalled();
  });
  test('does not treat an invalid new-key cache as a valid API page', async () => {
    stored.set(cacheKey, { ...page, revision: undefined });
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    await expect(loadCatalog()).rejects.toThrow(/offline/);
  });
  test('rejects an offline cache with a false last page instead of returning truncated data', async () => {
    stored.set(cacheKey, { ...page, total: 2, matched: 2 });
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    await expect(loadCatalog()).rejects.toThrow(/offline/);
  });
  test('force failure is explicit even with valid cached data', async () => {
    stored.set(cacheKey, page);
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    await expect(loadCatalog(true)).rejects.toThrow(/offline/);
    expect(meta.get).not.toHaveBeenCalled();
  });
  test('late response cannot overwrite a newer page', async () => {
    const older = deferred<Response>();
    const newer = deferred<Response>();
    vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const first = loadCatalog();
    const second = loadCatalog();
    newer.resolve(json({ ...page, revision: 'new' }));
    await second;
    older.resolve(json(page));
    await first;
    expect(stored.get(cacheKey)).toMatchObject({ revision: 'new' });
  });
  test('a slow old storage write cannot finish after and overwrite the newest write', async () => {
    const write = deferred<void>();
    let calls = 0;
    vi.mocked(meta.set).mockImplementation(async (key, value) => {
      if (++calls === 1) await write.promise;
      stored.set(key, value);
    });
    http();
    const first = loadCatalog();
    await flush();
    expect(meta.set).toHaveBeenCalledTimes(1);
    vi.mocked(fetch).mockImplementation(async () => json({ ...page, revision: 'new' }));
    const second = loadCatalog();
    await flush();
    write.resolve();
    await Promise.all([first, second]);
    expect(stored.get(cacheKey)).toMatchObject({ revision: 'new' });
  });
  test('abort during a pending cache read rejects promptly and never returns fallback', async () => {
    const read = deferred<typeof page>();
    vi.mocked(meta.get).mockImplementation(() => read.promise);
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    const controller = new AbortController();
    const result = observe(loadCatalog(false, { signal: controller.signal }));
    await flush();
    expect(meta.get).toHaveBeenCalled();
    controller.abort();
    await flush();
    expect(result.error).toMatchObject({ name: 'AbortError' });
    read.resolve(page);
    await flush();
    expect(result.value).toBeUndefined();
    expect(meta.set).not.toHaveBeenCalled();
  });
  test('an aborted write waiting behind storage is skipped rather than overwriting the cache', async () => {
    const write = deferred<void>();
    let calls = 0;
    vi.mocked(meta.set).mockImplementation(async (key, value) => {
      if (++calls === 1) await write.promise;
      stored.set(key, value);
    });
    http();
    const first = loadCatalog();
    await flush();
    vi.mocked(fetch).mockImplementation(async () => json({ ...page, revision: 'aborted' }));
    const controller = new AbortController();
    const result = observe(loadCatalog(false, { signal: controller.signal }));
    await flush();
    controller.abort();
    write.resolve();
    await first;
    await flush();
    expect(result.error).toMatchObject({ name: 'AbortError' });
    expect(meta.set).toHaveBeenCalledTimes(1);
    expect(stored.get(cacheKey)).toMatchObject({ revision: 'r1' });
  });
  test('abort cannot roll back an already-started write, but a newer write wins finally', async () => {
    const write = deferred<void>();
    const commits: unknown[] = [];
    vi.mocked(meta.set).mockImplementation(async (key, value) => {
      if (vi.mocked(meta.set).mock.calls.length === 1) await write.promise;
      stored.set(key, value);
      commits.push(value);
    });
    http();
    const controller = new AbortController();
    const first = observe(loadCatalog(false, { signal: controller.signal }));
    await flush();
    expect(meta.set).toHaveBeenCalledTimes(1);
    controller.abort();
    await flush();
    expect(first.error).toMatchObject({ name: 'AbortError' });
    vi.mocked(fetch).mockImplementation(async () => json({ ...page, revision: 'new' }));
    const second = loadCatalog();
    await flush();
    expect(meta.set).toHaveBeenCalledTimes(1);
    write.resolve();
    await second;
    expect(commits).toEqual([page, { ...page, revision: 'new' }]);
    expect(stored.get(cacheKey)).toMatchObject({ revision: 'new' });
    expect(first.value).toBeUndefined();
  });
  test('a denied offline read preserves the network error', async () => {
    vi.mocked(meta.get).mockRejectedValue(new Error('denied'));
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    await expect(loadCatalog()).rejects.toThrow(/offline/);
  });
});

describe('detail and cancellation through full body/parse', () => {
  test('encodes the entire id as one path segment', async () => {
    const encodedEntry = { ...entry, id: '曲/目 ?#%' };
    http(encodedEntry);
    expect(await fetchCatalogEntry(encodedEntry.id)).toEqual(encodedEntry);
    expect(String(vi.mocked(fetch).mock.calls[0]![0])).toBe(`/api/catalog/${encodeURIComponent('曲/目 ?#%')}`);
    expect(meta.get).not.toHaveBeenCalled();
    expect(meta.set).not.toHaveBeenCalled();
  });
  test.each(['another-song', '42/', '42%2F'])('rejects a valid detail for the wrong song id %s', async id => {
    http({ ...entry, id });
    await expect(fetchCatalogEntry('42')).rejects.toThrow(/catalog.*(invalid|mismatch|id)/i);
    expect(meta.set).not.toHaveBeenCalled();
  });
  test('accepts a bare chart number that the id merely starts with', async () => {
    // The route resolves `/charts/42` style numbers, so the answer legitimately carries a longer id.
    http({ ...entry, id: '42-in-chaos' });
    expect(await fetchCatalogEntry('42')).toMatchObject({ id: '42-in-chaos' });
  });
  test.each(['4x2', '421', 'other-42'])('still rejects a bare number against the unrelated id %s', async id => {
    http({ ...entry, id });
    await expect(fetchCatalogEntry('42')).rejects.toThrow(/catalog.*(invalid|mismatch|id)/i);
  });
  test('404 returns null and other failures remain readable', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ error: { code: 'NOT_FOUND', message: 'No song' } }, 404));
    expect(await fetchCatalogEntry('missing')).toBeNull();
    vi.mocked(fetch).mockImplementation(async () => json({ error: { code: 'UPSTREAM_DOWN', message: 'Service unavailable' } }, 502));
    await expect(fetchCatalogEntry('42')).rejects.toMatchObject({ status: 502, message: expect.stringMatching(/502.*Service unavailable/) });
  });
  test.each(['<html><body>Login</body></html>', '{}', 'null', '{broken', ''])('rejects invalid detail body %j', async body => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body));
    await expect(fetchCatalogEntry('42')).rejects.toThrow(/catalog.*(invalid|HTML|empty)/i);
  });
  for (const kind of ['page', 'detail'] as const) {
    const request = (signal?: AbortSignal) => kind === 'page'
      ? loadCatalog(false, { signal }) : fetchCatalogEntry('42', signal);
    test(`${kind}: pre-aborted signal does not start HTTP or touch cache`, async () => {
      http(kind === 'page' ? page : entry);
      const controller = new AbortController();
      controller.abort();
      await expect(request(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
      expect(fetch).not.toHaveBeenCalled();
      expect(meta.get).not.toHaveBeenCalled();
      expect(meta.set).not.toHaveBeenCalled();
    });
    for (const phase of ['headers', 'body'] as const) {
      for (const timeout of [false, true]) {
        test(`${kind}: ${timeout ? 'deadline' : 'cancel'} during ${phase}, even if transport ignores abort`, async () => {
          vi.useFakeTimers();
          stored.set(cacheKey, page);
          vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
            if (phase === 'headers') return new Promise<Response>(() => {});
            return new Response(new ReadableStream({ start() { /* never closes */ } }));
          });
          const controller = new AbortController();
          const result = observe<unknown>(request(controller.signal));
          await flush();
          if (timeout) await vi.advanceTimersByTimeAsync(15_000);
          else controller.abort();
          await flush();
          // Ordinary timeouts may use the default offline page; explicit cancellation may not.
          if (timeout && kind === 'page') expect(result.value).toMatchObject({ stale: true });
          else expect(result.error).toMatchObject({ name: timeout ? 'TimeoutError' : 'AbortError' });
          expect(meta.set).not.toHaveBeenCalled();
        });
      }
    }
    test(`${kind}: abort as body finishes prevents parse success and caching`, async () => {
      const controller = new AbortController();
      const response = json(kind === 'page' ? page : entry);
      const text = response.text.bind(response);
      response.text = async () => { const value = await text(); controller.abort(); return value; };
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
      await expect(request(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
      expect(meta.set).not.toHaveBeenCalled();
    });
    test(`${kind}: synchronous parsing cannot escape the full 15s deadline`, async () => {
      vi.useFakeTimers();
      http(kind === 'page' ? page : entry);
      const parse = JSON.parse;
      vi.spyOn(JSON, 'parse').mockImplementation((...args: Parameters<typeof JSON.parse>) => {
        const value: unknown = parse(...args);
        vi.setSystemTime(Date.now() + 15_001);
        return value;
      });
      await expect(request()).rejects.toMatchObject({ name: 'TimeoutError' });
      expect(meta.set).not.toHaveBeenCalled();
    });
  }
  test('one consumer cancellation cannot cancel another request', async () => {
    const bodies = [deferred<Response>(), deferred<Response>()];
    vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(bodies[0]!.promise).mockReturnValueOnce(bodies[1]!.promise);
    const controller = new AbortController();
    const first = observe(loadCatalog(false, { signal: controller.signal }));
    const second = loadCatalog();
    controller.abort();
    bodies[1]!.resolve(json(page));
    expect(await second).toEqual(page);
    await flush();
    expect(first.error).toMatchObject({ name: 'AbortError' });
    bodies[0]!.resolve(json({ ...page, revision: 'late-aborted' }));
    await flush();
    expect(stored.get(cacheKey)).toMatchObject({ revision: 'r1' });
  });
});
