import { expect, test } from 'bun:test';
import type { Note, SlideSegment } from '@wmai/chart-engine/types';
import { JudgeSession } from '../src/session';
import type { Kind, Playable } from '../src/play';

const L = { cx: 500, cy: 500, radius: 400 };
const SEG: SlideSegment[] = [{ type: '>', startPos: 1, endPos: 3 }];
const note = (kind: Kind, extra: Partial<Playable> = {}): Playable => ({
  src: {} as Note, kind, time: 2, button: 1,
  isBreak: false, isEx: false, isEach: false, ...extra,
});
const session = (notes: Playable[]) => new JudgeSession(notes, {
  layout: () => L, input: { isHeld: () => false, isAreaHeld: () => false },
}, 2);

test('tap sampling preserves early/late sign including CP without changing grades', () => {
  const s = session([note('tap'), note('tap', { time: 3 })]);
  s.advance(1, 0);
  s.pressButton(1, 1.99);
  s.pressButton(1, 3.03);
  expect(s.counts.critical).toBe(1);
  expect(s.counts.perfect).toBe(1);
  const stats = s.timing?.summary(['tap']);
  expect(stats).toMatchObject({ count: 2, fast: 1, late: 1, onTime: 0 });
  expect(stats?.avgMs).toBeCloseTo(10, 6);
  expect(stats?.stdDevMs).toBeCloseTo(20, 6);
});

test('timeout misses and real presses graded MISS do not fabricate timing samples', () => {
  const s = session([note('tap'), note('tap', { time: 3 })]);
  s.advance(1, 0);
  s.pressButton(8, 2); // Wrong button is not an observation of this note.
  s.pressButton(1, 2.14); // Inside candidate search, but outside GOOD: a genuine MISS grade.
  s.advance(3.2, 0);
  expect(s.counts.miss).toBe(2);
  expect(s.timing?.summary()).toMatchObject({ count: 0, avgMs: null, stdDevMs: null });
});

test('hold samples its head once and retains error after the body downgrades the final grade', () => {
  const s = session([note('hold', { duration: 1 })]);
  s.advance(1, 0);
  s.pressButton(1, 1.98);
  s.pressButton(1, 2.01);
  expect(s.timing?.summary(['hold'])?.avgMs).toBeCloseTo(-20, 6);
  s.advance(3.1, 0.016);
  expect(s.counts.good).toBe(1);
  expect(s.timing?.summary(['hold'])).toMatchObject({ count: 1, fast: 1, late: 0, stdDevMs: null });
  expect(s.timing?.summary(['hold'])?.avgMs).toBeCloseTo(-20, 6);
});

test('touch and touch-hold heads are recorded separately and survive late body settlement', () => {
  const s = session([
    note('touch', { area: 'B1', button: 0 }),
    note('touch-hold', { area: 'C', button: 0, duration: 1 }),
  ]);
  s.advance(1, 0);
  s.pressArea('B1', 1.98);
  s.pressArea('C', 2.025);
  s.pressArea('C', 2.04);
  s.advance(3.1, 0.016);
  expect(s.timing?.summary(['touch'])?.avgMs).toBeCloseTo(-20, 6);
  expect(s.timing?.summary(['touch-hold'])?.avgMs).toBeCloseTo(25, 6);
  expect(s.timing?.summary()).toMatchObject({ count: 2, fast: 1, late: 1 });
});

test('slide timing retains signed early tail completion while grading stays early-free', () => {
  const s = session([note('slide', { slideSegs: SEG, slideDelay: 0, slideDur: 1 })]);
  s.advance(1, 0);
  for (const area of s.traceAreas(0)) s.pressArea(area, 2.6);
  expect(s.counts.critical).toBe(1);
  s.pressArea('A3', 2.7);
  expect(s.timing?.summary(['slide'])).toMatchObject({ count: 1, fast: 1, late: 0 });
  expect(s.timing?.summary(['slide'])?.avgMs).toBeCloseTo(-400, 6);
});

test('B is subtracted once and rewinding never duplicates an already sampled note', () => {
  const s = session([note('tap')]);
  s.lateSec = 0.04;
  s.advance(1, 0);
  s.pressButton(1, 2.06);
  s.advance(1, 0);
  s.pressButton(1, 2.06);
  expect(s.timing?.summary()).toMatchObject({ count: 1, late: 1 });
  expect(s.timing?.summary()?.avgMs).toBeCloseTo(20, 6);
  expect(session([note('tap')]).timing?.summary()?.count).toBe(0);
});
