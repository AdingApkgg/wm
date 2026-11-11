import { describe, expect, test } from 'vitest';
import { JudgeSession, type Playable, type TimingSummary } from '@wmai/gameplay';
import type { Note } from '@wmai/chart-engine/types';
import type { ResultTimingReport, RunSettings } from '../src/result-timing';
import { calibrationAdvice, type CalibrationBlock, type CalibrationGoal } from '../src/calibration-advice';
import { JUDGE_UNIT, timingClocks } from '../src/timing';

const empty = (): TimingSummary => ({
  count: 0, fast: 0, late: 0, onTime: 0, avgMs: null, stdDevMs: null,
});
function summary(count = 40, avgMs = 10, stdDevMs = 5): TimingSummary {
  return { count, fast: avgMs < 0 ? count : 0, late: avgMs > 0 ? count : 0,
    onTime: avgMs === 0 ? count : 0, avgMs, stdDevMs };
}
function report(goal: CalibrationGoal = 'rhythm'): ResultTimingReport {
  return {
    groups: { tap: empty(), hold: empty(), 'slide-head': empty(), touch: empty(),
      'touch-hold': empty(), slide: empty() },
    keys: summary(), total: empty(), keyNoteCount: 40,
    settings: { a: 0.3, b: -0.4, offsetMs: 12, speed: 7.5, guide: false, hit: true,
      calibrationGoal: goal },
    complete: true, settingsChanged: false, interrupted: false,
  };
}
function blocked(r: ResultTimingReport, reason: CalibrationBlock, current?: RunSettings) {
  const result = calibrationAdvice(r, current);
  expect(result.status).toBe('blocked');
  expect(result.reasons).toContain(reason);
  expect(result.candidate).toBeNull();
  expect(result.deltaSteps).toBe(0);
  return result;
}
function freezeDeep<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}

// Catches reversing either sign, selecting the wrong axis, and fitting all of AVG.
describe('single-axis conservative steps', () => {
  test.each([
    ['rhythm', 10, 'A', 0.3, 0.4, 1],
    ['rhythm', -10, 'A', 0.3, 0.2, -1],
    ['visual', 10, 'B', -0.4, -0.3, 1],
    ['visual', -10, 'B', -0.4, -0.5, -1],
  ] as const)('%s AVG %s selects %s by one internal step', (goal, avg, axis, start, next, step) => {
    const r = report(goal);
    r.keys = summary(40, avg, 5);
    expect(calibrationAdvice(r)).toEqual({ status: 'step', goal, axis, reasons: [],
      sampleCount: 40, avgMs: avg, stdDevMs: 5, current: start, candidate: next, deltaSteps: step });
  });

  test.each([0, -0, 1, -1, JUDGE_UNIT * 1000, -JUDGE_UNIT * 1000,
    JUDGE_UNIT * 1000 + 1e-12])('AVG %s is inside the inclusive one-step deadband', (avg) => {
    const r = report('visual');
    r.keys = summary(40, avg);
    expect(calibrationAdvice(r)).toMatchObject({ status: 'hold', goal: 'visual', axis: 'B',
      current: -0.4, candidate: -0.4, deltaSteps: 0, reasons: [] });
  });

  test.each([1.667, -1.667])('AVG %s just outside deadband still moves only one step', (avg) => {
    const r = report();
    r.keys = summary(40, avg);
    expect(calibrationAdvice(r)).toMatchObject({ status: 'step',
      candidate: avg > 0 ? 0.4 : 0.2, deltaSteps: avg > 0 ? 1 : -1 });
  });

  test.each([
    [1.9, 30, 'step', 2, 1], [-1.9, -30, 'step', -2, -1],
    [2, 10, 'limit', null, 0], [-2, -10, 'limit', null, 0],
    [2, -10, 'step', 1.9, -1], [-2, 10, 'step', -1.9, 1],
    [2, 0, 'hold', 2, 0],
  ] as const)('axis %s AVG %s returns %s without clamping', (start, avg, status, candidate, deltaSteps) => {
    const r = report('visual');
    r.settings.b = start;
    r.keys = summary(40, avg);
    expect(calibrationAdvice(r)).toMatchObject({ status, current: start, candidate, deltaSteps, reasons: [] });
  });

  test('accepts floating arithmetic noise at quantization, range, bias and sigma boundaries', () => {
    const r = report();
    r.settings.a = 0.1 + 0.2;
    r.keys = summary(30, 30 + 1e-12, 30 + 1e-12);
    r.keyNoteCount = 30;
    expect(calibrationAdvice(r)).toMatchObject({ status: 'step', candidate: 0.4 });
    r.settings.a = 2 + 1e-14;
    expect(calibrationAdvice(r)).toMatchObject({ status: 'limit', candidate: null });
  });

  test('uses only keys, never the all-kind summary or per-kind averages', () => {
    const r = report();
    r.total = summary(400, -99, 100);
    r.groups.touch = summary(360, -120, 90);
    expect(calibrationAdvice(r)).toMatchObject({ status: 'step', sampleCount: 40, avgMs: 10,
      stdDevMs: 5, candidate: 0.4 });
  });
});

