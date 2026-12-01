import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export const CATALOG_URL = 'https://raw.githubusercontent.com/AdingApkgg/adx-dl/main/data/catalog/index.json';
const MAX_BYTES = 16 * 1024 * 1024;
export const VALID_ID = /^[A-Za-z0-9._~-]{1,256}$/;

// Deliberately independent of the web TS root; only public, commonly used metadata is retained.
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
}
interface Snapshot {
  catalog: Catalog;
  revision: string;
  validatedAt: number;
  etag?: string;
  lastModified?: string;
}
export interface CatalogOptions {
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  ttlMs?: number;
  timeoutMs?: number;
  maxStaleMs?: number;
  refreshCooldownMs?: number;
  cacheFile?: string;
}
export class ApiError extends Error {
  constructor(public readonly status: 400 | 404 | 409 | 503 | 504, public readonly code: string, message: string) {
    super(message);
  }
}
const unavailable = () => new ApiError(503, 'CATALOG_UNAVAILABLE', '目录暂时不可用，请稍后重试');
export const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string';
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const nonempty = (v: unknown): v is string => text(v) && !!v.trim();
function url(v: unknown, required = false): v is string {
  if (!text(v)) return false;
  if (!v) return !required;
  try {
    const parsed = new URL(v);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password;
  } catch { return false; }
}
function normalizeEntry(raw: unknown): CatalogEntry | undefined {
  if (!object(raw) || !text(raw.id) || !VALID_ID.test(raw.id) || !nonempty(raw.title) ||
    !['title_en', 'artist', 'genre', 'version', 'cabinet'].every(k => text(raw[k])) ||
    !finite(raw.bpm) || raw.bpm < 0 || !Array.isArray(raw.aliases) || !raw.aliases.every(text) ||
    !Array.isArray(raw.difficulties) || !raw.difficulties.length || !object(raw.files) || !object(raw.media) || !url(raw.page_url)) return;
  const files = raw.files;
  const media = raw.media;
  if (!['maidata', 'maidata_dx', 'audio', 'background', 'pv'].every(k => url(files[k], k === 'maidata' || k === 'audio')) ||
    !['entry_base_url', 'cover_url', 'cover_webp', 'cover_avif', 'audio_url'].every(k => url(media[k]))) return;
  const difficulties: CatalogDifficulty[] = [];
  for (const d of raw.difficulties) {
    if (!object(d) || !Number.isInteger(d.slot) || (d.slot as number) < 0 ||
      !['name', 'level', 'designer'].every(k => text(d[k]))) return;
    const difficulty: CatalogDifficulty = { slot: d.slot as number, name: d.name as string, level: d.level as string, designer: d.designer as string };
    if (d.notes !== undefined) {
      if (!object(d.notes) || !Number.isSafeInteger(d.notes.total) || (d.notes.total as number) < 0) return;
      difficulty.notes = { total: d.notes.total as number };
    }
    difficulties.push(difficulty);
  }
  return {
    id: raw.id, title: raw.title, title_en: raw.title_en as string, artist: raw.artist as string,
    aliases: raw.aliases.slice(), bpm: raw.bpm, genre: raw.genre as string, version: raw.version as string, cabinet: raw.cabinet as string,
    difficulties,
    files: { maidata: files.maidata as string, maidata_dx: files.maidata_dx as string, audio: files.audio as string, background: files.background as string, pv: files.pv as string },
    media: { entry_base_url: media.entry_base_url as string, cover_url: media.cover_url as string, cover_webp: media.cover_webp as string, cover_avif: media.cover_avif as string, audio_url: media.audio_url as string },
    page_url: raw.page_url,
  };
}
function normalizeCatalog(raw: unknown): Catalog {
  if (!object(raw) || !nonempty(raw.generated_at) || !Number.isFinite(Date.parse(raw.generated_at)) ||
    !nonempty(raw.attribution) || !url(raw.source, true) || !Array.isArray(raw.entries)) throw unavailable();
  const entries: CatalogEntry[] = [];
  const ids = new Set<string>();
  for (const item of raw.entries) {
    const e = normalizeEntry(item);
    if (e && !ids.has(e.id)) { ids.add(e.id); entries.push(e); }
  }
  if (!entries.length) throw unavailable();
  return { generatedAt: raw.generated_at, attribution: raw.attribution, source: raw.source, entries };
}
function duration(value: number | undefined, fallback: number, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < min || value > max) throw new RangeError('Invalid catalog duration');
  return value;
}
function validator(value: unknown): string | undefined {
  return text(value) && value.length <= 4096 && /^[\t\x20-\x7e\x80-\xff]*$/.test(value) ? value : undefined;
}

