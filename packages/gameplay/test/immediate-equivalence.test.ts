import { isDeepStrictEqual } from 'node:util';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { parseMaidata } from '../src/chart';
import { InputManager } from '../src/input';
import { buildPlayables } from '../src/play';
import type { Kind } from '../src/play';
import { JudgeSession } from '../src/session';
import type { Area } from '../src/areas';
import type { Judgment } from '../src/types';

const LAYOUT = { cx: 500, cy: 500, radius: 400 };
const KINDS: Kind[] = ['tap', 'hold', 'slide-head', 'slide', 'touch', 'touch-hold'];
const EMPTY_TIMING = { count: 0, fast: 0, late: 0, onTime: 0, avgMs: null, stdDevMs: null };
// Display-only literals below use rounding; these values NEVER enter admission.
const round = (n: number) => Number(n.toFixed(6));
const WALL_ORIGIN = 1_000;
// Same expression as Game at its default speed 6; not an event-time spawn shortcut.
const APPROACH = 2250 / (6 * ((2 / 3) * 0.9)) / 1000;

afterEach(() => vi.unstubAllGlobals());

function notesFrom(body: string) {
  const set = parseMaidata(`&title=Immediate dispatch experiment
&wholebpm=120
&first=0
&inote_5=
${body}
E
`);
  expect(set.difficulties).toHaveLength(1);
  const { chart, timing } = set.difficulties[0]!;
  return buildPlayables(chart, timing);
}

type Step = { at: number; visual?: number } & (
  | { frame: true }
  | { key: string; down: boolean }
  | { area: Area; down: boolean });

/** Real input queues/held state and real session. Only DOM event targets are supplied.
 * By default wall→song is affine; explicit visual samples can model output-clock drift.
 * Both paths get identical event timestamps, frame times, and visual clock samples.
 * No spawn/timeout/hold update is allowed at input time (not even advance(t, 0)).
 */
