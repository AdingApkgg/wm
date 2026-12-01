import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app';
import { CatalogStore } from '../src/catalog';

const URL = 'https://raw.githubusercontent.com/AdingApkgg/adx-dl/main/data/catalog/index.json';
function entry(id = 'song', title = 'Song') {
  return { id, title, title_en: '', artist: 'Artist', aliases: ['别名'], bpm: 120, genre: '', version: '', cabinet: 'DX',
    difficulties: [{ slot: 5, name: 'Master', level: '12', designer: 'A', notes: { total: 123, tap: 100 }, raw: 'omit' }],
    files: { maidata: 'https://example.com/maidata.txt', maidata_dx: '', audio: 'https://example.com/track.mp3', background: '', pv: '' },
    media: { entry_base_url: '', cover_url: '', cover_webp: '', cover_avif: '', audio_url: '' }, page_url: '', raw: 'omit' };
}
function catalog(entries = [entry()]) {
  return { generated_at: '2026-01-01T00:00:00Z', source: 'https://adxdls.saop.cc', attribution: 'CC BY 4.0 attribution', entries };
}
const response = (entries = [entry()], headers?: HeadersInit) => Response.json(catalog(entries), { headers });
function harness(options: ConstructorParameters<typeof CatalogStore>[0] = {}) {
  let time = 1_800_000_000_000;
  let calls = 0;
  let handler: typeof fetch = async () => response();
  const fetcher: typeof fetch = async (input, init) => {
    calls++;
    expect(String(input)).toBe(URL);
    expect(init?.redirect).toBe('error');
    return handler(input, init);
  };
  const store = new CatalogStore({ now: () => time, fetch: fetcher, ...options });
  const app = createApp(store);
  return { store, app, get calls() { return calls; }, advance(ms: number) { time += ms; }, setFetch(fn: typeof fetch) { handler = fn; } };
}
async function until(predicate: () => boolean) {
  for (let i = 0; i < 100 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 2));
  expect(predicate()).toBe(true);
}
const dirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true })));
});

