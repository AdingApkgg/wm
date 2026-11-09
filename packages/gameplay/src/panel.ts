/**
 * Controller protocol for a real hand console: the inner-screen sensor strip arrives over serial as
 * nine-byte frames — `(` , seven body bytes, `)` — where the body is 35 five-bit flags, LSB first.
 *
 * The order is the cabinet controller's own enumeration (A1-A8, B1-B8, C1, C2, D1-D8, E1-E8, one
 * spare), the same numbering MajdataPlay uses. Frames arrive at roughly 100 Hz, so this is a stream
 * of whole-panel snapshots rather than per-sensor events; the caller diffs them.
 *
 * Nothing here touches the DOM: the bytes come from Web Serial in the app, and from a literal array
 * in tests.
 */
import type { Area } from './areas';

const AREA_LETTERS = ['A', 'B', 'D', 'E'] as const;

/** Sensor slot → game pad, in the controller's order. `null` is the unused 35th flag. */
export const PANEL_SENSORS: (Area | null)[] = (() => {
  const out: (Area | null)[] = [];
  for (const letter of AREA_LETTERS) {
    for (let n = 1; n <= 8; n++) out.push(`${letter}${n}` as Area);
  }
  const c: (Area | null)[] = ['C1' as Area, 'C2' as Area];
  out.splice(16, 0, ...c);
  out.push(null);
  return out;
})();

export const FRAME_LEN = 9;
const OPEN = 0x28;
const CLOSE = 0x29;

/**
 * What the panel wants on open: reset, halt, one sensitivity write per sensor, then status on. The
 * sensor letters run 0x41 (`A`) to 0x62 (`b`) — 34 of them, one per pad.
 */
export const HANDSHAKE: readonly string[] = (() => {
  const out = ['{RSET}', '{HALT}'];
  for (let c = 0x41; c <= 0x62; c++) out.push(`{1${String.fromCharCode(c)}r2}`);
  out.push('{STAT}');
  return out;
})();

/** Which sensor slots a nine-byte frame says are touched. */
export function decodeFrame(frame: ArrayLike<number>): number[] {
  const on: number[] = [];
  for (let i = 0; i < 7; i++) {
    const b = frame[1 + i];
    for (let j = 0; j < 5; j++) {
      if (b & (1 << j)) on.push(i * 5 + j);
    }
  }
  return on;
}

/**
 * Reassembles frames from an arbitrarily chunked serial stream.
 *
 * A reader hands over whatever the driver had buffered, so frames arrive split, doubled up or
 * alongside noise after a glitch. Resync is on the delimiters alone: a `(` is only believed when `)`
 * sits exactly eight bytes later, everything else is counted as junk and dropped.
 */
export class PanelParser {
  junk = 0;
  private buf: number[] = [];

  /** Feed raw bytes; returns every frame that completed, as touched sensor slots. */
  push(bytes: ArrayLike<number>): number[][] {
    for (let i = 0; i < bytes.length; i++) this.buf.push(bytes[i]);
    const frames: number[][] = [];
    while (this.buf.length >= FRAME_LEN) {
      if (this.buf[0] !== OPEN || this.buf[FRAME_LEN - 1] !== CLOSE) {
        this.buf.shift();
        this.junk++;
        continue;
      }
      frames.push(decodeFrame(this.buf));
      this.buf.splice(0, FRAME_LEN);
    }
    if (this.buf.length > 4096) {
      this.junk += this.buf.length;
      this.buf.length = 0;
    }
    return frames;
  }

  reset() {
    this.buf.length = 0;
  }
}
