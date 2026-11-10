/**
 * AstroDX `.adx` packages. Despite the extension they are plain zips holding a simai `maidata.txt`
 * next to the audio, a background image and (usually) a promo video we skip.
 */
import { type ZipEntry, readDirectory, readEntry } from './zip';

export interface AdxSong {
  /** Display name — the chart's own title once parsed, the file name until then. */
  name: string;
  maidata: string;
  /** Object URLs owned by this song; call `release()` when it is dropped. */
  trackUrl: string;
  bgUrl?: string;
  /** The raw media, kept so a song can be filed away in the library without re-reading the zip. */
  audioBlob?: Blob;
  bgBlob?: Blob;
  release(): void;
}

const AUDIO = ['track.mp3', 'track.ogg', 'track.wav', '.mp3', '.ogg', '.wav'];
const IMAGE = ['bg.png', 'bg.jpg', 'bg.jpeg', 'bg.webp', '.png', '.jpg'];

function pick(entries: ZipEntry[], suffixes: string[]): ZipEntry | undefined {
  for (const suffix of suffixes) {
    const hit = entries.find((e) => e.name.toLowerCase().endsWith(suffix));
    if (hit) return hit;
  }
  return undefined;
}

export async function readAdx(data: ArrayBuffer, label: string): Promise<AdxSong> {
  const entries = readDirectory(data);
  const md = pick(entries, ['maidata.txt']);
  if (!md) throw new Error(`${label}: no maidata.txt in the package`);
  const track = pick(entries, AUDIO);
  if (!track) throw new Error(`${label}: no audio track in the package`);
  const bg = pick(entries, IMAGE);

  const maidata = new TextDecoder().decode(await readEntry(data, md));
  const audioBlob = new Blob([await readEntry(data, track) as BlobPart]);
  const bgBlob = bg ? new Blob([await readEntry(data, bg) as BlobPart]) : undefined;
  const trackUrl = URL.createObjectURL(audioBlob);
  const bgUrl = bgBlob ? URL.createObjectURL(bgBlob) : undefined;

  return {
    name: label,
    maidata,
    trackUrl,
    bgUrl,
    audioBlob,
    bgBlob,
    release() {
      URL.revokeObjectURL(trackUrl);
      if (bgUrl) URL.revokeObjectURL(bgUrl);
    },
  };
}

export async function readAdxFile(file: File): Promise<AdxSong> {
  return readAdx(await file.arrayBuffer(), file.name.replace(/\.(adx\.)?zip$/i, '').replace(/\.adx$/i, ''));
}

export async function readAdxUrl(url: string, signal?: AbortSignal): Promise<AdxSong> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const name = decodeURIComponent(url.split('/').pop() ?? 'song').replace(/\.(adx\.)?zip$/i, '');
  return readAdx(await res.arrayBuffer(), name);
}