describe('Hono API contract', () => {
  it('health is offline; unknown routes and methods are JSON; HEAD has no body', async () => {
    const h = harness();
    expect((await h.app.request('/api/health')).status).toBe(200);
    expect(h.calls).toBe(0);
    for (const path of ['/api/nope', '/api/catalog/song/audio', '/elsewhere']) {
      const r = await h.app.request(path);
      expect(r.status).toBe(404);
      expect((await r.json()).error.code).toBe('NOT_FOUND');
    }
    const r = await h.app.request('/api/catalog', { method: 'POST' });
    expect(r.status).toBe(405);
    expect(r.headers.get('allow')).toBe('GET, HEAD');
    expect((await r.json()).error.code).toBe('METHOD_NOT_ALLOWED');
    const head = await h.app.request('/api/catalog', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
  });

  it('projects compatible fields, filters invalid records, retains attribution and detail shape', async () => {
    const h = harness();
    h.setFetch(async () => response([entry(), { ...entry('bad'), files: { ...entry().files, audio: '' } }, { ...entry('bad2'), difficulties: null } as never]));
    const r = await h.app.request('/api/catalog');
    const body = await r.json();
    expect(body).toMatchObject({ total: 1, matched: 1, offset: 0, nextOffset: null, stale: false, attribution: 'CC BY 4.0 attribution', source: 'https://adxdls.saop.cc' });
    expect(body.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(body.entries[0]).not.toHaveProperty('raw');
    expect(body.entries[0].difficulties[0].notes).toEqual({ total: 123 });
    expect(await (await h.app.request('/api/catalog/song')).json()).toEqual(body.entries[0]);
    expect((await h.app.request('/api/catalog/missing')).status).toBe(404);
    expect(h.calls).toBe(1);
  });

  it('searches the full library with exact/prefix/contains/artist scores, aliases and stable pagination', async () => {
    const h = harness();
    const entries = Array.from({ length: 600 }, (_, i) => entry(`prefix-${i}`, `needle ${String(i).padStart(3, '0')}`));
    entries.push(entry('exact', 'needle'), { ...entry('alias', 'A'), aliases: ['needle'] }, entry('contains', 'a needle'), { ...entry('artist', 'Z'), artist: 'the needle player' });
    h.setFetch(async () => response(entries));
    const first = await (await h.app.request('/api/catalog?q=needle&limit=2')).json();
    expect(first.entries.map((e: { id: string }) => e.id)).toEqual(['alias', 'exact']);
    expect(first.matched).toBe(604);
    expect(first.nextOffset).toBe(2);
    const tail = await (await h.app.request(`/api/catalog?q=needle&offset=602&revision=${first.revision}`)).json();
    expect(tail.entries.map((e: { id: string }) => e.id)).toEqual(['contains', 'artist']);
    expect(tail.nextOffset).toBeNull();
    expect((await (await h.app.request('/api/catalog?limit=1')).json()).entries[0].id).toBe('prefix-0');
    expect((await (await h.app.request('/api/catalog?offset=999999')).json()).entries).toEqual([]);
  });

  it('resolves a source-site chart number to the one entry whose id carries it', async () => {
    const h = harness();
    h.setFetch(async () => response([
      { ...entry('100022-in-chaos', 'Chaos'), page_url: 'https://adxdls.saop.cc/charts/100022' },
      { ...entry('1000220-other', 'Other'), page_url: 'https://adxdls.saop.cc/charts/1000220' },
      { ...entry('11242', 'Plain'), page_url: 'https://adxdls.saop.cc/charts/11242' },
      { ...entry('11242-extra', 'Extra'), page_url: 'https://adxdls.saop.cc/charts/112420' },
    ]));
    expect((await (await h.app.request('/api/catalog/100022')).json()).id).toBe('100022-in-chaos');
    expect((await (await h.app.request('/api/catalog/11242')).json()).id).toBe('11242');
    expect((await (await h.app.request('/api/catalog/112')).status)).toBe(404);
    expect((await (await h.app.request('/api/catalog/999')).status)).toBe(404);
    expect((await (await h.app.request('/api/catalog/100022')).status)).toBe(200);
  });

  it('refuses a chart number two entries claim', async () => {
    const h = harness();
    h.setFetch(async () => response([entry('777-alpha'), entry('777-beta')]));
    expect((await h.app.request('/api/catalog/777')).status).toBe(404);
    expect((await (await h.app.request('/api/catalog/777-alpha')).json()).id).toBe('777-alpha');
  });

  it('rejects invalid queries/IDs before fetching, and stale revisions before conditional 304', async () => {
    const h = harness();
    for (const query of ['limit=0', 'limit=61', 'limit=1.5', 'limit=1e1', 'offset=-1', 'offset=1000001', 'offset=NaN', 'refresh=true', `q=${'a'.repeat(129)}`, 'limit=1&limit=2', 'url=https://evil.test', 'revision=']) {
      expect((await h.app.request(`/api/catalog?${query}`)).status, query).toBe(400);
    }
    for (const id of ['%2F', '%ZZ', '%E4%B8%AD', 'a'.repeat(257)]) expect((await h.app.request(`/api/catalog/${id}`)).status).toBe(400);
    expect(h.calls).toBe(0);
    const r = await h.app.request('/api/catalog');
    expect((await h.app.request('/api/catalog?revision=wrong', { headers: { 'If-None-Match': r.headers.get('etag')! } })).status).toBe(409);
    const cached = await h.app.request('/api/catalog', { headers: { 'If-None-Match': `"other", W/${r.headers.get('etag')}` } });
    expect(cached.status).toBe(304);
    expect(await cached.text()).toBe('');
  });
});

describe('shared cache and upstream protection', () => {
  it('coalesces concurrent cold/forced requests; honors TTL, background stale refresh and cooldown', async () => {
    const h = harness();
    let release!: (r: Response) => void;
    h.setFetch(() => new Promise(resolve => { release = resolve; }));
    const pending = Array.from({ length: 20 }, () => h.app.request('/api/catalog?refresh=1'));
    await until(() => h.calls === 1);
    release(response());
    expect((await Promise.all(pending)).every(r => r.status === 200)).toBe(true);
    await h.app.request('/api/catalog?refresh=1');
    expect(h.calls).toBe(1);
    h.advance(300_001);
    let refreshed = false;
    h.setFetch(() => new Promise(resolve => { release = r => { refreshed = true; resolve(r); }; }));
    const stale = await h.app.request('/api/catalog');
    expect((await stale.json()).stale).toBe(true);
    expect(refreshed).toBe(false);
    const force = h.app.request('/api/catalog?refresh=1');
    await until(() => h.calls === 2);
    release(response([entry('new')]));
    expect((await (await force).json()).entries[0].id).toBe('new');
    expect(h.calls).toBe(2);
  });

  it('sends validators, handles 304 without reading its body, and refresh cannot be bypassed by client ETag', async () => {
    const h = harness();
    h.setFetch(async () => response([entry()], { etag: '"upstream"', 'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT' }));
    const initial = await h.app.request('/api/catalog');
    const rev = (await initial.json()).revision;
    h.advance(300_001);
    h.setFetch(async (_url, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('if-none-match')).toBe('"upstream"');
      expect(headers.get('if-modified-since')).toBe('Wed, 01 Jan 2025 00:00:00 GMT');
      return new Response(null, { status: 304 });
    });
    const r = await h.app.request('/api/catalog?refresh=1', { headers: { 'If-None-Match': initial.headers.get('etag')! } });
    expect(h.calls).toBe(2);
    expect(r.headers.get('cache-control')).toBe('no-store');
    if (r.status === 200) expect(await r.json()).toMatchObject({ revision: rev, stale: false });
    else expect(r.status).toBe(304);
    expect((await (await h.app.request('/api/catalog')).json()).stale).toBe(false);
  });

  it('bad refreshes never poison good data, errors obey cooldown and maximum stale', async () => {
    const h = harness();
    const first = await (await h.app.request('/api/catalog')).json();
    for (const bad of [new Response('<html>bad</html>'), new Response('{'), response([]), Response.json({ ...catalog(), attribution: '' }), new Response('bad', { status: 502 })]) {
      h.advance(300_001);
      h.setFetch(async () => bad);
      const r = await h.app.request('/api/catalog?refresh=1');
      expect(await r.json()).toMatchObject({ revision: first.revision, stale: true, total: 1 });
      expect(r.headers.get('cache-control')).toBe('no-store');
      const calls = h.calls;
      await h.app.request('/api/catalog?refresh=1');
      expect(h.calls).toBe(calls);
    }
    h.advance(86_400_001);
    expect((await h.app.request('/api/catalog?refresh=1')).status).toBe(503);
  });

  it('does not renew a snapshot from unsolicited 304 without any stored validator', async () => {
    const h = harness();
    const good = await (await h.app.request('/api/catalog')).json();
    h.advance(300_001);
    h.setFetch(async () => new Response(null, { status: 304 }));
    expect(await (await h.app.request('/api/catalog?refresh=1')).json()).toMatchObject({ revision: good.revision, stale: true });
  });

  it('force failure on fresh data is honestly stale, changes ETag, and enforces the minimum cooldown', async () => {
    const h = harness({ refreshCooldownMs: 1 });
    const first = await h.app.request('/api/catalog');
    h.advance(30_001);
    h.setFetch(async () => { throw new Error('offline'); });
    const failed = await h.app.request('/api/catalog?refresh=1', { headers: { 'If-None-Match': first.headers.get('etag')! } });
    expect(failed.status).toBe(200);
    expect((await failed.json()).stale).toBe(true);
    expect(failed.headers.get('etag')).not.toBe(first.headers.get('etag'));
    h.advance(29_999);
    await h.app.request('/api/catalog?refresh=1');
    expect(h.calls).toBe(2);
    h.advance(2);
    h.setFetch(async () => response([entry('recovered')]));
    expect(await (await h.app.request('/api/catalog?refresh=1')).json()).toMatchObject({ stale: false, entries: [{ id: 'recovered' }] });
    expect(h.calls).toBe(3);
  });

  it('a cold 304 is not a usable directory; a timed-out refresh preserves the prior snapshot', async () => {
    const h = harness({ timeoutMs: 20 });
    h.setFetch(async () => new Response(null, { status: 304 }));
    expect((await h.app.request('/api/catalog')).status).toBe(503);
    h.advance(30_001);
    h.setFetch(async () => response());
    const good = await (await h.app.request('/api/catalog')).json();
    h.advance(300_001);
    h.setFetch(async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{')); } })));
    const r = await h.app.request('/api/catalog?refresh=1');
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ revision: good.revision, stale: true });
  });

  it('cold errors are readable JSON and retried only after cooldown', async () => {
    const h = harness();
    h.setFetch(async () => { throw new Error('secret network failure'); });
    const r = await h.app.request('/api/catalog');
    expect(r.status).toBe(503);
    expect((await r.json()).error).toMatchObject({ code: 'CATALOG_UNAVAILABLE', message: expect.any(String) });
    expect(r.headers.get('cache-control')).toBe('no-store');
    await h.app.request('/api/catalog?refresh=1');
    expect(h.calls).toBe(1);
    h.advance(30_001);
    await h.app.request('/api/catalog');
    expect(h.calls).toBe(2);
  });

  it('enforces a real deadline through stalled fetch AND body consumption', async () => {
    for (const body of [false, true]) {
      const h = harness({ timeoutMs: 30 });
      let signal: AbortSignal | undefined;
      h.setFetch(async (_url, init) => {
        signal = init?.signal ?? undefined;
        if (!body) return new Promise(() => {});
        return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{')); } }));
      });
      const r = await h.app.request('/api/catalog');
      expect(r.status).toBe(504);
      expect((await r.json()).error.code).toBe('CATALOG_TIMEOUT');
      expect(signal?.aborted).toBe(true);
    }
  });

  it.each([false, true])('rejects synchronous processing over the monotonic deadline without publishing it (warm=%s)', async warm => {
    const dir = await mkdtemp(join(tmpdir(), 'wmai-api-')); dirs.push(dir);
    const cacheFile = join(dir, 'catalog.json');
    const h = harness({ cacheFile });
    const good = warm ? await (await h.app.request('/api/catalog')).json() : undefined;
    const disk = warm ? await readFile(cacheFile, 'utf8') : undefined;
    if (warm) h.advance(30_001);
    const upstream = response([entry('late', 'Late')]);
    const upstreamText = await upstream.clone().text();
    let signal: AbortSignal | undefined;
    h.setFetch(async (_url, init) => {
      signal = init?.signal ?? undefined;
      return upstream;
    });
    // Observe real decoding/parsing/normalization/digest, without replacing any JSON behavior.
    const parse = vi.spyOn(JSON, 'parse');
    const stringify = vi.spyOn(JSON, 'stringify');
    // Request starts at 1000; reads stay at 10999; real catalog serialization for the digest
    // marks synchronous processing past 11000. Independent of the number of read checkpoints.
    // Only the monotonic clock jumps: no fake timers, CPU burn, fake Response or fake parser.
    const monotonic = vi.spyOn(performance, 'now').mockImplementation(() =>
      stringify.mock.calls.some(([value]) => value?.generatedAt === catalog().generated_at && value?.entries?.[0]?.id === 'late')
        ? 11_001 : 10_999,
    ).mockReturnValueOnce(1_000);
    const r = await h.app.request('/api/catalog?refresh=1');
    expect(parse).toHaveBeenCalledWith(upstreamText);
    expect(stringify).toHaveBeenCalledWith(expect.objectContaining({
      generatedAt: catalog().generated_at,
      entries: [expect.objectContaining({ id: 'late', difficulties: [expect.objectContaining({ notes: { total: 123 } })] })],
    }));
    if (warm) {
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ revision: good.revision, stale: true, entries: [{ id: 'song' }] });
      expect(await readFile(cacheFile, 'utf8')).toBe(disk);
    } else {
      expect(r.status).toBe(504);
      expect((await r.json()).error.code).toBe('CATALOG_TIMEOUT');
      await expect(readFile(cacheFile)).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(monotonic.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(signal?.aborted).toBe(true);
  });

  it.each([false, true])('stops immediately resolved empty chunks at the deadline and cancels without saving (warm=%s)', async warm => {
    const dir = await mkdtemp(join(tmpdir(), 'wmai-api-')); dirs.push(dir);
    const cacheFile = join(dir, 'catalog.json');
    const h = harness({ cacheFile, timeoutMs: 20 });
    const good = warm ? await (await h.app.request('/api/catalog')).json() : undefined;
    const disk = warm ? await readFile(cacheFile, 'utf8') : undefined;
    if (warm) h.advance(30_001);
    let elapsed = 1_000;
    let pulls = 0;
    let canceled = false;
    let signal: AbortSignal | undefined;
    // Finite fixture fence makes the unfixed RED terminate. It is NOT a production chunk limit.
    const fixtureFence = 64;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++;
        elapsed += 5;
        controller.enqueue(new Uint8Array(0));
        if (pulls === fixtureFence) controller.close();
      },
      cancel() { canceled = true; },
    }, { highWaterMark: 0 });
    const upstream = new Response(stream);
    h.setFetch(async (_url, init) => {
      signal = init?.signal ?? undefined;
      return upstream;
    });
    // Real timers stay enabled. Each immediately fulfilled pull advances only monotonic time;
    // the read microtasks don't yield to the timer, and no busy wait or parser/result mock is used.
    vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
    const r = await h.app.request('/api/catalog?refresh=1');
    if (warm) {
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ revision: good.revision, stale: true, entries: [{ id: 'song' }] });
      expect(await readFile(cacheFile, 'utf8')).toBe(disk);
    } else {
      expect(r.status).toBe(504);
      expect((await r.json()).error.code).toBe('CATALOG_TIMEOUT');
      await expect(readFile(cacheFile)).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(signal?.aborted).toBe(true);
    expect(canceled).toBe(true);
    expect(pulls).toBeLessThan(fixtureFence);
    expect(elapsed).toBeLessThanOrEqual(1_020);
  });

  it('accepts many empty chunks followed by valid JSON while still within the time budget', async () => {
    const h = harness({ timeoutMs: 20 });
    const bytes = new TextEncoder().encode(JSON.stringify(catalog()));
    let elapsed = 1_000;
    let pulls = 0;
    const emptyChunks = 1_024;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        elapsed += 0.01;
        pulls++;
        if (pulls <= emptyChunks) controller.enqueue(new Uint8Array(0));
        else if (pulls === emptyChunks + 1) controller.enqueue(bytes);
        else controller.close();
      },
    }, { highWaterMark: 0 });
    h.setFetch(async () => new Response(stream));
    vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
    const r = await h.app.request('/api/catalog');
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ stale: false, entries: [{ id: 'song' }] });
    expect(pulls).toBe(emptyChunks + 2);
  });

  it('limits actual streamed bytes as well as declared length; cancels overflow', async () => {
    const h = harness();
    let canceled = false;
    h.setFetch(async () => new Response(new ReadableStream({
      pull(c) { c.enqueue(new Uint8Array(1024 * 1024)); }, cancel() { canceled = true; },
    })));
    expect((await h.app.request('/api/catalog')).status).toBe(503);
    expect(canceled).toBe(true);
    h.advance(30_001);
    h.setFetch(async () => new Response('{}', { headers: { 'content-length': String(16 * 1024 * 1024 + 1) } }));
    expect((await h.app.request('/api/catalog')).status).toBe(503);
  });
});

