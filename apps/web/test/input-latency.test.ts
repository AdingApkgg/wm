import { describe, expect, it } from 'vitest';
import { LatencyRecorder, type LatencySample } from '../src/input-latency';

function sample(wait = 16): LatencySample {
  return {
    source: 'keyboard', lane: 'button', eventAt: 100, receivedAt: 101, queuedAt: 102,
    frameAt: 102 + wait, consumedAt: 104 + wait, finishedAt: 108 + wait,
    judgmentAt: 107 + wait,
    sound: { status: 'scheduled', calledAt: 105 + wait, returnedAt: 106 + wait },
  };
}

describe('software input latency diagnostics', () => {
  it('has no invented zero latency without observations', () => {
    const report = new LatencyRecorder().snapshot();
    expect(report).toMatchObject({ capacity: 512, total: 0, retained: 0, invalid: 0, unpairedSounds: 0 });
    for (const metric of Object.values(report.metrics)) {
      expect(metric).toEqual({ count: 0, p50Ms: null, p95Ms: null, maxMs: null });
    }
  });

  it('separates handler, wait-for-frame, frame dispatch, callback and scheduling-call intervals', () => {
    const recorder = new LatencyRecorder();
    recorder.record(sample());
    const report = recorder.snapshot();
    const expected = {
      handler: 1, queueWait: 16, frameDispatch: 2, eventToConsume: 20, dispatch: 4,
      dispatchToSound: 1, soundCall: 1, eventToSoundReturn: 22, judgmentCallback: 3,
    };
    for (const [key, ms] of Object.entries(expected)) {
      expect(report.metrics[key as keyof typeof expected]).toEqual({ count: 1, p50Ms: ms, p95Ms: ms, maxMs: ms });
    }
    expect(report.sources).toEqual({ keyboard: 1, pointer: 0, serial: 0 });
    expect(report.lanes).toEqual({ button: 1, area: 0 });
    expect(report.outcomes).toEqual({ scheduled: 1, unavailable: 0, 'not-running': 0, muted: 0 });
    // Actual hooks may schedule before notifying a final judgment; do not impose the reverse order.
    expect(report.metrics.dispatchToSound.maxMs!).toBeLessThan(report.metrics.judgmentCallback.maxMs!);
  });

  it('never treats muted, missing, suspended or unrelated sound callbacks as successful schedules', () => {
    const recorder = new LatencyRecorder();
    for (const status of ['muted', 'unavailable', 'not-running'] as const) {
      recorder.record({ ...sample(), source: 'serial', lane: 'area', sound: { status, calledAt: 121, returnedAt: 122 } });
    }
    const noSound = sample();
    delete noSound.sound;
    delete noSound.judgmentAt;
    recorder.record(noSound);
    recorder.unpairedSound();
    const report = recorder.snapshot();
    expect(report.outcomes).toEqual({ scheduled: 0, unavailable: 1, 'not-running': 1, muted: 1 });
    expect(report.sources).toEqual({ keyboard: 1, pointer: 0, serial: 3 });
    expect(report.metrics.dispatch.count).toBe(4);
    expect(report.metrics.judgmentCallback.count).toBe(3);
    expect(report.unpairedSounds).toBe(1);
    for (const key of ['dispatchToSound', 'soundCall', 'eventToSoundReturn'] as const) {
      expect(report.metrics[key]).toEqual({ count: 0, p50Ms: null, p95Ms: null, maxMs: null });
    }
  });

  it('keeps valid queue durations when event timestamps have an unknown or incompatible time origin', () => {
    const recorder = new LatencyRecorder();
    for (const eventAt of [NaN, Infinity, -1, 1_700_000_000_000]) recorder.record({ ...sample(), eventAt });
    const report = recorder.snapshot();
    expect(report.invalid).toBe(0);
    expect(report.invalidEventTimestamps).toBe(4);
    expect(report.metrics.queueWait.count).toBe(4);
    expect(report.metrics.eventToConsume.count).toBe(0);
    expect(report.metrics.eventToSoundReturn.count).toBe(0);
    expect(report.metrics.soundCall.count).toBe(4);
  });

  it('rejects invalid queue chronology without clamping it to a deceptively good zero', () => {
    const recorder = new LatencyRecorder();
    for (const bad of [
      { receivedAt: NaN }, { queuedAt: Infinity }, { queuedAt: 99 },
      { frameAt: 101 }, { consumedAt: 117 }, { finishedAt: 119 },
      { source: 'unknown' }, { lane: 'unknown' },
    ]) recorder.record({ ...sample(), ...bad } as LatencySample);
    const report = recorder.snapshot();
    expect(report).toMatchObject({ total: 8, retained: 0, invalid: 8 });
    expect(report.metrics.queueWait.count).toBe(0);
  });

  it('uses nearest-rank empirical quantiles, including genuine zero measurements', () => {
    const recorder = new LatencyRecorder();
    for (const wait of [100, 0, 2]) recorder.record(sample(wait));
    expect(recorder.snapshot().metrics.queueWait).toEqual({ count: 3, p50Ms: 2, p95Ms: 100, maxMs: 100 });
  });

  it('bounds retained samples while counting the full run and preserving the most recent window', () => {
    const recorder = new LatencyRecorder();
    for (let wait = 1; wait <= 600; wait++) recorder.record(sample(wait));
    const report = recorder.snapshot();
    expect(report).toMatchObject({ total: 600, retained: 512, invalid: 0 });
    expect(report.metrics.queueWait).toEqual({ count: 512, p50Ms: 344, p95Ms: 575, maxMs: 600 });
  });

  it('owns its input data and returns detached snapshots, then clears everything for a new run', () => {
    const recorder = new LatencyRecorder();
    const input = sample();
    recorder.record(input);
    recorder.unpairedSound();
    input.queuedAt = -100;
    input.sound!.returnedAt = 999;
    const before = recorder.snapshot();
    before.sources.keyboard = -1;
    before.metrics.queueWait.maxMs = -1;
    expect(recorder.snapshot().metrics.queueWait.maxMs).toBe(16);
    expect(recorder.snapshot().metrics.soundCall.maxMs).toBe(1);
    expect(recorder.snapshot().sources.keyboard).toBe(1);
    recorder.reset();
    expect(recorder.snapshot()).toMatchObject({ total: 0, retained: 0, invalid: 0, unpairedSounds: 0 });
    expect(recorder.snapshot().metrics.soundCall.count).toBe(0);
  });

  it('excludes malformed sound/callback stamps but retains independently valid frame measurements', () => {
    const recorder = new LatencyRecorder();
    recorder.record({ ...sample(), judgmentAt: 999, sound: { status: 'scheduled', calledAt: 999, returnedAt: 1000 } });
    const report = recorder.snapshot();
    expect(report.metrics.queueWait.count).toBe(1);
    expect(report.metrics.soundCall.count).toBe(0);
    expect(report.metrics.judgmentCallback.count).toBe(0);
  });
});
