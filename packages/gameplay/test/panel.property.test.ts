import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { propertyOptions } from '../../../test/property-options.ts';
import { PanelParser, decodeFrame } from '../src/panel';

const OPEN = 0x28;
const CLOSE = 0x29;
const flagsArb = fc.array(fc.boolean(), { minLength: 35, maxLength: 35 });
const rawArb = fc.array(fc.integer({ min: 0, max: 255 }), { maxLength: 512 });
// Map onto every byte except OPEN, without filtering or discarding test cases.
const noiseByteArb = fc.integer({ min: 0, max: 254 }).map(b => b < OPEN ? b : b + 1);
const snapshotsArb = fc.array(
  fc.tuple(flagsArb, fc.array(noiseByteArb, { maxLength: 16 })),
  { minLength: 1, maxLength: 32 },
);
const cutsArb = fc.array(fc.integer({ min: 0, max: 1024 }), { maxLength: 512 });

// Independent protocol encoder: seven groups of five booleans, least significant first.
function encode(flags: boolean[]): number[] {
  const body = Array.from({ length: 7 }, (_, group) =>
    flags.slice(group * 5, group * 5 + 5)
      .reduce((byte, on, bit) => byte + Number(on) * 2 ** bit, 0));
  return [OPEN, ...body, CLOSE];
}

// The oracle reads original boolean positions, not encoded bytes or decodeFrame.
function slots(flags: boolean[]): number[] {
  return flags.flatMap((on, index) => on ? [index] : []);
}

function noisyStream(snapshots: [boolean[], number[]][]): number[] {
  // At most 32 * (16 + 9) = 800 bytes, with no trailing noise/partial frame.
  return snapshots.flatMap(([flags, noise]) => [...noise, ...encode(flags)]);
}

function chunks(bytes: number[], cuts: number[]): number[][] {
  // Sorted cut positions cover arbitrary partitions; duplicates give empty chunks.
  const positions = [0, ...cuts.map(c => c % (bytes.length + 1)).sort((a, b) => a - b), bytes.length];
  return [[], ...positions.slice(1).map((end, i) => bytes.slice(positions[i], end)), []];
}

type StreamParser = Pick<PanelParser, 'push'>;

// The factory permits a temporary local mutation experiment using this exact property.
function recoveryProperty(makeParser: () => StreamParser) {
  return fc.property(snapshotsArb, cutsArb, (snapshots, cuts) => {
    const parser = makeParser();
    const actual = chunks(noisyStream(snapshots), cuts).flatMap(chunk => parser.push(chunk));
    expect(actual).toEqual(snapshots.map(([flags]) => slots(flags)));
  });
}

describe('panel protocol properties', () => {
  // Kills dropped partial buffers and chunk-dependent resynchronization.
  test('raw byte streams give the same output in one push or arbitrary chunks including empty chunks', () => {
    fc.assert(fc.property(rawArb, cutsArb, (bytes, cuts) => {
      const whole = new PanelParser();
      const split = new PanelParser();
      const expected = whole.push(bytes);
      const actual = chunks(bytes, cuts).flatMap(chunk => split.push(chunk));
      expect(actual).toEqual(expected);
      expect(split.junk).toBe(whole.junk);
    }), propertyOptions());
  });

  // Kills wrong bit/slot order, missing frames and duplicate snapshots.
  test('legal snapshots survive noise and random packet boundaries in exact slot and frame order', () => {
    fc.assert(recoveryProperty(() => new PanelParser()), propertyOptions());
  });

  // Kills replaying an already emitted frame, or clearing a partial frame on empty input.
  test('empty pushes neither repeat a completed frame nor discard a partial frame', () => {
    fc.assert(fc.property(
      flagsArb, fc.integer({ min: 1, max: 8 }), fc.integer({ min: 1, max: 8 }),
      (flags, cut, repeats) => {
        const parser = new PanelParser();
        const bytes = encode(flags);
        expect(parser.push(bytes.slice(0, cut))).toEqual([]);
        for (let i = 0; i < repeats; i++) expect(parser.push([])).toEqual([]);
        expect(parser.push(bytes.slice(cut))).toEqual([slots(flags)]);
        for (let i = 0; i < repeats; i++) expect(parser.push([])).toEqual([]);
        expect(parser.push(bytes)).toEqual([slots(flags)]);
      },
    ), propertyOptions());
  });

  // Kills reset leaving buffered bytes; deliberately makes no claim that reset clears junk.
  test('after resetting a partial frame, the suffix behaves like a fresh parser', () => {
    fc.assert(fc.property(
      flagsArb, fc.integer({ min: 1, max: 8 }), rawArb, cutsArb,
      (flags, cut, suffix, cuts) => {
        const parser = new PanelParser();
        const fresh = new PanelParser();
        const bytes = encode(flags);
        // Establish a nonzero junk history as well as an unfinished frame.
        expect(parser.push([...Array<number>(9).fill(0), ...bytes.slice(0, cut)])).toEqual([]);
        parser.reset();
        const junkAfterReset = parser.junk;
        // Include the abandoned frame's remainder and a complete frame to flush the suffix.
        for (const chunk of chunks([...bytes.slice(cut), ...suffix, ...bytes], cuts)) {
          expect(parser.push(chunk)).toEqual(fresh.push(chunk));
          expect(parser.junk - junkAfterReset).toBe(fresh.junk);
        }
      },
    ), propertyOptions());
  });

  // Kills counting frame bytes as junk, skipped noise, and chunk-dependent accounting.
  test('junk equals the known noise byte count when a complete frame leaves no residual tail', () => {
    fc.assert(fc.property(snapshotsArb, cutsArb, (snapshots, cuts) => {
      const parser = new PanelParser();
      for (const chunk of chunks(noisyStream(snapshots), cuts)) parser.push(chunk);
      expect(parser.junk).toBe(snapshots.reduce((count, [, noise]) => count + noise.length, 0));
    }), propertyOptions());
  });

  // Kills accidentally decoding all eight body bits or treating high bits as flags.
  test('decodeFrame ignores the high three bits of every body byte', () => {
    fc.assert(fc.property(
      flagsArb, fc.array(fc.integer({ min: 0, max: 7 }), { minLength: 7, maxLength: 7 }),
      (flags, masks) => {
        const bytes = encode(flags);
        const perturbed = bytes.map((byte, index) =>
          index > 0 && index < 8 ? byte ^ (masks[index - 1]! << 5) : byte);
        const expected = slots(flags);
        expect(decodeFrame(bytes)).toEqual(expected);
        expect(decodeFrame(perturbed)).toEqual(expected);
      },
    ), propertyOptions());
  });
});