describe('real disk snapshot', () => {
  it('atomically persists sanitized data; restarts offline with stale data; rejects corrupted/future/expired files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wmai-api-')); dirs.push(dir);
    const cacheFile = join(dir, 'nested', 'catalog.json');
    const h = harness({ cacheFile });
    const original = await (await h.app.request('/api/catalog')).json();
    const disk = await readFile(cacheFile, 'utf8');
    expect(disk).not.toContain('"raw"');
    expect(await readdir(join(dir, 'nested'))).toEqual(['catalog.json']);
    const restart = harness({ cacheFile });
    restart.advance(300_001);
    restart.setFetch(async () => { throw new Error('offline'); });
    expect(await (await restart.app.request('/api/catalog?refresh=1')).json()).toMatchObject({ revision: original.revision, stale: true });
    for (const contents of ['not json', disk.replace('Song', 'Tampered'), JSON.stringify({ ...JSON.parse(disk), validatedAt: 9e15 }), JSON.stringify({ ...JSON.parse(disk), validatedAt: 1 })]) {
      await writeFile(cacheFile, contents);
      const bad = harness({ cacheFile });
      bad.setFetch(async () => { throw new Error('offline'); });
      expect((await bad.app.request('/api/catalog')).status).toBe(503);
    }
  });

  it('persists validators and atomically advances validation time after restart and a 304', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wmai-api-')); dirs.push(dir);
    const cacheFile = join(dir, 'catalog.json');
    const h = harness({ cacheFile });
    h.setFetch(async () => response([entry()], { etag: '"disk-etag"' }));
    const good = await (await h.app.request('/api/catalog')).json();
    const firstDisk = JSON.parse(await readFile(cacheFile, 'utf8'));
    const restart = harness({ cacheFile });
    restart.advance(300_001);
    restart.setFetch(async (_url, init) => {
      expect(new Headers(init?.headers).get('if-none-match')).toBe('"disk-etag"');
      return new Response(null, { status: 304 });
    });
    expect(await (await restart.app.request('/api/catalog?refresh=1')).json()).toMatchObject({ revision: good.revision, stale: false });
    expect(JSON.parse(await readFile(cacheFile, 'utf8')).validatedAt).toBe(firstDisk.validatedAt + 300_001);
    expect(await readdir(dir)).toEqual(['catalog.json']);
  });

  it('disk write failure cannot discard a valid live result', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wmai-api-')); dirs.push(dir);
    const h = harness({ cacheFile: dir });
    expect((await h.app.request('/api/catalog')).status).toBe(200);
    expect((await h.app.request('/api/catalog')).status).toBe(200);
    expect(h.calls).toBe(1);
  });
});
