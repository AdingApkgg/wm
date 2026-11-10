import { expect, test } from 'bun:test';
import type { Difficulty } from '@wmai/gameplay';
import { chartTiming } from '@wmai/gameplay';
import { guideTimes } from '../src/guide-events';

// The renderer stores a 2000ms lead-in at 120 BPM; &first adds 125ms back.
// A chord must produce one guide click, while hold endings remain audible.
test('guide times remove the engine lead-in, respect first, merge chords and exclude headless tracks', () => {
  const chart = {
    bpm: 120, firstMs: 125,
    notes: [
      { type: 'tap', timingMs: 2000 },
      { type: 'tap', timingMs: 2000 },
      { type: 'hold-start', timingMs: 2500 },
      { type: 'hold-end', timingMs: 3000 },
      { type: 'touch', timingMs: 3500 },
      { type: 'slide', timingMs: 4000, isHeadless: true },
      { type: 'slide', timingMs: 4500, isHeadless: false },
    ],
  } as unknown as Difficulty['chart'];
  expect(guideTimes({ chart, timing: chartTiming(chart) })).toEqual([0.125, 0.625, 1.125, 1.625, 2.625]);
});