// Each mutation below must remove all candidates, even when other gates pass.
describe('trial provenance and quality gates', () => {
  test.each([
    ['incomplete', (r: ResultTimingReport) => { r.complete = false; }],
    ['interrupted', (r: ResultTimingReport) => { r.interrupted = true; }],
    ['settings-changed', (r: ResultTimingReport) => { r.settingsChanged = true; }],
    ['guide-enabled', (r: ResultTimingReport) => { r.settings.guide = true; }],
    ['unstable', (r: ResultTimingReport) => { r.keys.stdDevMs = 30.001; }],
    ['large-bias', (r: ResultTimingReport) => { r.keys.avgMs = 30.001; }],
    ['large-bias', (r: ResultTimingReport) => { r.keys.avgMs = -30.001; }],
  ] as const)('blocks %s', (reason, mutate) => {
    const r = report();
    mutate(r);
    blocked(r, reason);
  });

  test('missing interruption provenance cannot certify a continuous labelled trial', () => {
    const r = report();
    delete r.interrupted;
    blocked(r, 'invalid-data');
  });

  test('ordinary play cannot be retrospectively labelled by current settings', () => {
    const r = report();
    delete r.settings.calibrationGoal;
    const result = blocked(r, 'unlabelled', { ...r.settings, calibrationGoal: 'visual' });
    expect(result.goal).toBeNull();
    expect(result.axis).toBeNull();
    expect(result.current).toBeNull();
    expect(result.reasons).not.toContain('current-settings-changed');
  });

  test.each([0, 1, 29])('N=%s is a normal insufficient sample, not bad null metadata', (count) => {
    const r = report();
    r.keys = count === 0 ? empty() : { ...summary(count), stdDevMs: count === 1 ? null : 5 };
    r.keyNoteCount = count;
    const result = blocked(r, 'few-samples');
    expect(result.reasons).not.toContain('invalid-data');
    expect(result.sampleCount).toBe(count);
    expect(result.avgMs).toBe(count === 0 ? null : 10);
    expect(result.stdDevMs).toBe(count < 2 ? null : 5);
  });

  test('coverage includes missed heads: 90% passes, less than 90% blocks', () => {
    const r = report();
    r.keys = summary(36);
    r.keyNoteCount = 40;
    expect(calibrationAdvice(r).status).toBe('step');
    r.keys = summary(35);
    blocked(r, 'low-coverage');
  });

  test('collects independent reasons without leaking a candidate', () => {
    const r = report();
    r.complete = false;
    r.interrupted = r.settingsChanged = r.settings.guide = true;
    r.keys = summary(29, 31, 31);
    r.keyNoteCount = 40;
    expect([...blocked(r, 'incomplete').reasons].sort()).toEqual([
      'few-samples', 'guide-enabled', 'incomplete', 'interrupted', 'large-bias',
      'low-coverage', 'settings-changed', 'unstable',
    ].sort());
  });
});

