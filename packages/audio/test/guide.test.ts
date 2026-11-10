import { expect, test } from 'bun:test';
import { GuideTrack } from '../src/guide';
import { SoundBank } from '../src/sfx';

// The real scheduler runs; only the audio playback boundary records starts/cancellations.
function playback() {
  const calls: { when: number; stops: number }[] = [];
  const guide = new GuideTrack(when => {
    const call = { when, stops: 0 };
    calls.push(call);
    return { stop() { call.stops++; } };
  });
  return { guide, calls, times: () => calls.map(call => call.when) };
}

test('copies and sorts caller events, coalescing chords within one microsecond only', () => {
  const { guide, times } = playback();
  const input = [1.125, 1, 1.0000004, 1.0625, 1, 1.000004];
  guide.setEvents(input);
  expect(input).toEqual([1.125, 1, 1.0000004, 1.0625, 1, 1.000004]);
  input.splice(0, input.length, 99);
  guide.reset(1);
  guide.update(1, 10, 10);
  expect(times()).toEqual([10, 10.000004, 10.0625, 10.125]);
});

test('maps speaker song time through outputTime, skips the past, and includes context-now boundary', () => {
  const { guide, times } = playback();
  guide.setEvents([2, 2.0625, 2.125, 2.25, 2.375, 2.5]);
  guide.reset(2);
  // Output is 125ms behind rendering. No hit/input call is required.
  guide.update(2, 10, 10.125);
  expect(times()).toEqual([10.125, 10.25, 10.375]);
  guide.update(2, 10, 10.125);
  expect(times()).toEqual([10.125, 10.25, 10.375]);
  guide.update(2.125, 10.125, 10.25);
  expect(times()).toEqual([10.125, 10.25, 10.375, 10.5]);
});

test('lookahead still covers future rendering when output latency exceeds the nominal window', () => {
  const { guide, times } = playback();
  guide.setEvents([0.25, 0.5, 0.625, 0.75, 1]);
  guide.reset();
  guide.update(0, 20, 20.5);
  expect(times()).toEqual([20.5, 20.625, 20.75]);
});

test('lookahead also covers the output clock when it is ahead of context-now', () => {
  const { guide, times } = playback();
  guide.setEvents([1, 1.125, 1.25, 1.375]);
  guide.reset(1);
  guide.update(1, 10.125, 10);
  expect(times()).toEqual([10.125, 10.25, 10.375]);
});

test('a stalled frame skips missed events instead of firing a catch-up burst', () => {
  const { guide, times } = playback();
  guide.setEvents([0, 0.125, 0.25, 0.375, 0.5, 1, 1.125, 1.25]);
  guide.reset();
  guide.update(0, 10, 10);
  guide.update(1, 11, 11);
  guide.update(1, 11, 11);
  expect(times()).toEqual([10, 10.125, 10.25, 11, 11.125, 11.25]);
});

test('stop cancels sounding and future sources once; updates stay silent until reset', () => {
  const { guide, calls, times } = playback();
  guide.setEvents([0, 0.125, 0.25, 0.5]);
  guide.reset();
  guide.update(0, 10, 10);
  guide.update(0.03125, 10.03125, 10.03125); // First tick is still sounding.
  guide.stop();
  guide.stop();
  expect(calls.map(call => call.stops)).toEqual([1, 1, 1]);
  guide.update(0.5, 10.5, 10.5);
  expect(times()).toEqual([10, 10.125, 10.25]);
  guide.reset(0.5);
  guide.update(0.5, 20, 20);
  expect(times()).toEqual([10, 10.125, 10.25, 20]);
});

test('reset cancels old scheduling, seeks inclusively, and allows a rewound segment to replay', () => {
  const { guide, calls, times } = playback();
  guide.setEvents([0, 0.125, 0.25, 0.5]);
  guide.reset();
  guide.update(0, 10, 10);
  guide.reset(0.125);
  expect(calls.map(call => call.stops)).toEqual([1, 1, 1]);
  guide.update(0.125, 20, 20);
  expect(times()).toEqual([10, 10.125, 10.25, 20, 20.125]);
  guide.reset(); // Default start is zero, not the previous cursor.
  guide.update(0, 30, 30);
  expect(times()).toEqual([10, 10.125, 10.25, 20, 20.125, 30, 30.125, 30.25]);
  expect(calls.slice(0, 5).map(call => call.stops)).toEqual([1, 1, 1, 1, 1]);
});

test('replacing events cancels the old track and cannot implicitly resume a stopped track', () => {
  const { guide, calls, times } = playback();
  guide.setEvents(Object.freeze([0, 0.125]));
  guide.reset();
  guide.update(0, 10, 10);
  guide.setEvents([1]);
  expect(calls.map(call => call.stops)).toEqual([1, 1]);
  guide.update(1, 20, 20);
  expect(times()).toEqual([10, 10.125]);
  guide.reset(1);
  guide.update(1, 20, 20);
  expect(times()).toEqual([10, 10.125, 20]);
  guide.setEvents([]);
  expect(calls[2]!.stops).toBe(1);
  guide.reset();
  guide.update(0, 30, 30);
  expect(times()).toEqual([10, 10.125, 20]);
});

