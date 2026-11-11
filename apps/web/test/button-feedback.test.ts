import { describe, expect, it } from 'vitest';
import { ButtonCueStatistics } from '../src/button-feedback';

describe('independent input cue statistics', () => {
  it('does not invent zero latency without successful cue scheduling', () => {
    const stats = new ButtonCueStatistics();
    expect(stats.snapshot()).toMatchObject({ total: 0, scheduled: 0, dropped: 0, failed: 0, retained: 0 });
    expect(stats.snapshot().eventToReturn).toEqual({ count: 0, p50Ms: null, p95Ms: null, maxMs: null });
    stats.record(100, 101, 102, 'not-running');
    stats.record(100, 101, 102, 'unavailable');
    expect(stats.snapshot()).toMatchObject({ total: 2, scheduled: 0, dropped: 1, failed: 1, retained: 0 });
    expect(stats.snapshot().call.count).toBe(0);
  });

  it('measures cue calls separately using unrounded supplied timestamps', () => {
    const stats = new ButtonCueStatistics();
    stats.record(100, 100.25, 100.75, 'scheduled');
    expect(stats.snapshot()).toMatchObject({ total: 1, scheduled: 1, retained: 1 });
    expect(stats.snapshot().eventToReturn).toEqual({ count: 1, p50Ms: 0.75, p95Ms: 0.75, maxMs: 0.75 });
    expect(stats.snapshot().call).toEqual({ count: 1, p50Ms: 0.5, p95Ms: 0.5, maxMs: 0.5 });
  });

  it('excludes unknown raw event origins without discarding the independent call duration', () => {
    const stats = new ButtonCueStatistics();
    for (const at of [NaN, Infinity, -1, 5000]) stats.record(at, 100, 101, 'scheduled');
    const report = stats.snapshot();
    expect(report).toMatchObject({ total: 4, scheduled: 4, invalidEventTimestamps: 4, retained: 4 });
    expect(report.eventToReturn.count).toBe(0);
    expect(report.call).toEqual({ count: 4, p50Ms: 1, p95Ms: 1, maxMs: 1 });
    stats.record(0, 0, 0, 'scheduled'); // An explicit serial receipt timestamp of zero is known.
    expect(stats.snapshot().eventToReturn).toEqual({ count: 1, p50Ms: 0, p95Ms: 0, maxMs: 0 });
  });

  it('does not turn reversed or nonfinite call stamps into a good zero result', () => {
    const stats = new ButtonCueStatistics();
    for (const [calledAt, returnedAt] of [[NaN, 101], [100, Infinity], [102, 101], [-1, 101]]) {
      stats.record(99, calledAt, returnedAt, 'scheduled');
    }
    expect(stats.snapshot()).toMatchObject({ total: 4, scheduled: 4, invalidCalls: 4, retained: 0 });
    expect(stats.snapshot().call.count).toBe(0);
  });

  it('keeps only the latest 512 successful calls while retaining full-run outcome counters', () => {
    const stats = new ButtonCueStatistics();
    for (let delay = 1; delay <= 600; delay++) stats.record(0, delay, delay, 'scheduled');
    const report = stats.snapshot();
    expect(report).toMatchObject({ total: 600, scheduled: 600, retained: 512 });
    expect(report.eventToReturn).toEqual({ count: 512, p50Ms: 344, p95Ms: 575, maxMs: 600 });
  });

  it('returns detached values and starts each run empty', () => {
    const stats = new ButtonCueStatistics();
    stats.record(10, 11, 12, 'scheduled');
    const before = stats.snapshot();
    before.call.count = -1;
    before.eventToReturn.maxMs = -1;
    expect(stats.snapshot().call.count).toBe(1);
    expect(stats.snapshot().eventToReturn.maxMs).toBe(2);
    stats.reset();
    expect(stats.snapshot()).toMatchObject({ total: 0, scheduled: 0, dropped: 0, failed: 0, retained: 0 });
    expect(stats.snapshot().eventToReturn.count).toBe(0);
  });
});