describe('malformed metadata never becomes actionable', () => {
  test.each([
    ['count', -1], ['count', 30.5], ['count', NaN], ['count', Infinity],
    ['fast', -1], ['fast', 0.5], ['late', Infinity], ['onTime', NaN], ['onTime', 1],
    ['avgMs', null], ['avgMs', NaN], ['avgMs', Infinity], ['avgMs', -Infinity],
    ['stdDevMs', null], ['stdDevMs', NaN], ['stdDevMs', Infinity], ['stdDevMs', -0.001],
  ] as const)('invalid key %s=%s', (field, value) => {
    const r = report();
    Object.assign(r.keys, { [field]: value });
    blocked(r, 'invalid-data');
  });

  test.each([undefined, null, -1, 39, 40.5, NaN, Infinity])('invalid or unknown keyNoteCount=%s', (count) => {
    const r = report();
    Object.assign(r, { keyNoteCount: count });
    blocked(r, 'invalid-data');
  });

  test.each([
    ['a', NaN], ['a', Infinity], ['a', 2.0001], ['a', -2.0001], ['a', 0.31],
    ['b', NaN], ['b', Infinity], ['b', -2.1], ['b', 2.1], ['b', -0.45],
    ['offsetMs', NaN], ['offsetMs', Infinity], ['speed', NaN], ['speed', Infinity],
    ['guide', 0], ['hit', 1], ['calibrationGoal', 'other'],
    ['buttonCue', 0], ['buttonCue', 1], ['buttonCue', 'false'], ['buttonCue', 'true'],
    ['buttonCue', null], ['buttonCue', {}], ['buttonCue', []],
  ] as const)('invalid start setting %s=%s', (field, value) => {
    const r = report();
    Object.assign(r.settings, { [field]: value });
    blocked(r, 'invalid-data');
  });

  test.each(['complete', 'settingsChanged', 'interrupted'] as const)('invalid provenance flag %s', (field) => {
    const r = report();
    Object.assign(r, { [field]: 'false' });
    blocked(r, 'invalid-data');
  });
});

describe('current snapshot and readonly contract', () => {
  test.each([
    ['a', 0.4], ['b', -0.3], ['offsetMs', 13], ['speed', 8], ['guide', true], ['hit', false],
    ['buttonCue', true],
  ] as const)('current %s mismatch blocks rather than re-basing the result', (field, value) => {
    const r = report();
    const current = { ...r.settings, [field]: value };
    blocked(r, 'current-settings-changed', current);
  });

  test.each([
    [undefined, undefined], [undefined, false], [false, undefined], [false, false], [true, true],
  ] as const)('start cue=%s and current cue=%s preserve the same readonly advice', (startCue, currentCue) => {
    const r = report();
    const expected = calibrationAdvice(r);
    if (startCue !== undefined) r.settings.buttonCue = startCue;
    const current = { ...r.settings, calibrationGoal: 'visual' as const };
    if (currentCue === undefined) delete current.buttonCue;
    else current.buttonCue = currentCue;
    freezeDeep(r);
    freezeDeep(current);
    const before = JSON.stringify({ r, current });
    expect(calibrationAdvice(r, current)).toEqual(expected);
    expect(JSON.stringify({ r, current })).toBe(before);
  });

  test.each([
    [undefined, true], [false, true], [true, false], [true, undefined],
  ] as const)('start cue=%s to current cue=%s blocks reuse of the old baseline', (startCue, currentCue) => {
    const r = report();
    if (startCue !== undefined) r.settings.buttonCue = startCue;
    const current = { ...r.settings };
    if (currentCue === undefined) delete current.buttonCue;
    else current.buttonCue = currentCue;
    freezeDeep(r);
    freezeDeep(current);
    const before = JSON.stringify({ r, current });
    expect(blocked(r, 'current-settings-changed', current).reasons).toEqual(['current-settings-changed']);
    expect(JSON.stringify({ r, current })).toBe(before);
  });

  test('only reads the existing settings plus button cue, ignores a changed current goal and freezes every path', () => {
    const r = freezeDeep(report('rhythm'));
    const current = freezeDeep({ ...r.settings, calibrationGoal: 'visual' as const });
    const before = JSON.stringify({ r, current });
    expect(calibrationAdvice(r, current)).toMatchObject({ status: 'step', axis: 'A', candidate: 0.4 });
    expect(JSON.stringify({ r, current })).toBe(before);
    const bad = report();
    bad.settings.guide = true;
    blocked(freezeDeep(bad), 'guide-enabled', current);
    const hold = report();
    hold.keys = summary(40, 0);
    expect(calibrationAdvice(freezeDeep(hold)).status).toBe('hold');
    const limit = report();
    limit.settings.a = 2;
    expect(calibrationAdvice(freezeDeep(limit)).status).toBe('limit');
  });
});

