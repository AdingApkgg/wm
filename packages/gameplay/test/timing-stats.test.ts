import { describe, expect, test } from 'bun:test';
import * as gameplay from '../src';
import type { Kind } from '../src/play';

/** Expected occupied indices are hand-derived fixtures, not the production binning formula. */
function expectHistogram(
  stats: gameplay.TimingStatistics,
  kinds: readonly Kind[] | undefined,
  occupied: readonly (readonly [number, number])[],
  underflow = 0,
  overflow = 0,
): gameplay.TimingHistogram {
  const bins = Array<number>(72).fill(0);
  for (const [index, count] of occupied) bins[index] = count;
  const count = bins.reduce((sum, n) => sum + n, underflow + overflow);
  const histogram = stats.histogram(kinds);
  expect(histogram).toEqual({ minMs: -150, maxMs: 150, bins, underflow, overflow, count });
  expect(histogram.bins.reduce((sum, n) => sum + n, histogram.underflow + histogram.overflow))
    .toBe(histogram.count);
  expect(histogram.count).toBe(stats.summary(kinds).count);
  return histogram;
}

describe('TimingStatistics histogram', () => {
  test('N=0 returns 72 empty bins and an explicit empty selection ignores recorded samples', () => {
    const stats = new gameplay.TimingStatistics();
    expect(stats).toHaveProperty('histogram');
    expectHistogram(stats, undefined, []);
    stats.record('tap', 0.010, 'critical');
    expectHistogram(stats, [], []);
  });

  test('N=1 retains a signed sample without changing its summary', () => {
    const stats = new gameplay.TimingStatistics();
    stats.record('tap', -0.025, 'perfect');
    // -25 ms is the left edge of bin 30: [-25, -20 5/6).
    expectHistogram(stats, undefined, [[30, 1]]);
    expect(stats.summary()).toEqual({
      count: 1, fast: 1, late: 0, onTime: 0, avgMs: -25, stdDevMs: null,
    });
  });

  test('both signed zeros occur only in bin 36, with small negative offsets in bin 35', () => {
    const stats = new gameplay.TimingStatistics();
    for (const sec of [0, -0, -1e-12, 1e-12, -Number.MIN_VALUE, Number.MIN_VALUE]) {
      stats.record('tap', sec, 'critical');
    }
    expectHistogram(stats, undefined, [[35, 2], [36, 4]]);
    expect(stats.summary()).toMatchObject({ count: 6, fast: 2, late: 2, onTime: 2 });
  });

  test('includes both endpoints but never clamps samples outside the range into edge bins', () => {
    const stats = new gameplay.TimingStatistics();
    for (const sec of [-0.150001, -0.150, -0.149999, 0.149999, 0.150, 0.150001]) {
      stats.record('hold', sec, 'great');
    }
    expectHistogram(stats, undefined, [[0, 2], [71, 2]], 1, 1);
  });

  // Width = 25/6 ms. For example -437.5/3 ms is boundary 1,
  // -400/3 ms is boundary 4, and +275/6 ms is boundary 47.
  // Indices below are hand-checked literals, never derived by a binning helper.
  test.each([
    [-7 / 48, 1], [-2 / 15, 4], [-5 / 48, 11], [-19 / 240, 17],
    [-13 / 240, 23], [-1 / 240, 35], [0, 36], [1 / 240, 37],
    [11 / 240, 47], [5 / 48, 61], [31 / 240, 67], [7 / 48, 71],
  ])('internal boundary at %s seconds belongs to bin %s, not its left neighbor', (sec, index) => {
    const stats = new gameplay.TimingStatistics();
    stats.record('tap', sec - 1e-9, 'critical');
    stats.record('tap', sec, 'critical');
    stats.record('tap', sec + 1e-9, 'critical');
    expectHistogram(stats, undefined, [[index - 1, 1], [index, 2]]);
  });

  test.each([
    [-275 / 3, 14], [-475 / 6, 17], [-275 / 6, 25],
    [325 / 6, 49], [575 / 6, 59], [325 / 3, 62], [775 / 6, 67],
  ])('a hand-derived %s ms boundary survives conversion to seconds and belongs to bin %s', (ms, index) => {
    const stats = new gameplay.TimingStatistics();
    stats.record('tap', (ms - 1e-8) / 1000, 'perfect');
    stats.record('tap', ms / 1000, 'perfect');
    stats.record('tap', (ms + 1e-8) / 1000, 'perfect');
    expectHistogram(stats, undefined, [[index - 1, 1], [index, 2]]);
  });

  test('all-out-of-range samples still contribute to count, mean and population deviation', () => {
    const stats = new gameplay.TimingStatistics();
    stats.record('tap', -0.200, 'good');
    stats.record('hold', 0.200, 'good');
    expectHistogram(stats, undefined, [], 1, 1);
    expect(stats.summary()).toEqual({
      count: 2, fast: 1, late: 1, onTime: 0, avgMs: 0, stdDevMs: 200,
    });
  });

  test('key selection merges tap, hold and slide-head without mixing slide or either touch kind', () => {
    const stats = new gameplay.TimingStatistics();
    stats.record('tap', -0.030, 'perfect');
    stats.record('tap', -0.030, 'perfect');
    stats.record('tap', -0.030, 'perfect');
    stats.record('hold', 0.090, 'good');
    stats.record('slide-head', 0, 'critical');
    stats.record('slide', -0.900, 'good');
    stats.record('touch', 0.900, 'good');
    stats.record('touch-hold', 0.020, 'perfect');
    const keys = ['tap', 'hold', 'slide-head'] as const;
    expectHistogram(stats, keys, [[28, 3], [36, 1], [57, 1]]);
    expectHistogram(stats, ['tap', 'hold', 'tap', 'slide-head', 'hold'], [[28, 3], [36, 1], [57, 1]]);
    expectHistogram(stats, ['slide'], [], 1, 0);
    expectHistogram(stats, ['touch'], [], 0, 1);
    expectHistogram(stats, ['touch-hold'], [[40, 1]]);
    expectHistogram(stats, undefined, [[28, 3], [36, 1], [40, 1], [57, 1]], 1, 1);
    expect(stats.summary(keys)).toMatchObject({ count: 5, fast: 3, late: 1, onTime: 1, avgMs: 0 });
    // -30, -30, -30, 90, 0: population variance = 2160 ms².
    expect(stats.summary(keys).stdDevMs).toBeCloseTo(46.475800154489, 10);
    expect(stats.byKind().tap).toEqual({
      count: 3, fast: 3, late: 0, onTime: 0, avgMs: -30, stdDevMs: 0,
    });
  });

  test('every non-MISS judgment is sampled, including critical', () => {
    const stats = new gameplay.TimingStatistics();
    for (const judgment of ['critical', 'perfect', 'great', 'good'] as const) {
      stats.record('tap', 0.010, judgment);
    }
    expectHistogram(stats, undefined, [[38, 4]]);
  });

  test('MISS and offsets non-finite in seconds or after conversion never enter either statistic', () => {
    const stats = new gameplay.TimingStatistics();
    for (const sec of [-0.200, -0.010, 0, 0.010, 0.200]) stats.record('tap', sec, 'miss');
    for (const sec of [NaN, Infinity, -Infinity, Number.MAX_VALUE, -Number.MAX_VALUE]) {
      stats.record('hold', sec, 'critical');
    }
    expectHistogram(stats, undefined, []);
    expect(stats.summary()).toEqual({
      count: 0, fast: 0, late: 0, onTime: 0, avgMs: null, stdDevMs: null,
    });
    stats.record('hold', 0.020, 'great');
    expectHistogram(stats, undefined, [[40, 1]]);
    expect(stats.byKind().hold).toEqual({
      count: 1, fast: 0, late: 1, onTime: 0, avgMs: 20, stdDevMs: null,
    });
  });

  test('returned objects and bins are detached snapshots, safe to mutate or freeze', () => {
    const stats = new gameplay.TimingStatistics();
    stats.record('tap', 0.010, 'perfect');
    const snapshot = expectHistogram(stats, ['tap'], [[38, 1]]);
    const other = stats.histogram(['tap']);
    expect(other).not.toBe(snapshot);
    expect(other.bins).not.toBe(snapshot.bins);
    snapshot.bins[38] = 999;
    snapshot.minMs = 999;
    snapshot.maxMs = 999;
    snapshot.count = snapshot.underflow = snapshot.overflow = 999;
    const frozen = expectHistogram(stats, ['tap'], [[38, 1]]);
    Object.freeze(frozen.bins);
    Object.freeze(frozen);
    // Summary aggregation must not accidentally share or modify histogram arrays either.
    stats.summary();
    stats.summary(['tap', 'hold']);
    stats.record('tap', 0.020, 'perfect');
    expectHistogram(stats, ['tap'], [[38, 1], [40, 1]]);
    expect(frozen.bins[40]).toBe(0);
    expect(frozen.count).toBe(1);
    expect(other.bins[40]).toBe(0);
    expectHistogram(stats, ['hold'], []);
  });
});

