/**
 * Just enough ZIP to open an AstroDX `.adx` package: read the central directory, then inflate only
 * the entries we actually want (a package's `pv.mp4` is usually 3/4 of the file and never needed).
 * Inflation is the platform's own `DecompressionStream`, so this costs no dependency.
 */
const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

export interface ZipEntry {
  name: string;
  /** 0 = stored, 8 = deflate */
  method: number;
  compressedSize: number;
  size: number;
  /** offset of the local file header */
  offset: number;
}

export function readDirectory(buf: ArrayBuffer): ZipEntry[] {
  const dv = new DataView(buf);
  const max = Math.min(buf.byteLength, 0xffff + 22);
  let eocd = -1;
  for (let back = 22; back <= max; back++) {
    if (dv.getUint32(buf.byteLength - back, true) === EOCD_SIG) { eocd = buf.byteLength - back; break; }
  }
  if (eocd < 0) throw new Error('not a zip archive');

  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  if (p === 0xffffffff || count === 0xffff) throw new Error('zip64 archives are not supported');

  const dec = new TextDecoder();
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== CD_SIG) throw new Error('corrupt central directory');
    const nameLen = dv.getUint16(p + 28, true);
    entries.push({
      method: dv.getUint16(p + 10, true),
      compressedSize: dv.getUint32(p + 20, true),
      size: dv.getUint32(p + 24, true),
      offset: dv.getUint32(p + 42, true),
      name: dec.decode(new Uint8Array(buf, p + 46, nameLen)),
    });
    p += 46 + nameLen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  return entries;
}

export async function readEntry(buf: ArrayBuffer, e: ZipEntry): Promise<Uint8Array> {
  const dv = new DataView(buf);
  if (dv.getUint32(e.offset, true) !== LOCAL_SIG) throw new Error(`corrupt entry: ${e.name}`);
  /* the local header repeats the name and carries its own extra field — both can differ in length */
  const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
  const raw = new Uint8Array(buf, start, e.compressedSize);
  if (e.method === 0) return raw;
  if (e.method !== 8) throw new Error(`unsupported compression method ${e.method} in ${e.name}`);
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('this browser cannot inflate zip entries (needs DecompressionStream)');
  }
  const inflated = new Blob([raw as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(inflated).arrayBuffer());
}