function run(body: string, steps: Step[], mode: 'raf' | 'immediate') {
  const target = new EventTarget();
  vi.stubGlobal('window', target);
  const canvas = Object.assign(new EventTarget(), { style: { touchAction: '' } });
  const input = new InputManager();
  input.init(canvas as unknown as HTMLCanvasElement, () => LAYOUT);
  const notes = notesFrom(body);
  const judgments: { kind: Kind; button: number; area: Area | null; time: number;
    grade: Judgment; early: boolean; absDelta: number }[] = [];
  const combos: number[] = [];
  const heldChanges: { kind: Kind; held: boolean }[] = [];
  const session = new JudgeSession(notes, {
    layout: () => LAYOUT,
    input,
    hooks: {
      onJudgment: (n, grade, early, absDelta) => judgments.push({
        kind: n.kind, button: n.button, area: n.area ?? null, time: n.time,
        grade, early, absDelta,
      }),
      onCombo: combo => combos.push(combo),
      onHeldChange: (n, held) => heldChanges.push({ kind: n.kind, held }),
    },
  }, APPROACH);
  const flush = (wall: number, visual: number) => {
    const songTime = (at: number) => visual - (WALL_ORIGIN + wall * 1000 - at) / 1000;
    for (const p of input.flushButtons()) session.pressButton(p.value, songTime(p.at));
    for (const p of input.flushAreas()) session.pressArea(p.value, songTime(p.at));
  };
  const snapshot = () => ({
    counts: { ...session.counts }, achievement: session.achievement(),
    dx: session.dxScore, dxMax: session.dxMax,
    currentCombo: session.currentCombo, bestCombo: session.bestCombo,
    settled: session.settled,
    timing: Object.fromEntries(KINDS.map(kind => [kind, session.timing.summary([kind])])),
    histograms: Object.fromEntries(KINDS.map(kind => {
      const h = session.timing.histogram([kind]);
      return [kind, { count: h.count, underflow: h.underflow, overflow: h.overflow,
        nonzeroBins: h.bins.flatMap((count, index) => count ? [[index, count]] : []),
      }];
    })),
    judgments: [...judgments], combos: [...combos], heldChanges: [...heldChanges],
    // This is the planned geometry, not an internal progress index. Settlement is checked separately.
    traces: notes.flatMap((n, i) => n.kind === 'slide' ? [{ index: i, areas: session.traceAreas(i) }] : []),
  });
  // Separate presentation copies: admission consumes ONLY untouched raw snapshots.
  const displaySnapshot = (raw: ReturnType<typeof snapshot>) => ({
    ...raw, achievement: round(raw.achievement),
    timing: Object.fromEntries(Object.entries(raw.timing).map(([kind, summary]) => [kind, {
      ...summary,
      avgMs: summary.avgMs === null ? null : round(summary.avgMs),
      stdDevMs: summary.stdDevMs === null ? null : round(summary.stdDevMs),
    }])),
    judgments: raw.judgments.map(j => ({ ...j, absDelta: round(j.absDelta) })),
  });
  const rawFrames: ReturnType<typeof snapshot>[] = [];
  const live: object[] = [];
  let previousFrame: number | undefined;
  let previousStep = -Infinity;
  for (const step of steps) {
    expect(step.at).toBeGreaterThanOrEqual(previousStep);
    previousStep = step.at;
    if ('frame' in step) {
      // Original RAF contract: ALL buttons, then ALL areas, THEN advance.
      const now = WALL_ORIGIN + step.at * 1000;
      flush(step.at, step.visual ?? step.at);
      session.advance(step.visual ?? step.at, Math.min(0.1, (now - (previousFrame || now)) / 1000));
      previousFrame = now;
      rawFrames.push(snapshot());
    } else {
      if ('key' in step) {
        const event = new Event(step.down ? 'keydown' : 'keyup');
        Object.defineProperties(event, {
          code: { value: step.key }, timeStamp: { value: WALL_ORIGIN + step.at * 1000 },
        });
        target.dispatchEvent(event);
      } else if (step.down) input.panelDown(step.area, WALL_ORIGIN + step.at * 1000);
      else input.panelUp(step.area);
      live.push({ at: step.at,
        buttons: Array.from({ length: 8 }, (_, i) => input.isHeld(i + 1)),
        areas: ['A1', 'B1', 'A2', 'C'].map(area => input.isAreaHeld(area as Area)),
      });
      // Naive proposal: each physical event drains buttons→areas synchronously.
      if (mode === 'immediate') flush(step.at, step.visual ?? step.at);
    }
  }
  const rawFinal = snapshot();
  return { rawFrames, rawFinal, frames: rawFrames.map(displaySnapshot),
    live, final: displaySnapshot(rawFinal), notes };
}

const ORDER_CHART = '(120){16}8,A1,2,';
const ORDER_STEPS: Step[] = [
  { at: -0.1, frame: true },
  { at: 0, key: 'KeyQ', down: true },
  { at: 0.01, frame: true },
  { at: 0.02, key: 'KeyQ', down: false },
  { at: 0.24, frame: true },
  { at: 0.265, key: 'KeyW', down: true }, // Touch +140 ms: accepted candidate, grade MISS.
  { at: 0.266, key: 'KeyE', down: true }, // Different lane tap +16 ms: CRITICAL.
  { at: 0.28, frame: true },
];

/** Experiment-only gate: any RAW frame/final/live-state difference REJECTS admission,
 * including ULP differences. No rounding, epsilon comparison, or display copies here.
 * A green unsafe characterization is evidence AGAINST rollout, not an equivalence pass.
 */
function admission(raf: ReturnType<typeof run>, candidate: ReturnType<typeof run>) {
  return { admitted: isDeepStrictEqual(raf.rawFrames, candidate.rawFrames)
    && isDeepStrictEqual(raf.rawFinal, candidate.rawFinal)
    && isDeepStrictEqual(raf.live, candidate.live) };
}

