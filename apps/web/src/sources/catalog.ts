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

/** The catalogue is published in the project's repo, which serves it with CORS and gzip (~670 KB). */
const CATALOG_URL = 'https://raw.githubusercontent.com/AdingApkgg/adx-dl/main/data/catalog/index.json';
const CACHE_KEY = 'adxdl-catalog';
const REQUEST_TIMEOUT_MS = 15_000;
let catalogRequest = 0;

/** Keep the deadline active through body consumption, not just until headers arrive. */
async function fetchText(url: string, label: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(signal!.reason);
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => {
    controller.abort(new DOMException(`${label}: request timed out`, 'TimeoutError'));
  }, REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`${label}: HTTP ${res.status}`);
    const text = await res.text();
    controller.signal.throwIfAborted();
    if (!text.trim()) throw new Error(`${label}: empty response`);
    // Sniff the document, not the MIME type: some hosts mislabel legitimate chart text.
    const start = text.trimStart().replace(/^(?:<!--[\s\S]*?-->\s*)+/, '');
    if (/^<(?:!doctype\s+html\b|\/?[a-z][a-z0-9]*(?:\s|\/?>))/i.test(start)) {
      throw new Error(`${label}: received HTML instead of data (check the source URL)`);
    }
    return text;
  } catch (error) {
    // Fetch implementations may turn a custom abort reason into a generic AbortError.
    if (controller.signal.aborted) throw controller.signal.reason;
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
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
}

interface RawCatalog {
  generated_at: string;
  source: string;
  attribution: string;
  entries: CatalogEntry[];
}

/** Cached in IndexedDB; `force` re-fetches and replaces it. */
export async function loadCatalog(force = false): Promise<Catalog> {
  if (!force) {
    const cached = await meta.get<Catalog>(CACHE_KEY).catch(() => undefined);
    if (cached?.entries?.length) return cached;
  }
  const request = ++catalogRequest;
  const text = await fetchText(CATALOG_URL, 'catalog');
  let raw: RawCatalog;
  try {
    raw = JSON.parse(text.trim()) as RawCatalog;
  } catch {
    throw new Error('catalog: invalid JSON response');
  }
  if (!raw || !Array.isArray(raw.entries)) throw new Error('catalog: invalid entries in response');
  const catalog: Catalog = {
    generatedAt: raw.generated_at,
    attribution: raw.attribution,
    source: raw.source,
    entries: raw.entries.filter((e) => e.files?.maidata && e.files?.audio),
  };
  if (request === catalogRequest) {
    await meta.set(CACHE_KEY, catalog).catch(() => { /* storage denied — keep it in memory */ });
  }
  return catalog;
}

/** Title / artist / alias search. Prefix hits rank above contains-hits, ties break on title. */
export function searchCatalog(entries: CatalogEntry[], query: string, limit = 60): CatalogEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries.slice(0, limit);
  const scored: { e: CatalogEntry; score: number }[] = [];
  for (const e of entries) {
    const fields = [e.title, e.title_en, e.artist, ...(e.aliases ?? [])];
    let best = 0;
    for (const f of fields) {
      if (!f) continue;
      const v = f.toLowerCase();
      if (v === q) { best = Math.max(best, 4); continue; }
      if (v.startsWith(q)) { best = Math.max(best, 3); continue; }
      if (v.includes(q)) best = Math.max(best, f === e.artist ? 1 : 2);
    }
    if (best) scored.push({ e, score: best });
    if (scored.length > limit * 8) break;
  }
  scored.sort((a, b) => b.score - a.score || a.e.title.localeCompare(b.e.title));
  return scored.slice(0, limit).map((s) => s.e);
}

/**
 * Turn a catalogue entry into something playable. Only the chart text is downloaded — the audio and
 * artwork stay as remote URLs, which the audio engine and HUD already accept.
 */
export async function fetchEntrySong(entry: CatalogEntry, signal?: AbortSignal): Promise<AdxSong> {
  const maidata = await fetchText(entry.files.maidata, `${entry.title}: maidata`, signal);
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
