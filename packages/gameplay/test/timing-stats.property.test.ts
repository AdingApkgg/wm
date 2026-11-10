import { describe, expect, test } from 'vitest';
import * as fc from 'fast-check';
import { propertyOptions } from '../../../test/property-options.ts';
import type { Kind } from '../src/play';
import { TimingStatistics, type TimingSummary } from '../src/timing-stats';
import type { Judgment } from '../src/types';

const KINDS: Kind[] = ['tap', 'hold', 'slide-head', 'slide', 'touch', 'touch-hold'];
const KEYS: Kind[] = ['tap', 'hold', 'slide-head'];
const kind = fc.constantFrom(...KINDS);
const milliseconds = fc.oneof(fc.integer({ min: -1000, max: 1000 }), fc.constantFrom(0, -0));
const judgment = fc.constantFrom<Judgment>('critical', 'perfect', 'great', 'good', 'miss');
interface Sample { kind: Kind; ms: number; judgment: Judgment }
const sample = fc.record({
  kind,
  ms: fc.oneof(milliseconds, fc.constantFrom(NaN, Infinity, -Infinity)),
  judgment,
});
const samples = fc.array(sample, { maxLength: 80 });
const selection = fc.array(kind, { maxLength: 12 });

function record(rows: readonly Sample[]): TimingStatistics {
  const stats = new TimingStatistics();
  for (const row of rows) stats.record(row.kind, row.ms / 1000, row.judgment);
  return stats;
}

// Batch arithmetic, not Welford or any summary returned by the subject.
function accepted(rows: readonly Sample[], kinds: readonly Kind[] = KINDS): Sample[] {
  return rows.filter(row => kinds.includes(row.kind) && row.judgment !== 'miss' && Number.isFinite(row.ms));
}
function batch(rows: readonly Sample[], kinds: readonly Kind[] = KINDS): TimingSummary {
  const values = accepted(rows, kinds).map(row => row.ms);
  const count = values.length;
  const mean = count ? values.reduce((sum, ms) => sum + ms, 0) / count : null;
  return {
    count,
    fast: values.filter(ms => ms < 0).length,
    late: values.filter(ms => ms > 0).length,
    onTime: values.filter(ms => ms === 0).length,
    avgMs: mean,
    stdDevMs: count < 2 ? null
      : Math.sqrt(values.reduce((sum, ms) => sum + (ms - mean!) ** 2, 0) / count),
  };
}
function expectSummary(actual: TimingSummary, expected: TimingSummary): void {
  const { avgMs, stdDevMs, ...counts } = expected;
  expect(actual).toMatchObject(counts);
  if (avgMs === null) expect(actual.avgMs).toBeNull();
  else expect(actual.avgMs).toBeCloseTo(avgMs, 8);
  if (stdDevMs === null) expect(actual.stdDevMs).toBeNull();
  else expect(actual.stdDevMs).toBeCloseTo(stdDevMs, 8);
}

// Every kind is populated, with independently sized groups and within-group variation.
const groupedSamples = fc.array(fc.array(milliseconds, { minLength: 1, maxLength: 12 }), {
  minLength: 6, maxLength: 6,
}).map(groups => groups.flatMap((values, i) => values.map(ms => ({
  kind: KINDS[i], ms, judgment: 'critical' as const,
}))));
const permutedGroups = groupedSamples.chain(rows => fc.tuple(
  fc.constant(rows),
  fc.shuffledSubarray(rows, { minLength: rows.length, maxLength: rows.length }),
  fc.shuffledSubarray(KINDS, { minLength: 6, maxLength: 6 }),
));

