import { describe, expect, test } from 'bun:test';
import {
  clampStep, JUDGE_MAX, JUDGE_UNIT, loadTimingPreferences, saveTimingPreferences, timingClocks,
} from '../src/timing';

const V2 = 'wmai_judgeab_v2';
const LEGACY = 'wmai_judgeab';
const BACKUP = 'wmai_judgeab_legacy_backup';
const defaults = { version: 2 as const, a: 0, b: 0, guide: false, hit: true, needsCalibration: false };

// A small storage boundary double, including read/write denial and persisted contents.
function memoryStorage(
  initial: Record<string, string> = {}, deniedReads: string[] = [], deniedWrites: string[] = [],
) {
  const data = new Map(Object.entries(initial));
  const writes: [string, string][] = [];
  const storage: Pick<Storage, 'getItem' | 'setItem'> = {
    getItem(key) {
      if (deniedReads.includes(key)) throw new Error('Storage read denied');
      return data.get(key) ?? null;
    },
    setItem(key, value) {
      if (deniedWrites.includes(key)) throw new Error('Storage write denied');
      data.set(key, value);
      writes.push([key, value]);
    },
  };
  return { storage, data, writes };
}

// Catch unit/sign mistakes and accidental coupling of B to the visual clock.
describe('timing clocks', () => {
  test('one internal 0.1 step is 1.6667 ms, not the legacy 0.5 ms', () => {
    expect(timingClocks(0, 0, 1, 0).visual * 1000).toBeCloseTo(-1.666666667, 6);
    expect(timingClocks(0, 0, 10, 0).judge).toBeCloseTo(-1 / 60, 12);
    expect(JUDGE_UNIT * 600).toBe(1);
  });

  test('offset and A move both clocks in the same direction', () => {
    const clocks = timingClocks(3, 0.2, 12, 0);
    expect(clocks.visual).toBeCloseTo(2.78, 12);
    expect(clocks.judge).toBeCloseTo(2.78, 12);
  });

  test('B moves judgment without moving the visual clock', () => {
    const clocks = timingClocks(3, 0.2, 0, 12);
    expect(clocks.visual).toBeCloseTo(2.8, 12);
    expect(clocks.judge).toBeCloseTo(2.78, 12);
  });

  test('opposite A and B cancel judgment changes but still move visuals', () => {
    const clocks = timingClocks(3, 0.2, 12, -12);
    expect(clocks.visual).toBeCloseTo(2.78, 12);
    expect(clocks.judge).toBeCloseTo(2.8, 12);
  });

  test('A alone preserves judgment error at a fixed visual reference', () => {
    // A +12 delays reaching visual time 2 by 20 ms; judgment at that
    // reference must remain 2, with the same 10 ms error to a 1.99 s note.
    const before = timingClocks(2.2, 0.2, 0, 0);
    const after = timingClocks(2.22, 0.2, 12, 0);
    expect(before.visual).toBeCloseTo(2, 12);
    expect(after.visual).toBeCloseTo(2, 12);
    expect(before.judge - 1.99).toBeCloseTo(0.01, 12);
    expect(after.judge - 1.99).toBeCloseTo(0.01, 12);
  });
});

// Catch omitted rounding, reversed limits, and nonfinite values leaking to clocks.
describe('clampStep', () => {
  test.each([
    [1.49, 1], [1.5, 2], [-1.5, -1], [-1.6, -2],
    [20, 20], [-20, -20], [20.8, 20], [-20.8, -20],
    [0, 0], [NaN, 0], [Infinity, 0], [-Infinity, 0],
  ])('normalizes %s to %s internal steps', (input, expected) => {
    expect(clampStep(input)).toBe(expected);
  });

  test('the exported step limit describes the enforced bound', () => {
    expect(clampStep(100)).toBe(JUDGE_MAX);
    expect(clampStep(-100)).toBe(-JUDGE_MAX);
  });
});

