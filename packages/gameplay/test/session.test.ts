import { describe, expect, test } from 'bun:test';
import type {
  ButtonPosition, Chart as MceChart, Note as MceNote, SlideSegment,
} from '@wmai/chart-engine/types';
import { JudgeSession } from '../src/session';
import { buildPlayables, chartTiming } from '../src/play';
import type { Layout } from '../src/slide';

const LAYOUT: Layout = { cx: 500, cy: 500, radius: 400 };
const BPM = 120;
/** One clockwise segment 1 → 3 — the shape the slide trace is sampled off. */
const SEG: SlideSegment[] = [{ type: '>', startPos: 1, endPos: 3 }];

/** Notes are given in beats; at 120 BPM a beat is 0.5 s and the engine leads in one measure. */
const chart = (notes: Partial<MceNote>[]): MceChart =>
  ({ bpm: BPM, firstMs: 0, notes, timingEvents: [] }) as unknown as MceChart;

const build = (notes: Partial<MceNote>[]) => {
  const c = chart(notes);
  return buildPlayables(c, chartTiming(c));
};

/** `beat` is chart position, so beat 4 is audio time 0 — one measure of lead-in is stripped. */
const tap = (beat: number, position: ButtonPosition = 1) => ({
  type: 'tap' as const, timingMs: beat * 500, timing: beat, position,
});
const slide = (beat: number): Partial<MceNote> => ({
  type: 'slide', timingMs: beat * 500, timing: beat, position: 1,
  slideSegments: SEG, durationMs: 1000, allSlideSegments: [SEG], allDurationMs: [1000], allDelayMs: [0],
});

function session(notes: ReturnType<typeof build>, held = new Set<number>()) {
  const log: string[] = [];
  const s = new JudgeSession(
    notes,
    { layout: () => LAYOUT, input: { isHeld: (b) => held.has(b), isAreaHeld: () => false } },
    2,
  );
  s.options.hooks = {
    onJudgment: (n, j) => log.push(`${n.kind}:${j}`),
    onConsume: (n) => log.push(`gone:${n.kind}`),
  };
  return { s, log };
}

describe('tap judging', () => {
  test('a press on the head is critical and advances the combo', () => {
    const { s, log } = session(build([tap(8)]));            // audio time 2 s
    s.advance(0, 0.016);
    const t = s.noteAt(0)!.time;
    s.pressButton(1, t);
    expect(t).toBe(2);
    expect(s.counts.critical).toBe(1);
    expect(s.bestCombo).toBe(1);
    expect(log).toContain('tap:critical');
    expect(log).toContain('gone:tap');
  });

  test('a press on the wrong button judges nothing', () => {
    const { s } = session(build([tap(8)]));
    s.advance(0, 0.016);
    s.pressButton(2, s.noteAt(0)!.time);
    expect(s.counts.critical).toBe(0);
  });

  test('a late press degrades, and one past the window is a miss', () => {
    const { s } = session(build([tap(8), tap(10)]));
    s.advance(0, 0.016);
    s.pressButton(1, s.noteAt(0)!.time + 0.09);              // +90 ms: inside, but a late grade
    expect(s.counts.critical).toBe(0);
    expect(s.counts.good + s.counts.great + s.counts.perfect).toBe(1);
    s.advance(s.noteAt(1)!.time, 0.016);
    s.pressButton(1, s.noteAt(1)!.time - 0.3);               // -300 ms: too early to register
    expect(s.counts.miss).toBe(0);
    s.advance(s.noteAt(1)!.time + 0.16, 0.016);              // and then it times out
    expect(s.counts.miss).toBe(1);
  });

  test('a note nobody touches misses once its window closes', () => {
    const { s } = session(build([tap(8)]));
    s.advance(s.noteAt(0)!.time + 0.16, 0.016);
    expect(s.counts.miss).toBe(1);
    expect(s.settled).toBe(true);
  });
});

test('a missed slide head leaves its independently judged track visible', () => {
  const { s } = session(build([slide(8)]));
  const consumed: string[] = [];
  s.options.hooks = {
    onConsume: (n, headOnly) => consumed.push(`${n.kind}:${headOnly ? 'head' : 'whole'}`),
  };
  s.advance(2.16, 0.016);
  expect(s.counts.miss).toBe(1);
  expect(consumed).toEqual(['slide-head:head']);
  expect(s.settled).toBe(false);
  s.advance(3.6, 0.016);
  expect(consumed).toEqual(['slide-head:head', 'slide:whole']);
  expect(s.counts.miss).toBe(2);
});

