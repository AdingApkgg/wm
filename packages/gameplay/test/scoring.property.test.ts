import { describe, expect, test } from 'vitest';
import * as fc from 'fast-check';
import type { ButtonPosition, TapNote } from '@wmai/chart-engine/types';
import { propertyOptions } from '../../../test/property-options.ts';
import type { Playable } from '../src/play';
import { breakExtra, downgrade, grade, SLIDE_WIN, WIN, WIN_TOUCH } from '../src/scoring';
import { JudgeSession, type JudgeHooks } from '../src/session';
import type { Judgment } from '../src/types';

const GRADES: Judgment[] = ['critical', 'perfect', 'great', 'good', 'miss'];
const judgment = fc.constantFrom(...GRADES);
// Microsecond resolution, bounded to one second: finite, nonnegative, useful for all three tables.
const error = fc.integer({ min: 0, max: 1_000_000 }).map(us => us / 1_000_000);
const steps = fc.integer({ min: 0, max: 12 });

function oneTap(button: ButtonPosition, hooks: JudgeHooks): JudgeSession {
  // Complete engine source note, not an empty object cast to Note or an invalid random chart.
  const src: TapNote = {
    type: 'tap', position: button, timing: 8, timingMs: 4000,
    measure: 2, positionInMeasure: 0, scale: 1, bpm: 120,
  };
  const playable: Playable = {
    src, kind: 'tap', time: 2, button, isBreak: false, isEx: false, isEach: false,
  };
  return new JudgeSession([playable], {
    layout: () => ({ cx: 500, cy: 500, radius: 400 }),
    input: { isHeld: () => false, isAreaHeld: () => false },
    hooks,
  }, 2);
}

function publicScore(session: JudgeSession) {
  return {
    counts: { ...session.counts }, achievement: session.achievement(), dx: session.dxScore,
    combo: session.currentCombo, bestCombo: session.bestCombo, settled: session.settled,
  };
}

// These literal rewards describe this project's design, not arcade BREAK rules.
const REWARDS: Record<Judgment, { achievement: number; dx: number; combo: number }> = {
  critical: { achievement: 100, dx: 3, combo: 1 },
  perfect: { achievement: 100, dx: 2, combo: 1 },
  great: { achievement: 80, dx: 1, combo: 1 },
  good: { achievement: 50, dx: 0, combo: 1 },
  miss: { achievement: 0, dx: 0, combo: 0 },
};

describe('scoring properties (existing gameplay rules)', () => {
  // Catches swapped branches and inverted comparisons; anchors reject constant-grade implementations.
  test('a larger nonnegative timing error never improves grade in any window table', () => {
    fc.assert(fc.property(error, error, (a, b) => {
      const [smaller, larger] = a <= b ? [a, b] : [b, a];
      for (const win of [WIN, WIN_TOUCH, SLIDE_WIN]) {
        expect(GRADES.indexOf(grade(larger, win))).toBeGreaterThanOrEqual(GRADES.indexOf(grade(smaller, win)));
        expect(grade(0, win)).toBe('critical');
        expect(grade(1, win)).toBe('miss');
        for (const j of ['critical', 'perfect', 'great', 'good'] as const) {
          expect(grade(win[j], win)).toBe(j);
          expect(GRADES.indexOf(grade(win[j] + 0.000001, win))).toBeGreaterThan(GRADES.indexOf(j));
        }
      }
    }), propertyOptions());
  });

  // Catches wrapping, upgrading, ignoring steps, dropping past GOOD and reviving MISS.
  test('nonnegative downgrades compose and saturate at good while miss remains miss', () => {
    fc.assert(fc.property(judgment, steps, steps, (j, a, b) => {
      const result = downgrade(j, a);
      expect(result).toBe(GRADES[j === 'miss' ? 4 : Math.min(3, GRADES.indexOf(j) + a)]);
      expect(downgrade(result, b)).toBe(downgrade(j, a + b));
      expect(downgrade(j, 0)).toBe(j);
      expect(downgrade('miss', a + b)).toBe('miss');
      expect(downgrade('good', a + b)).toBe('good');
    }), propertyOptions());
  });

  // Catches bonus inflation, accidental grade reward mixing and reversed PERFECT distance tiers.
  test('break extras stay within one point and perfect bonus never increases with error', () => {
    fc.assert(fc.property(error, error, (a, b) => {
      const [smaller, larger] = a <= b ? [a, b] : [b, a];
      for (const j of GRADES) {
        const bonus = breakExtra(j, a);
        expect(bonus).toBeGreaterThanOrEqual(0);
        expect(bonus).toBeLessThanOrEqual(1);
      }
      expect(breakExtra('perfect', larger)).toBeLessThanOrEqual(breakExtra('perfect', smaller));
      expect(breakExtra('perfect', a)).toBe(a <= 0.033335 ? 0.75 : 0.5);
      for (const [j, bonus] of [['critical', 1], ['great', 0.4], ['good', 0.3], ['miss', 0]] as const) {
        expect(breakExtra(j, a)).toBe(bonus);
      }
      expect(breakExtra('perfect', 0.033335)).toBe(0.75);
      expect(breakExtra('perfect', 0.033336)).toBe(0.5);
    }), propertyOptions());
  });

  // Catches missing judged guards: exercise real settle, hooks, counters, rewards and timeout cleanup.
  test('duplicate presses in one tap window score and notify exactly once', () => {
    fc.assert(fc.property(
      fc.constantFrom<ButtonPosition>(1, 2, 3, 4, 5, 6, 7, 8),
      fc.integer({ min: -140, max: 140 }),
      fc.array(fc.integer({ min: 0, max: 9 }), { maxLength: 30 }),
      (button, offsetMs, extraOffsets) => {
        const singleJudgments: Judgment[] = [];
        const duplicateJudgments: Judgment[] = [];
        const single = oneTap(button, { onJudgment: (_note, j) => singleJudgments.push(j) });
        const effects = { consume: 0, sound: 0, combos: [] as number[] };
        const duplicate = oneTap(button, {
          onJudgment: (_note, j) => duplicateJudgments.push(j),
          onConsume: () => { effects.consume++; },
          onSound: () => { effects.sound++; },
          onCombo: combo => effects.combos.push(combo),
        });
        single.advance(1, 0);
        duplicate.advance(1, 0);
        const at = 2 + offsetMs / 1000;
        single.pressButton(button, at);
        duplicate.pressButton(button, at);
        duplicate.pressButton(button, at); // An exact duplicate, even when extraOffsets is empty.
        for (const dt of [...extraOffsets].sort((a, b) => a - b)) duplicate.pressButton(button, at + dt / 1000);
        single.advance(2.2, 0.016);
        duplicate.advance(2.2, 0.016);

        expect(singleJudgments).toHaveLength(1);
        expect(duplicateJudgments).toEqual(singleJudgments);
        const j = singleJudgments[0];
        const reward = REWARDS[j];
        expect(effects).toEqual({ consume: 1, sound: 1, combos: [reward.combo] });
        expect(publicScore(duplicate)).toEqual(publicScore(single));
        expect(publicScore(duplicate)).toEqual({
          counts: Object.fromEntries(GRADES.map(g => [g, g === j ? 1 : 0])),
          achievement: reward.achievement, dx: reward.dx,
          combo: reward.combo, bestCombo: reward.combo, settled: true,
        });
      },
    ), propertyOptions());
  });
});