describe('TimingStatistics', () => {
  test('exports an empty summary without inventing a perfect 0 ms average', () => {
    expect(gameplay).toHaveProperty('TimingStatistics');
    const stats = new gameplay.TimingStatistics();
    expect(stats.summary()).toEqual({
      count: 0, fast: 0, late: 0, onTime: 0, avgMs: null, stdDevMs: null,
    });
  });

  test('keeps a single early sample signed in milliseconds without claiming a deviation', () => {
    const stats = new gameplay.TimingStatistics();
    expect(stats).toHaveProperty('record');
    stats.record('tap', -0.025, 'perfect');
    expect(stats.summary()).toEqual({
      count: 1, fast: 1, late: 0, onTime: 0, avgMs: -25, stdDevMs: null,
    });
  });

  test('opposite offsets cancel the mean, not the population deviation', () => {
    const stats = new gameplay.TimingStatistics();
    stats.record('tap', -0.020, 'critical');
    stats.record('tap', 0.020, 'critical');
    expect(stats.summary()).toEqual({
      count: 2, fast: 1, late: 1, onTime: 0, avgMs: 0, stdDevMs: 20,
    });
  });

  test('counts both signed zeros as on time, but never rounds tiny offsets to on time', () => {
    const stats = new gameplay.TimingStatistics();
    stats.record('touch', 0, 'critical');
    stats.record('touch', -0, 'critical');
    stats.record('touch', -Number.MIN_VALUE, 'critical');
    stats.record('touch', Number.MIN_VALUE, 'critical');
    expect(stats.summary()).toMatchObject({ count: 4, fast: 1, late: 1, onTime: 2 });
  });

  test('includes CP and every other non-MISS grade in signed timing samples', () => {
    const stats = new gameplay.TimingStatistics();
    stats.record('tap', 0.010, 'critical');
    stats.record('tap', 0.010, 'perfect');
    stats.record('tap', 0.010, 'great');
    stats.record('tap', 0.010, 'good');
    expect(stats.summary()).toEqual({
      count: 4, fast: 0, late: 4, onTime: 0, avgMs: 10, stdDevMs: 0,
    });
  });

  test.each([0, -0.025, 0.025])('excludes MISS even with a finite offset of %s', (deltaSec) => {
    const stats = new gameplay.TimingStatistics();
    stats.record('tap', deltaSec, 'miss');
    expect(stats.summary()).toEqual({
      count: 0, fast: 0, late: 0, onTime: 0, avgMs: null, stdDevMs: null,
    });
  });

  test.each([NaN, Infinity, -Infinity, Number.MAX_VALUE, -Number.MAX_VALUE])('ignores offsets non-finite in seconds or milliseconds (%s) without poisoning valid samples', (deltaSec) => {
    const stats = new gameplay.TimingStatistics();
    stats.record('hold', -0.025, 'great');
    stats.record('hold', deltaSec, 'critical');
    expect(stats.summary()).toEqual({
      count: 1, fast: 1, late: 0, onTime: 0, avgMs: -25, stdDevMs: null,
    });
  });

  test('byKind includes all six empty kinds without fabricating samples', () => {
    const stats = new gameplay.TimingStatistics();
    expect(stats).toHaveProperty('byKind');
    expect(stats.byKind()).toEqual({
      tap: { count: 0, fast: 0, late: 0, onTime: 0, avgMs: null, stdDevMs: null },
      hold: { count: 0, fast: 0, late: 0, onTime: 0, avgMs: null, stdDevMs: null },
      'slide-head': { count: 0, fast: 0, late: 0, onTime: 0, avgMs: null, stdDevMs: null },
      slide: { count: 0, fast: 0, late: 0, onTime: 0, avgMs: null, stdDevMs: null },
      touch: { count: 0, fast: 0, late: 0, onTime: 0, avgMs: null, stdDevMs: null },
      'touch-hold': { count: 0, fast: 0, late: 0, onTime: 0, avgMs: null, stdDevMs: null },
    });
  });

  test('each kind retains its own samples while the default summary combines all kinds', () => {
    const stats = new gameplay.TimingStatistics();
    const samples: readonly (readonly [Kind, number, number])[] = [
      ['tap', -0.010, -10], ['hold', 0.020, 20], ['slide-head', -0.030, -30],
      ['slide', 0.040, 40], ['touch', -0.050, -50], ['touch-hold', 0.060, 60],
    ];
    for (const [kind, deltaSec] of samples) stats.record(kind, deltaSec, 'perfect');
    for (const [kind, deltaSec, avgMs] of samples) {
      const expected = {
        count: 1, fast: deltaSec < 0 ? 1 : 0, late: deltaSec > 0 ? 1 : 0,
        onTime: 0, avgMs, stdDevMs: null,
      };
      expect(stats.summary([kind])).toEqual(expected);
      expect(stats.byKind()[kind]).toEqual(expected);
    }
    expect(stats.summary()).toMatchObject({ count: 6, fast: 3, late: 3, onTime: 0, avgMs: 5 });
  });

  test('combines selected groups with sample weights and between-group variance', () => {
    const stats = new gameplay.TimingStatistics();
    stats.record('tap', -0.030, 'perfect');
    stats.record('tap', -0.030, 'perfect');
    stats.record('tap', -0.030, 'perfect');
    stats.record('hold', 0.090, 'good');
    stats.record('slide', 0.900, 'good');
    const selected = stats.summary(['tap', 'hold']);
    expect(selected).toMatchObject({ count: 4, fast: 3, late: 1, onTime: 0, avgMs: 0 });
    // Three -30 ms samples and one +90 ms: variance = 2700 ms², not an average of group variances.
    expect(selected.stdDevMs).toBeCloseTo(51.96152422706632, 10);
    expect(stats.summary()).toMatchObject({ count: 5, avgMs: 180 });
    expect(stats.summary(['touch'])).toEqual({
      count: 0, fast: 0, late: 0, onTime: 0, avgMs: null, stdDevMs: null,
    });
  });

  test('merged deviation retains variation within each group as well as between groups', () => {
    const stats = new gameplay.TimingStatistics();
    stats.record('tap', -0.010, 'perfect');
    stats.record('tap', 0.010, 'perfect');
    stats.record('hold', 0.030, 'great');
    stats.record('hold', 0.050, 'great');
    expect(stats.byKind().tap.stdDevMs).toBe(10);
    expect(stats.byKind().hold.stdDevMs).toBe(10);
    expect(stats.summary(['tap', 'hold'])).toMatchObject({
      count: 4, fast: 1, late: 3, onTime: 0, avgMs: 20,
    });
    // -10, +10, +30, +50 ms have population variance 500 ms².
    expect(stats.summary(['tap', 'hold']).stdDevMs).toBeCloseTo(22.360679774997898, 10);
  });

  test('an explicit empty selection is empty rather than selecting everything', () => {
    const stats = new gameplay.TimingStatistics();
    stats.record('tap', 0.010, 'critical');
    expect(stats.summary([])).toEqual({
      count: 0, fast: 0, late: 0, onTime: 0, avgMs: null, stdDevMs: null,
    });
  });

  test('duplicate kind parameters never count the same samples twice', () => {
    const stats = new gameplay.TimingStatistics();
    stats.record('tap', -0.010, 'perfect');
    stats.record('hold', 0.030, 'great');
    const kinds = ['hold', 'tap', 'hold', 'tap'] as const;
    expect(stats.summary(kinds)).toEqual({
      count: 2, fast: 1, late: 1, onTime: 0, avgMs: 10, stdDevMs: 20,
    });
  });

  test('modifying returned summaries or byKind entries cannot mutate internal statistics', () => {
    const stats = new gameplay.TimingStatistics();
    stats.record('tap', -0.010, 'perfect');
    expect(stats).toHaveProperty('byKind');
    const groups = stats.byKind();
    const summary = stats.summary();
    groups.tap.count = 999;
    groups.tap.avgMs = 999;
    groups.hold = groups.tap;
    summary.fast = 999;
    stats.record('tap', 0.030, 'perfect');
    expect(stats.summary(['tap'])).toEqual({
      count: 2, fast: 1, late: 1, onTime: 0, avgMs: 10, stdDevMs: 20,
    });
    expect(stats.byKind().tap).toEqual({
      count: 2, fast: 1, late: 1, onTime: 0, avgMs: 10, stdDevMs: 20,
    });
    expect(stats.byKind().hold.count).toBe(0);
    expect(groups.tap.count).toBe(999);
  });

  test('preserves a small deviation around a large mean instead of subtracting large squares', () => {
    const stats = new gameplay.TimingStatistics();
    stats.record('tap', 1_000_000 + 1 / 1024, 'good');
    stats.record('tap', 1_000_000 + 2 / 1024, 'good');
    stats.record('tap', 1_000_000 + 3 / 1024, 'good');
    expect(stats.summary().avgMs).toBe(1_000_000_001.953125);
    expect(stats.summary().stdDevMs).toBeCloseTo(0.7973599423122325, 10);
  });
});