// Catch dropped settings, wrong preference keys, and unbounded persisted steps.
describe('v2 timing preferences', () => {
  test('empty storage returns defaults without writing', () => {
    const { storage, data } = memoryStorage();
    expect(loadTimingPreferences(storage)).toEqual(defaults);
    expect(data.size).toBe(0);
  });

  test('valid v2 preserves steps, guide, hit and the calibration reminder', () => {
    const prefs = { version: 2, a: 12, b: -7, guide: true, hit: false, needsCalibration: true };
    const { storage, data, writes } = memoryStorage({ [V2]: JSON.stringify(prefs), [LEGACY]: '5,6' });
    expect(loadTimingPreferences(storage)).toEqual(prefs);
    expect(data.has(BACKUP)).toBe(false);
    expect(writes).toEqual([]);
  });

  test('valid v2 does not need access to legacy storage', () => {
    const { storage } = memoryStorage({ [V2]: JSON.stringify(defaults) }, [LEGACY]);
    expect(loadTimingPreferences(storage)).toEqual(defaults);
  });

  test('out-of-range v2 integer steps are bounded without losing guide or hit', () => {
    const { storage } = memoryStorage({
      [V2]: JSON.stringify({ ...defaults, a: 99, b: -99, guide: true, hit: false }),
    });
    expect(loadTimingPreferences(storage)).toEqual({ ...defaults, a: 20, b: -20, guide: true, hit: false });
  });

  test('save writes only normalized v2 and preserves the rollback data', () => {
    const { storage, data, writes } = memoryStorage({ [LEGACY]: '9,-5', [BACKUP]: 'original' });
    saveTimingPreferences(storage, { ...defaults, a: 1.6, b: -99, guide: true, hit: false });
    expect(data.get(V2)).toBeDefined();
    expect(JSON.parse(data.get(V2)!)).toEqual({ ...defaults, a: 2, b: -20, guide: true, hit: false });
    expect(data.get(LEGACY)).toBe('9,-5');
    expect(data.get(BACKUP)).toBe('original');
    expect(writes.map(([key]) => key)).toEqual([V2]);
  });

  test('saved calibration state and feedback choices survive a reload', () => {
    const { storage } = memoryStorage();
    const prefs = { ...defaults, a: -4, b: 6, guide: true, hit: false, needsCalibration: true };
    saveTimingPreferences(storage, prefs);
    expect(loadTimingPreferences(storage)).toEqual(prefs);
  });
});

// Catch accidental legacy unit conversion, lost raw backups, and non-idempotent migration.
describe('legacy migration', () => {
  test.each(['7,-3', '0,0', '', ' raw legacy text\n'])('backs up legacy %j before resetting v2', (raw) => {
    const { storage, data, writes } = memoryStorage({ [LEGACY]: raw });
    const reset = { ...defaults, needsCalibration: true };
    expect(loadTimingPreferences(storage)).toEqual(reset);
    expect(data.get(BACKUP)).toBe(raw);
    expect(data.get(LEGACY)).toBe(raw);
    expect(data.get(V2)).toBeDefined();
    expect(JSON.parse(data.get(V2)!)).toEqual(reset);
    // Ordering is part of the durability contract, not a mock call-count check.
    expect(writes.map(([key]) => key)).toEqual([BACKUP, V2]);
    expect(loadTimingPreferences(storage)).toEqual(reset);
    expect(writes.map(([key]) => key)).toEqual([BACKUP, V2]);
  });

  test.each(['original backup', ''])('never overwrites an existing backup %j', (backup) => {
    const { storage, data, writes } = memoryStorage({ [LEGACY]: '4,5', [BACKUP]: backup });
    expect(loadTimingPreferences(storage)).toEqual({ ...defaults, needsCalibration: true });
    expect(data.get(BACKUP)).toBe(backup);
    expect(data.get(LEGACY)).toBe('4,5');
    expect(writes.map(([key]) => key)).toEqual([V2]);
  });

  test('corrupt v2 cannot hide a legacy calibration that still needs migration', () => {
    const { storage, data, writes } = memoryStorage({ [V2]: '{broken', [LEGACY]: '10,-10' });
    expect(() => loadTimingPreferences(storage)).not.toThrow();
    expect(loadTimingPreferences(storage)).toEqual({ ...defaults, needsCalibration: true });
    expect(data.get(BACKUP)).toBe('10,-10');
    expect(data.get(LEGACY)).toBe('10,-10');
    expect(JSON.parse(data.get(V2)!)).toEqual({ ...defaults, needsCalibration: true });
    expect(writes.map(([key]) => key)).toEqual([BACKUP, V2]);
  });
});