/* Recorded RED (Vitest start 17:08:40, real run, exit 1):
 * bun run test --project unit packages/gameplay/test/immediate-equivalence.test.ts
 * temporary equivalence probe: expect(immediate.final).toEqual(raf.final)
 * Expected RAF: currentCombo=0, bestCombo=2, combos=[1,2,0].
 * Received immediate: currentCombo=1, bestCombo=1, combos=[1,0,1].
 * onJudgment RAF: tap8 CRITICAL -> tap2 CRITICAL (+16 ms) -> A1 MISS (+140 ms).
 * Immediate: tap8 CRITICAL -> A1 MISS (+140 ms) -> tap2 CRITICAL (+16 ms).
 * Both: critical=2, miss=1, achievement=66.666667, DX=6/9; timing unchanged.
 * Second RED (Vitest start 17:11:30, same command, exit 1; 4 other tests passed):
 * temporary clock equivalence probe: expect(immediate.final).toEqual(raf.final)
 * Event wall=1000 ms visual=note+0.0166; frame wall=1016 ms visual=note+0.0328.
 * RAF compensated error=0.0168: PERFECT, DX=2, timing avg=16.8 ms, bin=40.
 * Immediate error=0.0166: CRITICAL, DX=3, timing avg=16.6 ms, bin=39.
 * Achievement=100 and current/bestCombo=1/1 for both. WIN is unchanged.
 * These are supplied non-affine clock samples, NOT a measured browser-clock trace.
 * No production fix: final unsafe characterizations below reject admission.
 */