describe('TimingStatistics properties (existing sampled-timing contract)', () => {
  // Catches abs(mean), sample variance, CP/zero omission and non-finite/MISS poisoning.
  test('agrees with an independent signed batch mean and population sigma', () => {
    fc.assert(fc.property(samples, rows => {
      const stats = record(rows);
      expectSummary(stats.summary(), batch(rows));
      for (const k of KINDS) expectSummary(stats.byKind()[k], batch(rows, [k]));
    }), propertyOptions());
  });

  // Catches unweighted group means, missing between-group variance and order dependence.
  test('merges unequal kind groups with sample weights, regardless of either ordering', () => {
    fc.assert(fc.property(permutedGroups, ([rows, shuffled, kinds]) => {
      const expected = batch(rows);
      const original = record(rows);
      const reordered = record(shuffled);
      expectSummary(original.summary(), expected);
      expectSummary(original.summary(kinds), expected);
      expectSummary(reordered.summary(kinds), expected);
      expect(reordered.histogram(kinds)).toEqual(original.histogram());
      for (const k of KINDS) expectSummary(reordered.byKind()[k], batch(rows, [k]));
    }), propertyOptions());
  });

  // Catches duplicate counting, [] falling back to all, and key/touch/track cross-talk.
  test('kind selection is a set and keys never include touch or slide tracks', () => {
    fc.assert(fc.property(samples, selection, (rows, kinds) => {
      const stats = record(rows);
      const duplicates = [...kinds, ...kinds];
      expectSummary(stats.summary(duplicates), batch(rows, kinds));
      expect(stats.histogram(duplicates)).toEqual(stats.histogram([...new Set(kinds)]));
      expect(stats.histogram(kinds).count).toBe(accepted(rows, kinds).length);
      expectSummary(stats.summary([]), batch([]));
      expect(stats.histogram([])).toMatchObject({
        count: 0, underflow: 0, overflow: 0, bins: Array<number>(72).fill(0),
      });
      expectSummary(stats.summary(KEYS), batch(rows, KEYS));
      expect(stats.histogram(KEYS).count).toBe(accepted(rows, KEYS).length);
      const keysOnly = record(rows.filter(row => KEYS.includes(row.kind)));
      expect(stats.histogram(KEYS)).toEqual(keysOnly.histogram());
    }), propertyOptions());
  });

  // Catches negative/fractional counters, lost samples and clamping outliers into edge bins.
  test('histogram conserves every accepted sample exactly without clamping overflow', () => {
    fc.assert(fc.property(samples, selection, (rows, kinds) => {
      const valid = accepted(rows, kinds);
      const histogram = record(rows).histogram(kinds);
      expect(histogram.count).toBe(valid.length);
      expect(histogram.underflow).toBe(valid.filter(row => row.ms < -150).length);
      expect(histogram.overflow).toBe(valid.filter(row => row.ms > 150).length);
      for (const n of [...histogram.bins, histogram.count, histogram.underflow, histogram.overflow]) {
        expect(Number.isInteger(n)).toBe(true);
        expect(n).toBeGreaterThanOrEqual(0);
      }
      expect(histogram.bins.reduce((sum, n) => sum + n, histogram.underflow + histogram.overflow))
        .toBe(valid.length);
      // Inputs are integer ms: 72 / 300 = 6 / 25, so bucket positions can be
      // derived with exact integer arithmetic, independently of the binary-search implementation.
      const expectedBins = Array<number>(72).fill(0);
      for (const row of valid.filter(row => row.ms >= -150 && row.ms <= 150)) {
        const index = row.ms === 150 ? 71 : Math.floor((row.ms + 150) * 6 / 25);
        expectedBins[index]++;
      }
      expect(histogram.bins).toEqual(expectedBins);
    }), propertyOptions());
  });

  // Catches shared accumulators, shared byKind entries and aliased histogram arrays.
  test('mutating returned snapshots cannot corrupt current or future statistics', () => {
    fc.assert(fc.property(samples, sample, (rows, next) => {
      const stats = record(rows);
      const histogramBefore = stats.histogram();
      const summary = stats.summary();
      const groups = stats.byKind();
      const histogram = stats.histogram();
      for (const snapshot of [summary, ...Object.values(groups)]) {
        Object.assign(snapshot, { count: -1, fast: -1, late: -1, onTime: -1, avgMs: 9999, stdDevMs: 9999 });
      }
      groups.hold = groups.tap;
      histogram.bins.fill(-1);
      histogram.bins.push(9999);
      Object.assign(histogram, { count: -1, underflow: -1, overflow: -1, minMs: 9999, maxMs: 9999 });
      expectSummary(stats.summary(), batch(rows));
      expect(stats.histogram()).toEqual(histogramBefore);
      stats.record(next.kind, next.ms / 1000, next.judgment);
      const after = [...rows, next];
      expectSummary(stats.summary(), batch(after));
      for (const k of KINDS) expectSummary(stats.byKind()[k], batch(after, [k]));
      expect(stats.histogram()).toEqual(record(after).histogram());
    }), propertyOptions());
  });
});