// Catch permissive schema coercion and corrupt data silently losing the reminder.
describe('invalid v2 preferences', () => {
  test.each([
    '', '{broken', 'null', '[]', '{}',
    '{"version":1,"a":2,"b":3,"guide":false,"hit":true,"needsCalibration":false}',
    '{"version":2,"a":"2","b":3,"guide":false,"hit":true,"needsCalibration":false}',
    '{"version":2,"a":0.5,"b":3,"guide":false,"hit":true,"needsCalibration":false}',
    '{"version":2,"a":0,"b":null,"guide":false,"hit":true,"needsCalibration":false}',
    '{"version":2,"a":0,"b":1e999,"guide":false,"hit":true,"needsCalibration":false}',
    '{"version":2,"a":0,"b":0,"guide":"false","hit":true,"needsCalibration":false}',
    '{"version":2,"a":0,"b":0,"guide":false,"hit":0,"needsCalibration":false}',
    '{"version":2,"a":0,"b":0,"guide":false,"hit":true}',
    '{"version":2,"a":0,"b":0,"guide":false,"hit":true,"needsCalibration":"false"}',
  ])('invalid payload %j returns a reset with a calibration reminder', (raw) => {
    const { storage, data, writes } = memoryStorage({ [V2]: raw });
    expect(() => loadTimingPreferences(storage)).not.toThrow();
    expect(loadTimingPreferences(storage)).toEqual({ ...defaults, needsCalibration: true });
    expect(data.get(V2)).toBe(raw);
    expect(writes).toEqual([]);
  });
});

// Catch startup crashes and writes that falsely mark an unbacked migration complete.
describe('storage refusal', () => {
  test.each([V2, LEGACY])('denied read of %s cannot crash startup or overwrite data', (denied) => {
    const { storage, data, writes } = memoryStorage({}, [denied]);
    expect(() => loadTimingPreferences(storage)).not.toThrow();
    expect(loadTimingPreferences(storage)).toEqual({ ...defaults, needsCalibration: true });
    expect(data.size).toBe(0);
    expect(writes).toEqual([]);
  });

  test('an unreadable backup cannot be assumed absent', () => {
    const { storage, data, writes } = memoryStorage({ [LEGACY]: '2,3', [BACKUP]: 'first' }, [BACKUP]);
    expect(() => loadTimingPreferences(storage)).not.toThrow();
    expect(loadTimingPreferences(storage)).toEqual({ ...defaults, needsCalibration: true });
    expect(data.get(BACKUP)).toBe('first');
    expect(data.has(V2)).toBe(false);
    expect(writes).toEqual([]);
  });

  test('failed backup leaves v2 unwritten even when v2 itself is writable', () => {
    const { storage, data, writes } = memoryStorage({ [LEGACY]: '2,3' }, [], [BACKUP]);
    expect(() => loadTimingPreferences(storage)).not.toThrow();
    expect(loadTimingPreferences(storage)).toEqual({ ...defaults, needsCalibration: true });
    expect(data.has(V2)).toBe(false);
    expect(data.has(BACKUP)).toBe(false);
    expect(data.get(LEGACY)).toBe('2,3');
    expect(writes).toEqual([]);
  });

  test('failed backup also leaves corrupt v2 untouched', () => {
    const { storage, data } = memoryStorage({ [V2]: '{broken', [LEGACY]: '2,3' }, [], [BACKUP]);
    expect(() => loadTimingPreferences(storage)).not.toThrow();
    expect(loadTimingPreferences(storage)).toEqual({ ...defaults, needsCalibration: true });
    expect(data.get(V2)).toBe('{broken');
    expect(data.has(BACKUP)).toBe(false);
  });

  test('failed migration v2 write keeps the backup and can be retried', () => {
    const deniedWrites = [V2];
    const { storage, data, writes } = memoryStorage({ [LEGACY]: '2,3' }, [], deniedWrites);
    expect(() => loadTimingPreferences(storage)).not.toThrow();
    expect(loadTimingPreferences(storage)).toEqual({ ...defaults, needsCalibration: true });
    expect(data.get(BACKUP)).toBe('2,3');
    expect(data.get(LEGACY)).toBe('2,3');
    expect(data.has(V2)).toBe(false);
    deniedWrites.length = 0;
    expect(loadTimingPreferences(storage)).toEqual({ ...defaults, needsCalibration: true });
    expect(JSON.parse(data.get(V2)!)).toEqual({ ...defaults, needsCalibration: true });
    expect(writes.map(([key]) => key)).toEqual([BACKUP, V2]);
  });

  test('save catches write denial without changing existing preferences or legacy keys', () => {
    const raw = JSON.stringify(defaults);
    const { storage, data } = memoryStorage({ [V2]: raw, [LEGACY]: '4,5', [BACKUP]: 'first' }, [], [V2]);
    expect(() => saveTimingPreferences(storage, { ...defaults, a: 12 })).not.toThrow();
    expect(data.get(V2)).toBe(raw);
    expect(data.get(LEGACY)).toBe('4,5');
    expect(data.get(BACKUP)).toBe('first');
  });

  test('save needs no storage reads', () => {
    const { storage, data } = memoryStorage({}, [V2, LEGACY, BACKUP]);
    saveTimingPreferences(storage, defaults);
    expect(data.get(V2)).toBeDefined();
    expect(JSON.parse(data.get(V2)!)).toEqual(defaults);
  });
});
