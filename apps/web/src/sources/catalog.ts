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
  const res = await fetch(CATALOG_URL);
  if (!res.ok) throw new Error(`catalog: ${res.status}`);
  const raw = (await res.json()) as RawCatalog;
  const catalog: Catalog = {
    generatedAt: raw.generated_at,
    attribution: raw.attribution,
    source: raw.source,
    entries: raw.entries.filter((e) => e.files?.maidata && e.files?.audio),
  };
  await meta.set(CACHE_KEY, catalog).catch(() => { /* storage denied — keep it in memory */ });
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
export async function fetchEntrySong(entry: CatalogEntry): Promise<AdxSong> {
  const res = await fetch(entry.files.maidata);
  if (!res.ok) throw new Error(`${entry.title}: maidata ${res.status}`);
  return {
    name: entry.title,
    maidata: await res.text(),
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
