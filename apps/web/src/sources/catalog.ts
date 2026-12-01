/**
 * The ADX 谱面资源 online catalogue (https://adxdls.saop.cc, source at AdingApkgg/adx-dl).
 *
 * The site builds its `.adx` packages in the browser from three loose files, and every one of them
 * is served with permissive CORS — so rdx skips packaging entirely and reads `maidata.txt` directly,
 * streaming the audio and artwork from their own URLs.
 *
 * Catalogue data is CC BY 4.0: keep `attribution` visible wherever the list is shown.
 */
import type { AdxSong } from './adx';
import { meta } from '../storage';

/** Only the default API page is persisted; never reuse the old full-library cache. */
const CACHE_KEY = 'adxdl-catalog-page-v2';
const PAGE_SIZE = 60;
const REQUEST_TIMEOUT_MS = 15_000;
let catalogRequest = 0;
let cacheWrites: Promise<void> = Promise.resolve();

/** Cancellation must also work if storage or a transport ignores the signal. */
function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(value => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) reject(signal.reason);
      else resolve(value);
    }, error => {
      signal.removeEventListener('abort', abort);
      reject(signal.aborted ? signal.reason : error);
    });
    if (signal.aborted) abort();
  });
}

/** One deadline covers headers, the complete body and synchronous JSON parsing/validation. */
async function request<T>(
  url: string, label: string, signal: AbortSignal | undefined,
  decode: (response: Response, text: string) => T,
): Promise<T> {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(signal!.reason);
  signal?.addEventListener('abort', abort, { once: true });
  const deadline = Date.now() + REQUEST_TIMEOUT_MS;
  const timeout = () => controller.abort(new DOMException(`${label}: request timed out`, 'TimeoutError'));
  const timer = setTimeout(timeout, REQUEST_TIMEOUT_MS);
  const check = () => {
    // Timers cannot fire during synchronous parsing, so also check the clock afterwards.
    if (!controller.signal.aborted && Date.now() >= deadline) timeout();
    controller.signal.throwIfAborted();
  };
  try {
    const res = await abortable(fetch(url, { signal: controller.signal }), controller.signal);
    check();
    const text = await abortable(res.text(), controller.signal);
    check();
    const value = decode(res, text);
    check();
    return value;
  } catch (error) {
    // Fetch implementations may turn a custom abort reason into a generic AbortError.
    check();
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function checkText(text: string, label: string): void {
  if (!text.trim()) throw new Error(`${label}: empty response`);
  // Sniff the document, not the MIME type: some hosts mislabel legitimate chart text/JSON.
  const start = text.trimStart().replace(/^(?:<!--[\s\S]*?-->\s*)+/, '');
  if (/^<(?:!doctype\s+html\b|\/?[a-z][a-z0-9]*(?:\s|\/?>))/i.test(start)) {
    throw new Error(`${label}: received HTML instead of data (check the source URL)`);
  }
}

async function fetchText(url: string, label: string, signal?: AbortSignal): Promise<string> {
  return request(url, label, signal, (res, text) => {
    if (!res.ok) throw new Error(`${label}: HTTP ${res.status}`);
    checkText(text, label);
    return text; // Preserve BOM, line endings and legacy chart text verbatim.
  });
}

/** Structured API errors, notably revision conflicts, are part of the Game-facing contract. */
export class CatalogRequestError extends Error {
  override readonly name = 'CatalogRequestError';
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(`catalog: HTTP ${status}: ${message}`);
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(text: string): unknown {
  checkText(text, 'catalog');
  try { return JSON.parse(text.trim()) as unknown; }
  catch { throw new Error('catalog: invalid JSON response'); }
}

function apiResponse(res: Response, text: string): unknown {
  if (!res.ok) {
    let code = 'HTTP_ERROR';
    let message = res.statusText || 'request failed';
    try {
      const body = JSON.parse(text.trim()) as unknown;
      if (record(body) && record(body.error)) {
        if (typeof body.error.code === 'string') code = body.error.code;
        if (typeof body.error.message === 'string') message = body.error.message;
      }
    } catch { /* Proxies may send non-JSON errors; retain the readable HTTP status. */ }
    throw new CatalogRequestError(res.status, code, message);
  }
  return parseJson(text);
}

export interface CatalogDifficulty {
  slot: number;
  name: string;
  level: string;
  designer: string;
  notes?: { total: number };
}

export interface CatalogEntry {
  id: string;
  title: string;
  title_en: string;
  artist: string;
  aliases: string[];
  bpm: number;
  genre: string;
  version: string;
  cabinet: string;
  difficulties: CatalogDifficulty[];
  files: { maidata: string; maidata_dx: string; audio: string; background: string; pv: string };
  media: { entry_base_url: string; cover_url: string; cover_webp: string; cover_avif: string; audio_url: string };
  page_url: string;
}

export interface Catalog {
  generatedAt: string;
  attribution: string;
  source: string;
  entries: CatalogEntry[];
  // Optional only for existing Game fixtures; every real HTTP/cache page is validated below.
  total?: number;
  matched?: number;
  offset?: number;
  nextOffset?: number | null;
  revision?: string;
  stale?: boolean;
}

function strings(value: Record<string, unknown>, keys: string[]): boolean {
  return keys.every(key => typeof value[key] === 'string');
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim();
}

function isEntry(value: unknown): value is CatalogEntry {
  if (!record(value) || !strings(value, ['id', 'title', 'title_en', 'artist', 'genre', 'version', 'cabinet', 'page_url'])
    || typeof value.bpm !== 'number' || !Number.isFinite(value.bpm)
    || !Array.isArray(value.aliases) || !value.aliases.every(alias => typeof alias === 'string')
    || !record(value.files) || !strings(value.files, ['maidata', 'maidata_dx', 'audio', 'background', 'pv'])
    || !nonempty(value.files.maidata) || !nonempty(value.files.audio)
    || !record(value.media) || !strings(value.media, ['entry_base_url', 'cover_url', 'cover_webp', 'cover_avif', 'audio_url'])
    || !Array.isArray(value.difficulties)) return false;
  return value.difficulties.every(d => record(d) && Number.isInteger(d.slot)
    && strings(d, ['name', 'level', 'designer'])
    && (d.notes === undefined || (record(d.notes) && typeof d.notes.total === 'number' && Number.isFinite(d.notes.total))));
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

type CatalogPage = Catalog & {
  total: number; matched: number; offset: number; nextOffset: number | null; revision: string; stale: boolean;
};

function catalogPage(value: unknown): CatalogPage {
  if (!record(value) || !strings(value, ['generatedAt', 'attribution', 'source'])
    || !count(value.total) || !count(value.matched) || value.matched > value.total
    || !count(value.offset) || !nonempty(value.revision)
    || typeof value.stale !== 'boolean' || !Array.isArray(value.entries)
    || value.entries.length > PAGE_SIZE || !value.entries.every(isEntry)
    || value.entries.length > Math.max(0, value.matched - value.offset)
    || !(value.nextOffset === null || count(value.nextOffset))) {
    throw new Error('catalog: invalid page metadata or entries in response');
  }
  const end = value.offset + value.entries.length;
  // Empty pages at/past matched are valid. Before matched, a page must advance and
  // advertise the exact next offset; at the end it must not advertise another page.
  if (value.nextOffset === null ? end < value.matched
    : !value.entries.length || value.nextOffset !== end || end >= value.matched) {
    throw new Error('catalog: invalid pagination metadata in response');
  }
  return {
    generatedAt: value.generatedAt as string, attribution: value.attribution as string, source: value.source as string,
    // Reject invalid entries above: filtering here would change the page's counted length.
    entries: value.entries,
    total: value.total, matched: value.matched, offset: value.offset,
    nextOffset: value.nextOffset, revision: value.revision, stale: value.stale,
  };
}

export interface CatalogOptions {
  query?: string;
  offset?: number;
  revision?: string;
  signal?: AbortSignal;
}

/** Network first. Only a failed ordinary default-page request can use the offline page. */
export async function loadCatalog(force = false, options: CatalogOptions = {}): Promise<Catalog> {
  const { signal } = options;
  signal?.throwIfAborted();
  const query = options.query?.trim() ?? '';
  const offset = options.offset ?? 0;
  if (!count(offset)) throw new Error('catalog: invalid offset');
  const params = new URLSearchParams({ q: query, offset: String(offset), limit: String(PAGE_SIZE) });
  if (options.revision?.trim()) params.set('revision', options.revision);
  if (force) params.set('refresh', '1');
  const defaultPage = !query && offset === 0;
  const generation = defaultPage ? ++catalogRequest : 0;
  let catalog: CatalogPage;
  try {
    catalog = await request(`/api/catalog?${params}`, 'catalog', signal, (res, text) => {
      const page = catalogPage(apiResponse(res, text));
      if (page.offset !== offset) throw new Error('catalog: invalid page offset in response');
      return page;
    });
  } catch (error) {
    signal?.throwIfAborted();
    // A revision conflict is actionable, not a successful stale search result.
    if (force || !defaultPage || (error instanceof CatalogRequestError && error.status === 409)) throw error;
    try {
      const cached = await abortable(meta.get<unknown>(CACHE_KEY), signal);
      signal?.throwIfAborted();
      const page = catalogPage(cached);
      if (page.offset === 0 && !page.stale) return { ...page, stale: true };
    } catch { /* Invalid/denied storage must not hide the original network failure. */ }
    signal?.throwIfAborted();
    throw error;
  }
  signal?.throwIfAborted();
  if (defaultPage && !catalog.stale) {
    // Serialize writes as well as guarding response order: an already-started slow IDB write
    // must finish before a newer write, never after it. Aborted/obsolete queued writes are skipped.
    // Once meta.set has started, aborting the caller cannot roll back that IDB transaction.
    const write = cacheWrites.then(async () => {
      if (generation !== catalogRequest || signal?.aborted) return;
      await meta.set(CACHE_KEY, catalog);
    }).catch(() => { /* Storage denied — the network response is still usable. */ });
    cacheWrites = write;
    await abortable(write, signal);
  }
  signal?.throwIfAborted();
  return catalog;
}

/**
 * A source-site `/charts/<number>` link only carries the numeric head, so a numeric request may
 * legitimately answer with `<number>-<slug>`. Anything else must match exactly.
 */
const answers = (requested: string, answered: string): boolean =>
  answered === requested || (/^\d{1,32}$/.test(requested) && answered.startsWith(`${requested}-`));

/** Fetch only the selected entry, not the entire upstream catalogue. */
export async function fetchCatalogEntry(id: string, signal?: AbortSignal): Promise<CatalogEntry | null> {
  const entry = await request(`/api/catalog/${encodeURIComponent(id)}`, 'catalog detail', signal, (res, text) => {
    if (res.status === 404) return null;
    const value = apiResponse(res, text);
    if (!isEntry(value) || !answers(id, value.id)) throw new Error('catalog detail: invalid entry or mismatched id in response');
    return value;
  });
  signal?.throwIfAborted();
  return entry;
}

/**
 * Turn a catalogue entry into something playable. Only the chart text is downloaded — the audio and
 * artwork stay as remote URLs, which the audio engine and HUD already accept.
 */
export async function fetchEntrySong(entry: CatalogEntry, signal?: AbortSignal): Promise<AdxSong> {
  const maidata = await fetchText(entry.files.maidata, `${entry.title}: maidata`, signal);
  signal?.throwIfAborted();
  return {
    name: entry.title,
    maidata,
    trackUrl: entry.files.audio,
    bgUrl: entry.media?.cover_webp || entry.files.background || undefined,
    release() { /* nothing local to free */ },
  };
}

/**
 * Best cover URL for an `<img>`. AVIF is both the smallest and the variant their own site preloads;
 * note the `.webp` variant is served without CORS headers, so it must never be canvas-read.
 */
export function coverUrl(entry: CatalogEntry): string {
  return entry.media?.cover_avif || entry.media?.cover_webp || entry.media?.cover_url || '';
}

export function entryLevels(entry: CatalogEntry): string {
  return entry.difficulties.map((d) => d.level).join(' / ');
}