export class CatalogStore {
  private readonly fetcher: typeof globalThis.fetch;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly timeoutMs: number;
  private readonly maxStaleMs: number;
  private readonly refreshCooldownMs: number;
  private readonly cacheFile?: string;
  private snapshot?: Snapshot;
  private loaded?: Promise<void>;
  private inFlight?: Promise<void>;
  private lastAttempt = -Infinity;
  private lastError?: ApiError;

  constructor(options: CatalogOptions = {}) {
    this.fetcher = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? Date.now;
    this.ttlMs = duration(options.ttlMs, 300_000);
    this.timeoutMs = duration(options.timeoutMs, 10_000, 1, 10_000);
    this.maxStaleMs = duration(options.maxStaleMs, 86_400_000, 1, 86_400_000);
    this.refreshCooldownMs = Math.max(30_000, duration(options.refreshCooldownMs, 30_000));
    this.cacheFile = options.cacheFile ? resolve(options.cacheFile) : undefined;
  }

  async get(force = false): Promise<{ catalog: Catalog; revision: string; stale: boolean }> {
    await (this.loaded ??= this.load());
    const snapshot = this.snapshot;
    const age = snapshot ? this.now() - snapshot.validatedAt : Infinity;
    const usable = snapshot && age >= 0 && age <= this.maxStaleMs;
    if (force || !usable) await this.refresh();
    else if (age >= this.ttlMs) void this.refresh(); // Last good data wins latency; one shared refresh.
    const current = this.snapshot;
    const currentAge = current ? this.now() - current.validatedAt : Infinity;
    if (!current || currentAge < 0 || currentAge > this.maxStaleMs) throw this.lastError ?? unavailable();
    return { catalog: current.catalog, revision: current.revision, stale: currentAge >= this.ttlMs || !!this.lastError };
  }

  private refresh(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    const elapsed = this.now() - this.lastAttempt;
    if (elapsed >= 0 && elapsed < this.refreshCooldownMs) return Promise.resolve();
    this.lastAttempt = this.now();
    this.inFlight = this.update().catch(error => {
      this.lastError = error instanceof ApiError ? error : unavailable();
    }).finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }

  private async update(): Promise<void> {
    const expiresAt = performance.now() + this.timeoutMs;
    const controller = new AbortController();
    const timeoutError = new ApiError(504, 'CATALOG_TIMEOUT', '获取目录超时，请稍后重试');
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const cancel = () => { if (reader) void reader.cancel().catch(() => {}); };
    const expire = () => { controller.abort(timeoutError); cancel(); };
    const checkDeadline = () => {
      // Timers cannot run during synchronous decode/parse/normalize/hash or a busy microtask queue.
      if (controller.signal.aborted || performance.now() >= expiresAt) {
        expire();
        throw timeoutError;
      }
    };
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { expire(); reject(timeoutError); }, this.timeoutMs);
    });
    try {
      const result = await Promise.race([deadline, (async (): Promise<Snapshot> => {
        const headers = new Headers({ accept: 'application/json' });
        if (this.snapshot?.etag) headers.set('If-None-Match', this.snapshot.etag);
        if (this.snapshot?.lastModified) headers.set('If-Modified-Since', this.snapshot.lastModified);
        const response = await this.fetcher(CATALOG_URL, { headers, signal: controller.signal, redirect: 'error' });
        if (controller.signal.aborted) { void response.body?.cancel().catch(() => {}); throw timeoutError; }
        if (response.status === 304 && this.snapshot && (this.snapshot.etag || this.snapshot.lastModified)) {
          return { ...this.snapshot, validatedAt: this.now(), etag: validator(response.headers.get('etag')) ?? this.snapshot.etag,
            lastModified: validator(response.headers.get('last-modified')) ?? this.snapshot.lastModified };
        }
        if (!response.ok || !response.body) { void response.body?.cancel().catch(() => {}); throw unavailable(); }
        reader = response.body.getReader();
        const length = response.headers.get('content-length');
        if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES)) throw unavailable();
        let size = 0;
        const chunks: Uint8Array[] = [];
        while (true) {
          // Immediately fulfilled (even empty) reads can starve timers; enforce elapsed time here.
          checkDeadline();
          const { done, value } = await reader.read();
          checkDeadline();
          if (done) break;
          if (!value.byteLength) continue;
          size += value.byteLength;
          if (size > MAX_BYTES) throw unavailable();
          chunks.push(value);
        }
        checkDeadline();
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        const catalog = normalizeCatalog(raw);
        return { catalog, revision: digest(catalog), validatedAt: this.now(), etag: validator(response.headers.get('etag')),
          lastModified: validator(response.headers.get('last-modified')) };
      })()]);
      // Publish only after ALL synchronous processing (including digest), also on the 304 path.
      checkDeadline();
      this.snapshot = result;
      this.lastError = undefined;
    } finally {
      clearTimeout(timer);
      cancel();
    }
    await this.persist();
  }

  private async load(): Promise<void> {
    if (!this.cacheFile) return;
    try {
      const file = await open(this.cacheFile, 'r');
      let raw: unknown;
      try {
        if (!(await file.stat()).isFile()) return;
        const bytes = Buffer.alloc(MAX_BYTES + 1);
        let length = 0;
        while (length < bytes.length) {
          const result = await file.read(bytes, length, bytes.length - length, null);
          if (!result.bytesRead) break;
          length += result.bytesRead;
        }
        if (length > MAX_BYTES) return;
        raw = JSON.parse(bytes.subarray(0, length).toString('utf8'));
      } finally { await file.close(); }
      if (!object(raw) || raw.version !== 1 || raw.origin !== CATALOG_URL || !finite(raw.validatedAt) ||
        raw.validatedAt > this.now() || this.now() - raw.validatedAt > this.maxStaleMs || !object(raw.catalog)) return;
      const catalog = normalizeCatalog({ ...raw.catalog, generated_at: raw.catalog.generatedAt });
      // A persisted file is all-or-nothing: even one damaged entry or unexpected field rejects it.
      if (digest(catalog) !== raw.revision || digest(raw.catalog) !== raw.revision) return;
      this.snapshot = { catalog, revision: raw.revision as string, validatedAt: raw.validatedAt,
        etag: validator(raw.etag), lastModified: validator(raw.lastModified) };
    } catch { /* Missing, partial, polluted or unreadable files are never authoritative. */ }
  }

  private async persist(): Promise<void> {
    if (!this.cacheFile || !this.snapshot) return;
    const temp = `${this.cacheFile}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(this.cacheFile), { recursive: true });
      await writeFile(temp, JSON.stringify({ version: 1, origin: CATALOG_URL, ...this.snapshot }), { flag: 'wx', mode: 0o600 });
      await rename(temp, this.cacheFile);
    } catch { /* Optional disk cache failure must not evict valid in-memory data. */ }
    finally { await unlink(temp).catch(() => {}); }
  }
}

/**
 * Source-site links are `/charts/<number>`, where the number is the entry id's numeric head
 * (`/charts/100022` → `100022-in-chaos`). Exact ids win first; a bare number only resolves when
 * exactly one entry claims it, so an ambiguous number stays a 404 instead of guessing.
 */
export function findCatalogEntry(entries: CatalogEntry[], id: string): CatalogEntry | undefined {
  const exact = entries.find(e => e.id === id);
  if (exact || !/^\d{1,32}$/.test(id)) return exact;
  const tail = (entry: CatalogEntry) => {
    try { return new URL(entry.page_url).pathname.split('/').filter(Boolean).pop(); } catch { return undefined; }
  };
  const matches = entries.filter(e => tail(e) === id);
  return matches.length === 1 ? matches[0] : undefined;
}

/** Same scoring as the web, but examines the whole library and uses deterministic tie breakers. */
export function searchCatalog(entries: CatalogEntry[], query: string): CatalogEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  const scored: { entry: CatalogEntry; score: number; index: number }[] = [];
  entries.forEach((entry, index) => {
    let score = 0;
    for (const field of [entry.title, entry.title_en, entry.artist, ...entry.aliases]) {
      const value = field.toLowerCase();
      if (value === q) score = Math.max(score, 4);
      else if (value.startsWith(q)) score = Math.max(score, 3);
      else if (value.includes(q)) score = Math.max(score, field === entry.artist ? 1 : 2);
    }
    if (score) scored.push({ entry, score, index });
  });
  scored.sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title, 'en') ||
    (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0) || a.index - b.index);
  return scored.map(item => item.entry);
}
