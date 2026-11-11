import type { ResultTimingReport, RunSettings } from './result-timing';
import { JUDGE_MAX, JUDGE_UNIT } from './timing';

export type CalibrationGoal = 'rhythm' | 'visual';
export type CalibrationBlock =
  | 'unlabelled' | 'incomplete' | 'interrupted' | 'settings-changed'
  | 'guide-enabled' | 'few-samples' | 'low-coverage' | 'unstable'
  | 'large-bias' | 'invalid-data' | 'current-settings-changed';

export type CalibrationAdvice = {
  status: 'blocked' | 'hold' | 'step' | 'limit';
  goal: CalibrationGoal | null;
  axis: 'A' | 'B' | null;
  reasons: CalibrationBlock[];
  sampleCount: number;
  avgMs: number | null;
  stdDevMs: number | null;
  /** Display frames, not internal steps. */
  current: number | null;
  candidate: number | null;
  deltaSteps: -1 | 0 | 1;
};

// Only absorb floating arithmetic noise, not a meaningful sub-step setting/bias.
const EPSILON = 1e-9;
const CURRENT_FIELDS = ['a', 'b', 'offsetMs', 'speed', 'guide', 'hit'] as const;
const nonnegativeInteger = (value: number): boolean => Number.isInteger(value) && value >= 0;
function validAxis(value: number): boolean {
  const steps = value * 10;
  return Number.isFinite(value) && Math.abs(steps) <= JUDGE_MAX + EPSILON
    && Math.abs(steps - Math.round(steps)) <= EPSILON;
}

/**
 * Wmai's conservative trial policy, NOT an arcade calibration standard.
 * Reads the start snapshot only; callers must explicitly label a trial before play.
 * delta = raw - offset - A - B - note. Fixed music reference -> A; fixed
 * visual reference follows A already -> B. Positive AVG increases that axis.
 */
export function calibrationAdvice(report: ResultTimingReport, current?: RunSettings): CalibrationAdvice {
  const s = report.settings;
  const keys = report.keys;
  const goal = s.calibrationGoal === 'rhythm' || s.calibrationGoal === 'visual'
    ? s.calibrationGoal : null;
  const axis = goal === 'rhythm' ? 'A' : goal === 'visual' ? 'B' : null;
  const axisValue = axis === 'A' ? s.a : axis === 'B' ? s.b : null;
  const reasons: CalibrationBlock[] = [];
  const result: CalibrationAdvice = {
    status: 'blocked', goal, axis, reasons,
    sampleCount: nonnegativeInteger(keys.count) ? keys.count : 0,
    avgMs: keys.count > 0 && Number.isFinite(keys.avgMs) ? keys.avgMs : null,
    stdDevMs: keys.count >= 2 && Number.isFinite(keys.stdDevMs) && keys.stdDevMs! >= 0
      ? keys.stdDevMs : null,
    current: axisValue !== null && validAxis(axisValue) ? Math.round(axisValue * 10) / 10 : null,
    candidate: null, deltaSteps: 0,
  };

  if (goal === null) reasons.push('unlabelled');
  if (report.complete === false) reasons.push('incomplete');
  if (report.interrupted === true) reasons.push('interrupted');
  if (report.settingsChanged === true) reasons.push('settings-changed');
  if (s.guide === true) reasons.push('guide-enabled');

  const validCount = nonnegativeInteger(keys.count);
  const validNoteCount = report.keyNoteCount !== undefined
    && nonnegativeInteger(report.keyNoteCount) && report.keyNoteCount >= keys.count;
  const validCounts = validCount && [keys.fast, keys.late, keys.onTime].every(nonnegativeInteger)
    && keys.fast + keys.late + keys.onTime === keys.count;
  const validAvg = keys.avgMs === null ? keys.count === 0 : Number.isFinite(keys.avgMs);
  const validSigma = keys.stdDevMs === null ? keys.count < 2
    : Number.isFinite(keys.stdDevMs) && keys.stdDevMs >= 0;
  const validSettings = validAxis(s.a) && validAxis(s.b)
    && Number.isFinite(s.offsetMs) && Number.isFinite(s.speed)
    && typeof s.guide === 'boolean' && typeof s.hit === 'boolean'
    && (s.buttonCue === undefined || typeof s.buttonCue === 'boolean')
    && (s.calibrationGoal === undefined || goal !== null);
  const validFlags = typeof report.complete === 'boolean' && typeof report.settingsChanged === 'boolean'
    && typeof report.interrupted === 'boolean';
  if (!validCounts || !validNoteCount || !validAvg || !validSigma || !validSettings || !validFlags) {
    reasons.push('invalid-data');
  }
  if (validCount && keys.count < 30) reasons.push('few-samples');
  if (validCount && validNoteCount && report.keyNoteCount! > 0
    && keys.count / report.keyNoteCount! < 0.9 - EPSILON) reasons.push('low-coverage');
  if (result.stdDevMs !== null && result.stdDevMs > 30 + EPSILON) reasons.push('unstable');
  if (result.avgMs !== null && Math.abs(result.avgMs) > 30 + EPSILON) reasons.push('large-bias');

  // Compare exactly and never goal; only legacy missing button cue is equivalent to off.
  if (current !== undefined && (CURRENT_FIELDS.some((field) => current[field] !== s[field])
    || (current.buttonCue ?? false) !== (s.buttonCue ?? false))) {
    reasons.push('current-settings-changed');
  }
  if (reasons.length > 0) return result;

  // All gates passed: the selected setting and the sampled average are now valid.
  const startSteps = Math.round(result.current! * 10);
  if (Math.abs(result.avgMs!) <= JUDGE_UNIT * 1000 + EPSILON) {
    return { ...result, status: 'hold', candidate: result.current };
  }
  const deltaSteps = result.avgMs! > 0 ? 1 : -1;
  const nextSteps = startSteps + deltaSteps;
  if (Math.abs(nextSteps) > JUDGE_MAX) return { ...result, status: 'limit' };
  return { ...result, status: 'step', candidate: nextSteps / 10, deltaSteps };
}