test('unavailable playback tokens are consumed once and never retained for cancellation', () => {
  const attempts: number[] = [];
  let stops = 0;
  const guide = new GuideTrack(when => {
    attempts.push(when);
    if (when === 10) return undefined;
    if (when === 10.125) return null;
    return { stop() { stops++; } };
  });
  guide.setEvents([0, 0.125, 0.25]);
  guide.reset();
  guide.update(0, 10, 10);
  guide.update(0, 10, 10);
  expect(attempts).toEqual([10, 10.125, 10.25]);
  guide.stop();
  expect(stops).toBe(1);
});

test('finished tokens are retired during long playback, but recent sources remain cancellable', () => {
  const { guide, calls } = playback();
  guide.setEvents(Array.from({ length: 1000 }, (_, i) => i / 8));
  guide.reset();
  for (let i = 0; i < 1000; i++) guide.update(i / 8, 10 + i / 8, 10 + i / 8);
  expect(calls).toHaveLength(1000);
  expect(calls.every(call => call.stops === 0)).toBe(true); // Retirement is not cancellation.
  guide.stop();
  const cancelled = calls.filter(call => call.stops !== 0);
  expect(cancelled.length).toBeGreaterThanOrEqual(1);
  expect(cancelled.length).toBeLessThanOrEqual(2);
  expect(cancelled.every(call => call.when >= 134.675 && call.stops === 1)).toBe(true);
  expect(calls[999]!.stops).toBe(1);
});

// Bun has no Web Audio renderer. Replace that platform boundary, not SoundBank's logic.
class AudioNodeBoundary {
  connections: AudioNodeBoundary[] = [];
  disconnects = 0;
  connect(node: AudioNodeBoundary) { this.connections.push(node); return node; }
  disconnect() { this.disconnects++; this.connections = []; }
}
class AudioParamBoundary {
  value = 1;
  setValueAtTime() {}
  exponentialRampToValueAtTime() {}
}
class SourceBoundary extends AudioNodeBoundary {
  buffer: AudioBuffer | null = null;
  frequency = new AudioParamBoundary();
  type = 'sine';
  onended: (() => void) | null = null;
  starts: number[] = [];
  stops = 0;
  start(when: number) { this.starts.push(when); }
  stop() { this.stops++; }
  finish() { this.onended?.(); }
}
class WebAudioBoundary {
  currentTime = 12;
  sampleRate = 8000;
  destination = new AudioNodeBoundary();
  sources: SourceBoundary[] = [];
  gains: (AudioNodeBoundary & { gain: AudioParamBoundary })[] = [];
  createBufferSource() { const node = new SourceBoundary(); this.sources.push(node); return node; }
  createGain() {
    const node = Object.assign(new AudioNodeBoundary(), { gain: new AudioParamBoundary() });
    this.gains.push(node);
    return node;
  }
  createOscillator() { return new SourceBoundary(); }
  createBiquadFilter() {
    return Object.assign(new AudioNodeBoundary(), {
      type: '', frequency: new AudioParamBoundary(), Q: new AudioParamBoundary(),
    });
  }
  createBuffer(_channels: number, frames: number) {
    return { getChannelData: () => new Float32Array(frames) };
  }
}
class OfflineAudioBoundary extends WebAudioBoundary {
  constructor(_channels: number, private frames: number, sampleRate: number) {
    super(); this.sampleRate = sampleRate;
  }
  async startRendering() { return { duration: this.frames / this.sampleRate } as AudioBuffer; }
}

test('SoundBank returns stoppable sources and cleans only source/temporary gain on ended', async () => {
  const original = globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext = OfflineAudioBoundary as unknown as typeof OfflineAudioContext;
  try {
    const bank = new SoundBank();
    expect(bank.play('tick')).toBeUndefined();
    const context = new WebAudioBoundary();
    const output = new AudioNodeBoundary();
    await bank.init(context as unknown as AudioContext, output as unknown as AudioNode);

    const normal = bank.play('tap'); // Existing one-argument callers remain valid.
    expect(normal).toBe(context.sources[0]);
    expect(context.sources[0]!.starts).toEqual([12]);
    expect(context.sources[0]!.connections).toEqual([output]);
    expect(context.gains).toHaveLength(0);
    context.sources[0]!.finish();
    expect(context.sources[0]!.disconnects).toBe(1);
    expect(output.disconnects).toBe(0);

    const scaled = bank.play('tick', 13, 0.4);
    expect(scaled).toBe(context.sources[1]);
    expect(context.sources[1]!.starts).toEqual([13]);
    expect(context.gains[0]!.gain.value).toBe(0.4);
    expect(context.sources[1]!.connections).toEqual([context.gains[0]!]);
    expect(context.gains[0]!.connections).toEqual([output]);
    scaled!.stop();
    expect(context.sources[1]!.stops).toBe(1);
    context.sources[1]!.finish(); // Browser dispatches ended after a stopped source finishes.
    expect(context.sources[1]!.disconnects).toBe(1);
    expect(context.gains[0]!.disconnects).toBe(1);
    expect(output.disconnects).toBe(0);
  } finally {
    globalThis.OfflineAudioContext = original;
  }
});
