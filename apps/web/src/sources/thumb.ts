/**
 * Cover thumbnails for the song lists. Stored as small data URLs inside the library record so a row
 * can render one with no object-URL lifecycle to manage.
 */
const SIZE = 96;

export async function makeThumb(source: Blob | string, size = SIZE): Promise<string | undefined> {
  try {
    const blob = typeof source === 'string' ? await (await fetch(source)).blob() : source;
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    /* cover-fit: crop the long edge rather than squashing the art */
    const scale = Math.max(size / bitmap.width, size / bitmap.height);
    const w = bitmap.width * scale;
    const h = bitmap.height * scale;
    ctx.drawImage(bitmap, (size - w) / 2, (size - h) / 2, w, h);
    bitmap.close();
    return canvas.toDataURL('image/webp', 0.75);
  } catch {
    return undefined;   // artwork is optional everywhere it is used
  }
}
