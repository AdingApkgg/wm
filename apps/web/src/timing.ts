// One internal step is the UI's 0.1 unit: 1/600 s, independent of refresh rate.
export const JUDGE_UNIT = 1 / 600;
export const JUDGE_MAX = 20;

export function clampStep(n: number): number {
  return Number.isFinite(n) ? Math.max(-JUDGE_MAX, Math.min(JUDGE_MAX, Math.round(n))) : 0;
}

export function timingClocks(
  rawSec: number, offsetSec: number, aSteps: number, bSteps: number,
): { visual: number; judge: number } {
  const visual = rawSec - offsetSec - aSteps * JUDGE_UNIT;
  // Informational clock: a session that already subtracts B must not apply it twice.
  return { visual, judge: visual - bSteps * JUDGE_UNIT };
}

export interface TimingPreferences {
  version: 2;
  a: number;
  b: number;
  guide: boolean;
  hit: boolean;
  needsCalibration: boolean;
}

type TimingStorage = Pick<Storage, 'getItem' | 'setItem'>;
const PREFERENCES_KEY = 'wmai_judgeab_v2';
const LEGACY_KEY = 'wmai_judgeab';
const BACKUP_KEY = 'wmai_judgeab_legacy_backup';

function defaults(needsCalibration = false): TimingPreferences {
  return { version: 2, a: 0, b: 0, guide: false, hit: true, needsCalibration };
}

function normalized(prefs: TimingPreferences): TimingPreferences {
  return {
    version: 2, a: clampStep(prefs.a), b: clampStep(prefs.b),
    guide: prefs.guide, hit: prefs.hit, needsCalibration: prefs.needsCalibration,
  };
}

function parsePreferences(raw: string): TimingPreferences | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    const prefs = value as Partial<TimingPreferences>;
    if (prefs.version !== 2 || !Number.isInteger(prefs.a) || !Number.isInteger(prefs.b)
      || typeof prefs.guide !== 'boolean' || typeof prefs.hit !== 'boolean'
      || typeof prefs.needsCalibration !== 'boolean') return null;
    return normalized(prefs as TimingPreferences);
  } catch {
    return null;
  }
}

export function loadTimingPreferences(storage: TimingStorage): TimingPreferences {
  try {
    const raw = storage.getItem(PREFERENCES_KEY);
    if (raw !== null) {
      const prefs = parsePreferences(raw);
      if (prefs) return prefs;
    }

    const legacy = storage.getItem(LEGACY_KEY);
    // Invalid v2 without legacy is left untouched, but must not hide lost calibration.
    if (legacy === null) return defaults(raw !== null);

    const reset = defaults(true);
    // Legacy steps used a different unit. Preserve the raw text, never reinterpret it.
    // A failed backup read/write aborts before any migrated v2 can be persisted.
    if (storage.getItem(BACKUP_KEY) === null) storage.setItem(BACKUP_KEY, legacy);
    saveTimingPreferences(storage, reset);
    return reset;
  } catch {
    // Unknown stored state is not evidence that calibration or backup succeeded.
    return defaults(true);
  }
}

export function saveTimingPreferences(storage: TimingStorage, prefs: TimingPreferences): void {
  try {
    storage.setItem(PREFERENCES_KEY, JSON.stringify(normalized(prefs)));
  } catch {
    // Storage may be disabled or full; preferences still work for this session.
  }
}