// Real sessions consume visual, then subtract B themselves; never pass judge twice.
function trial(settings: RunSettings, rawHit: (noteTime: number) => number, misses = 0) {
  const notes: Playable[] = Array.from({ length: 40 }, (_, index) => ({
    src: {} as Note, kind: 'tap', time: index + 2, button: 1,
    isBreak: false, isEx: false, isEach: false,
  }));
  const session = new JudgeSession(notes, {
    layout: () => ({ cx: 500, cy: 500, radius: 400 }),
    input: { isHeld: () => false, isAreaHeld: () => false },
  }, 2);
  session.lateSec = settings.b * 10 * JUDGE_UNIT;
  for (const [index, note] of notes.entries()) {
    const raw = index < misses ? note.time + 0.3 : rawHit(note.time);
    const clock = timingClocks(raw, settings.offsetMs / 1000, settings.a * 10, settings.b * 10);
    session.advance(clock.visual - 0.5, 0);
    if (index >= misses) session.pressButton(1, clock.visual);
    session.advance(clock.visual + 0.4, 0);
  }
  const r = report(settings.calibrationGoal!);
  r.settings = { ...settings };
  r.keys = session.timing.summary(['tap', 'hold', 'slide-head']);
  r.groups = session.timing.byKind();
  r.total = session.timing.summary();
  return { report: r, misses: session.counts.miss };
}

describe('counterfactual advice through real timingClocks and Session B', () => {
  test.each([10, -10])('fixed music reference AVG %s improves only by the advised A step', (bias) => {
    const s = report('rhythm').settings;
    // Hand chosen raw time at the old settings: offset 12 ms, A +5 ms, B -6.6667 ms.
    const hit = (note: number) => note + 0.012 + 0.005 - 1 / 150 + bias / 1000;
    const before = trial(s, hit).report;
    expect(before.keys.avgMs!).toBeCloseTo(bias, 8);
    const advice = calibrationAdvice(before);
    expect(advice).toMatchObject({ status: 'step', axis: 'A' });
    const next = { ...s, a: advice.candidate! };
    expect(next.b).toBe(-0.4);
    expect(next.offsetMs).toBe(12);
    const after = trial(next, hit).report;
    expect(after.keys.avgMs!).toBeCloseTo(bias > 0 ? 8.333333333 : -8.333333333, 8);
    expect(Math.abs(after.keys.avgMs!)).toBeLessThan(Math.abs(before.keys.avgMs!));
  });

  test.each([10, -10])('fixed visual reference AVG %s improves by B, not A', (bias) => {
    const s = report('visual').settings;
    // The same rendered instant follows A: visual = note + old B + bias.
    const hit = (settings: RunSettings) => (note: number) =>
      note + 0.012 + settings.a / 60 - 1 / 150 + bias / 1000;
    const before = trial(s, hit(s)).report;
    expect(before.keys.avgMs!).toBeCloseTo(bias, 8);
    const advice = calibrationAdvice(before);
    expect(advice).toMatchObject({ status: 'step', axis: 'B' });
    const next = { ...s, b: advice.candidate! };
    expect(next.a).toBe(0.3);
    expect(next.offsetMs).toBe(12);
    const after = trial(next, hit(next)).report;
    expect(after.keys.avgMs!).toBeCloseTo(bias > 0 ? 8.333333333 : -8.333333333, 8);
    const wrongAxis = { ...s, a: s.a + (bias > 0 ? 0.1 : -0.1) };
    expect(trial(wrongAxis, hit(wrongAxis)).report.keys.avgMs!).toBeCloseTo(bias, 8);
  });

  test('apparently tight survivors cannot hide a MISS-truncated key population', () => {
    const s = report('rhythm').settings;
    const hit = (note: number) => note + 0.012 + 0.005 - 1 / 150 + 0.010;
    const run = trial(s, hit, 5);
    expect(run.misses).toBe(5);
    expect(run.report.keys.count).toBe(35);
    expect(run.report.keys.avgMs!).toBeCloseTo(10, 8);
    expect(run.report.keys.stdDevMs!).toBeCloseTo(0, 8);
    blocked(run.report, 'low-coverage');
  });
});