describe('real JudgeSession immediate-dispatch admission experiment', () => {
  // Break caught: reordering cross-lane settlements can reset combo before the next tap.
  test('unsafe: rejects per-event dispatch that reorders accepted MISS and CRITICAL', () => {
    const raf = run(ORDER_CHART, ORDER_STEPS, 'raf');
    const immediate = run(ORDER_CHART, ORDER_STEPS, 'immediate');
    expect(raf.notes.map(n => [n.kind, n.time, n.button, n.area ?? null])).toEqual([
      ['tap', 0, 8, null], ['touch', 0.125, 0, 'A1'], ['tap', 0.25, 2, null],
    ]);
    expect(admission(raf, immediate)).toEqual({ admitted: false });
    expect(immediate.live).toEqual(raf.live);
    const first = { kind: 'tap', button: 8, area: null, time: 0,
      grade: 'critical', early: false, absDelta: 0 };
    const tap = { kind: 'tap', button: 2, area: null, time: 0.25,
      grade: 'critical', early: false, absDelta: 0.016 };
    const touch = { kind: 'touch', button: 0, area: 'A1', time: 0.125,
      grade: 'miss', early: false, absDelta: 0.14 };
    expect(raf.final).toMatchObject({
      counts: { critical: 2, perfect: 0, great: 0, good: 0, miss: 1 },
      achievement: 66.666667, dx: 6, dxMax: 9, settled: true,
      currentCombo: 0, bestCombo: 2, combos: [1, 2, 0], judgments: [first, tap, touch],
    });
    expect(immediate.final).toMatchObject({
      counts: { critical: 2, perfect: 0, great: 0, good: 0, miss: 1 },
      achievement: 66.666667, dx: 6, dxMax: 9, settled: true,
      currentCombo: 1, bestCombo: 1, combos: [1, 0, 1], judgments: [first, touch, tap],
    });
    for (const result of [raf, immediate]) {
      expect(result.final.timing).toEqual({
        tap: { count: 2, fast: 0, late: 1, onTime: 1, avgMs: 8, stdDevMs: 8 },
        hold: EMPTY_TIMING, 'slide-head': EMPTY_TIMING, slide: EMPTY_TIMING,
        touch: EMPTY_TIMING, 'touch-hold': EMPTY_TIMING,
      });
      expect(result.final.histograms.tap).toEqual({
        count: 2, underflow: 0, overflow: 0, nonzeroBins: [[36, 1], [39, 1]],
      });
    }
  });

  // Break caught: assuming independent output-clock samples are strictly affine to wall time.
  test('unsafe: rejects non-affine clock samples crossing the original CRITICAL boundary', () => {
    const steps: Step[] = [
      { at: -0.1, visual: -0.1, frame: true },
      { at: 0, visual: 0.0166, key: 'KeyW', down: true }, // Actual DOM wall timestamp 1000 ms.
      { at: 0.016, visual: 0.0328, frame: true }, // Wall 1016 ms; RAF judges +16.8 ms.
      { at: 0.1, visual: 0.1168, frame: true },
    ];
    const raf = run('(120){4}1,', steps, 'raf');
    const immediate = run('(120){4}1,', steps, 'immediate');
    expect(raf.notes.map(n => [n.kind, n.time])).toEqual([['tap', 0]]);
    expect(admission(raf, immediate)).toEqual({ admitted: false });
    expect(immediate.live).toEqual(raf.live);
    expect(raf.final).toMatchObject({
      counts: { critical: 0, perfect: 1, great: 0, good: 0, miss: 0 },
      achievement: 100, dx: 2, dxMax: 3, currentCombo: 1, bestCombo: 1, settled: true,
      combos: [1], judgments: [
        { kind: 'tap', button: 1, area: null, time: 0, grade: 'perfect', early: false, absDelta: 0.0168 },
      ],
    });
    expect(immediate.final).toMatchObject({
      counts: { critical: 1, perfect: 0, great: 0, good: 0, miss: 0 },
      achievement: 100, dx: 3, dxMax: 3, currentCombo: 1, bestCombo: 1, settled: true,
      combos: [1], judgments: [
        { kind: 'tap', button: 1, area: null, time: 0, grade: 'critical', early: false, absDelta: 0.0166 },
      ],
    });
    expect(raf.final.timing).toEqual({
      tap: { count: 1, fast: 0, late: 1, onTime: 0, avgMs: 16.8, stdDevMs: null },
      hold: EMPTY_TIMING, 'slide-head': EMPTY_TIMING, slide: EMPTY_TIMING,
      touch: EMPTY_TIMING, 'touch-hold': EMPTY_TIMING,
    });
    expect(immediate.final.timing).toEqual({
      tap: { count: 1, fast: 0, late: 1, onTime: 0, avgMs: 16.6, stdDevMs: null },
      hold: EMPTY_TIMING, 'slide-head': EMPTY_TIMING, slide: EMPTY_TIMING,
      touch: EMPTY_TIMING, 'touch-hold': EMPTY_TIMING,
    });
    expect(raf.final.histograms.tap).toEqual({ count: 1, underflow: 0, overflow: 0, nonzeroBins: [[40, 1]] });
    expect(immediate.final.histograms.tap).toEqual({ count: 1, underflow: 0, overflow: 0, nonzeroBins: [[39, 1]] });
  });

  // Break caught: moving hold integration to input callbacks changes the original sampled body ratio.
  test('nonzero hold bodies retain frame-sampled integration and the same tail downgrade', () => {
    const steps: Step[] = [
      { at: -0.1, frame: true },
      { at: 0, key: 'KeyW', down: true }, { at: 0, area: 'C', down: true },
      { at: 0, frame: true }, { at: 0.1, frame: true }, { at: 0.2, frame: true },
      { at: 0.21, key: 'KeyW', down: false }, { at: 0.21, area: 'C', down: false },
      { at: 0.3, frame: true }, { at: 0.4, frame: true },
      { at: 0.5, frame: true }, { at: 0.6, frame: true },
    ];
    const body = '(120){4}1h[4:1]/Ch[4:1],'; // Both bodies last 0.5 seconds.
    const raf = run(body, steps, 'raf');
    const immediate = run(body, steps, 'immediate');
    expect(admission(raf, immediate)).toEqual({ admitted: true });
    for (const result of [raf, immediate]) {
      // Existing frames at 0/.1/.2 each contribute .1 s: .3/.5 = .6, two-step downgrade.
      expect(result.rawFinal).toMatchObject({
        counts: { critical: 0, perfect: 0, great: 2, good: 0, miss: 0 },
        achievement: 80, dx: 2, currentCombo: 2, bestCombo: 2, settled: true,
      });
      expect(result.rawFinal.heldChanges.filter(change => change.held)).toHaveLength(6);
      expect(result.rawFinal.judgments).toMatchObject([
        { kind: 'hold', grade: 'great' }, { kind: 'touch-hold', grade: 'great' },
      ]);
    }
  });

  // Break caught: snapshotting held at keydown, or integrating at input time, hides release loss.
  test('keyup before the first frame preserves short hold and touch-hold tail downgrades', () => {
    const body = '(120){4}1h[16:1]/Ch[16:1],';
    const steps: Step[] = [
      { at: -0.1, frame: true },
      { at: 0, key: 'KeyW', down: true },
      { at: 0, area: 'C', down: true },
      { at: 0.005, key: 'KeyW', down: false },
      { at: 0.005, area: 'C', down: false },
      { at: 0.01, frame: true },
      { at: 0.1, frame: true },
      { at: 0.125, frame: true },
    ];
    const raf = run(body, steps, 'raf');
    const immediate = run(body, steps, 'immediate');
    expect(raf.notes.map(n => [n.kind, n.time, n.duration])).toEqual([
      ['hold', 0, 0.125], ['touch-hold', 0, 0.125],
    ]);
    expect(admission(raf, immediate)).toEqual({ admitted: true });
    for (const result of [raf, immediate]) {
      expect(result.live.at(-1)).toEqual({ at: 0.005,
        buttons: [false, false, false, false, false, false, false, false],
        areas: [false, false, false, false],
      });
      expect(result.frames[1]!.judgments).toEqual([]); // Heads sampled; tails not settled yet.
      expect(result.final).toMatchObject({
        counts: { critical: 0, perfect: 0, great: 0, good: 2, miss: 0 },
        achievement: 50, dx: 0, dxMax: 6, currentCombo: 2, bestCombo: 2, settled: true,
        combos: [1, 2],
        judgments: [
          { kind: 'hold', button: 1, area: null, time: 0, grade: 'good', early: false, absDelta: 0 },
          { kind: 'touch-hold', button: 0, area: 'C', time: 0, grade: 'good', early: false, absDelta: 0 },
        ],
      });
      expect(result.final.heldChanges.every(change => !change.held)).toBe(true);
      expect(result.final.timing).toEqual({
        tap: EMPTY_TIMING, 'slide-head': EMPTY_TIMING, slide: EMPTY_TIMING, touch: EMPTY_TIMING,
        hold: { count: 1, fast: 0, late: 0, onTime: 1, avgMs: 0, stdDevMs: null },
        'touch-hold': { count: 1, fast: 0, late: 0, onTime: 1, avgMs: 0, stdDevMs: null },
      });
    }
  });

  // Break caught: dropping/reordering area presses or finishing a partially covered trace.
  test('a slide prefix remains unsettled and the complete trace preserves early tail timing', () => {
    const body = '(120){4}1-5[4:1],'; // Head 0, delay 0.5, body 0.5, tail 1.0 s.
    const steps: Step[] = [
      { at: -0.1, frame: true },
      { at: 0, key: 'KeyW', down: true }, // A1, B1 cover the beginning, not the whole track.
      { at: 0.01, frame: true },
      { at: 0.02, key: 'KeyW', down: false },
      { at: 0.6, area: 'C', down: true },
      { at: 0.61, frame: true },
      { at: 0.62, area: 'C', down: false },
      { at: 0.65, area: 'B5', down: true },
      { at: 0.66, area: 'B5', down: false },
      { at: 0.7, area: 'A5', down: true },
      { at: 0.71, frame: true },
      { at: 1.6, frame: true },
    ];
    const raf = run(body, steps, 'raf');
    const immediate = run(body, steps, 'immediate');
    expect(raf.notes.map(n => [n.kind, n.time, n.slideDelay ?? null, n.slideDur ?? null])).toEqual([
      ['slide-head', 0, null, null], ['slide', 0, 0.5, 0.5],
    ]);
    expect(admission(raf, immediate)).toEqual({ admitted: true });
    for (const result of [raf, immediate]) {
      expect(result.frames[0]!.traces).toEqual([{ index: 1, areas: ['A1', 'B1', 'C', 'B5', 'A5'] }]);
      expect(result.frames[2]).toMatchObject({ settled: false, counts: { critical: 1, miss: 0 } });
      expect(result.frames[2]!.timing.slide).toEqual(EMPTY_TIMING);
      expect(result.frames[2]!.judgments).toEqual([
        { kind: 'slide-head', button: 1, area: null, time: 0, grade: 'critical', early: false, absDelta: 0 },
      ]);
      expect(result.final).toMatchObject({
        counts: { critical: 2, perfect: 0, great: 0, good: 0, miss: 0 },
        achievement: 100, dx: 6, dxMax: 6, currentCombo: 2, bestCombo: 2,
        settled: true, combos: [1, 2], traces: [{ index: 1, areas: [] }],
        judgments: [
          { kind: 'slide-head', button: 1, area: null, time: 0, grade: 'critical', early: false, absDelta: 0 },
          { kind: 'slide', button: 1, area: null, time: 0, grade: 'critical', early: true, absDelta: 0 },
        ],
      });
      expect(result.final.timing).toEqual({
        tap: EMPTY_TIMING, hold: EMPTY_TIMING, touch: EMPTY_TIMING, 'touch-hold': EMPTY_TIMING,
        'slide-head': { count: 1, fast: 0, late: 0, onTime: 1, avgMs: 0, stdDevMs: null },
        slide: { count: 1, fast: 1, late: 0, onTime: 0, avgMs: -300, stdDevMs: null },
      });
      expect(result.final.histograms.slide).toEqual({ count: 1, underflow: 1, overflow: 0, nonzeroBins: [] });
    }
  });

  // Break caught: a seemingly harmless advance(eventTime, 0) would spawn and accept this tap.
  test('a long frame crossing spawn does not sneak an advance into input dispatch', () => {
    const body = '(120){1},1,'; // Tap at 2 s, still unspawned at the initial -0.1 s frame.
    const steps: Step[] = [
      { at: -0.1, frame: true },
      { at: 2, key: 'KeyW', down: true },
      { at: 2.01, frame: true },
      { at: 2.2, frame: true },
    ];
    const raf = run(body, steps, 'raf');
    const immediate = run(body, steps, 'immediate');
    expect(raf.notes.map(n => [n.kind, n.time])).toEqual([['tap', 2]]);
    expect(admission(raf, immediate)).toEqual({ admitted: true });
    for (const result of [raf, immediate]) {
      expect(result.frames[1]!.judgments).toEqual([]); // Both flush BEFORE spawn at 2.01.
      expect(result.final).toMatchObject({
        counts: { critical: 0, perfect: 0, great: 0, good: 0, miss: 1 },
        achievement: 0, dx: 0, dxMax: 3, currentCombo: 0, bestCombo: 0,
        settled: true, combos: [0],
        judgments: [{ kind: 'tap', button: 1, area: null, time: 2, grade: 'miss', early: false, absDelta: 0.15 }],
      });
      expect(result.final.timing).toEqual({ tap: EMPTY_TIMING, hold: EMPTY_TIMING,
        'slide-head': EMPTY_TIMING, slide: EMPTY_TIMING, touch: EMPTY_TIMING, 'touch-hold': EMPTY_TIMING });
    }
  });
});
