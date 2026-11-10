import { describe, expect, test } from 'bun:test';
import * as gameplay from '../src';
import type { Kind } from '../src/play';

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

  test.each([NaN, Infinity, -Infinity])('ignores non-finite offset %s without poisoning valid samples', (deltaSec) => {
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