describe('hold judgement', () => {
  /* four beats long: two seconds of body */
  const hold = (): Partial<MceNote>[] => [
    { type: 'hold-start', timingMs: 4000, timing: 8, position: 1, duration: 4, bpm: BPM },
  ];

  test('holding the body the whole way keeps the head grade', () => {
    const held = new Set([1]);
    const { s } = session(build(hold()), held);
    s.advance(0, 0.016);
    const t0 = s.noteAt(0)!.time;
    s.pressButton(1, t0);
    for (let t = t0; t <= t0 + 2.1; t += 0.016) s.advance(t, 0.016);
    expect(s.counts.critical).toBe(1);
  });

  test('letting go early downgrades instead of missing outright', () => {
    const held = new Set([1]);
    const { s } = session(build(hold()), held);
    s.advance(0, 0.016);
    const t0 = s.noteAt(0)!.time;
    s.pressButton(1, t0);
    held.clear();                                            // release right after the head
    for (let t = t0; t <= t0 + 2.1; t += 0.016) s.advance(t, 0.016);
    expect(s.counts.miss).toBe(0);
    expect(s.counts.critical).toBe(0);
  });

  test('never touching the head misses the hold', () => {
    const { s } = session(build(hold()));
    for (let t = 0; t <= s.noteAt(0)!.time + 2.1; t += 0.016) s.advance(t, 0.016);
    expect(s.counts.miss).toBe(1);
  });
});

describe('slide tracing', () => {
  test('tracing the sensors in order settles the track cleanly', () => {
    const { s, log } = session(build([slide(8)]));
    s.advance(0, 0.016);
    const t = s.noteAt(0)!.time;
    s.pressButton(1, t);
    const areas = s.traceAreas(1);                           // index 1 is the track, 0 the star head
    expect(areas.length).toBeGreaterThan(2);
    for (const a of areas) s.pressArea(a, t);
    expect(s.counts.miss).toBe(0);
    expect(log).toContain('slide:critical');
  });

  test('ignoring the track misses it', () => {
    const { s } = session(build([slide(8)]));
    s.advance(0, 0.016);
    s.pressButton(1, s.noteAt(0)!.time);
    s.advance(s.noteAt(0)!.time + 2, 0.016);
    expect(s.counts.miss).toBe(1);
  });

  test('a late trace still settles, with a lesser grade', () => {
    const { s } = session(build([slide(8)]));
    s.advance(0, 0.016);
    const t = s.noteAt(0)!.time;
    s.pressButton(1, t);
    for (const a of s.traceAreas(1)) s.pressArea(a, t + 1.4);  // 400 ms after the tail
    expect(s.counts.miss).toBe(0);
    expect(s.counts.critical).toBe(1);                        // the star head only
  });
});

describe('achievement and clear type', () => {
  test('every note critical is 100% AP+', () => {
    const beats = [8, 10, 12];
    const { s } = session(build(beats.map((b) => tap(b))));
    beats.forEach((_, i) => {
      s.advance(s.noteAt(i)!.time, 0.016);
      s.pressButton(1, s.noteAt(i)!.time);
    });
    expect(s.achievement()).toBeCloseTo(100, 5);
    expect(s.clearType()).toBe('AP+');
    expect(s.dxScore).toBe(9);
  });

  test('a single miss still clears but breaks FC and the combo', () => {
    const beats = [8, 10, 12, 14, 16, 18];
    const { s } = session(build(beats.map((b) => tap(b))));
    for (const i of [0, 1, 2, 3, 4]) {
      s.advance(s.noteAt(i)!.time, 0.016);
      s.pressButton(1, s.noteAt(i)!.time);
    }
    const last = s.noteAt(5)!.time;
    s.advance(last + 0.16, 0.016);                            // the last one goes untouched
    expect(s.counts.miss).toBe(1);
    expect(s.currentCombo).toBe(0);
    /* 5 of 6 notes at full credit is over the 80% clear line, but a miss blocks FC */
    expect(s.clearType()).toBe('CLEAR');
  });

  test('an unfinished run still reports FAILED', () => {
    const { s } = session(build([tap(8)]));
    expect(s.clearType()).toBe('FAILED');
  });
});

describe('judgment tuning B', () => {
  test('a late press becomes critical once the judged instant is shifted by it', () => {
    const { s } = session(build([tap(8)]));
    s.advance(1, 0.016);
    const t = s.noteAt(0)!.time;
    s.pressButton(1, t + 0.04);
    expect(s.counts.great).toBe(1);
  });

  test('lateSec moves the judged instant, not the note', () => {
    const { s } = session(build([tap(8)]));
    s.lateSec = 0.04;
    s.advance(1, 0.016);
    const t = s.noteAt(0)!.time;
    expect(t).toBe(2);
    s.pressButton(1, t + 0.04);
    expect(s.counts.critical).toBe(1);
  });

  test('a negative shift pulls the instant earlier, so an early press scores', () => {
    const { s } = session(build([tap(8)]));
    s.lateSec = -0.04;
    s.advance(1, 0.016);
    const t = s.noteAt(0)!.time;
    s.pressButton(1, t - 0.04);
    expect(s.counts.critical).toBe(1);
  });

  test('the shift also moves the miss deadline', () => {
    const { s } = session(build([tap(8)]));
    s.lateSec = 0.1;
    const t = s.noteAt(0)!.time;
    s.advance(t + 0.15 + 0.05, 0.016);       // 50 ms past the window, 100 ms into the shift
    expect(s.counts.miss).toBe(0);
    s.advance(t + 0.15 + 0.11, 0.016);
    expect(s.counts.miss).toBe(1);
  });
});
