import { prepareAudioEvents } from '@wmai/chart-engine/core/audio/AudioManager';
import type { Difficulty } from '@wmai/gameplay';

/** Chart-driven guide clicks, separate from the judge's input-driven hit sounds. */
export function guideTimes(difficulty: Pick<Difficulty, 'chart' | 'timing'>): number[] {
  return prepareAudioEvents(difficulty.chart.notes)
    .filter(e => e.hasBaseSound || e.hasTouchSound || e.hasHoldEndSound || e.hasTouchHoldEndSound)
    .map(e => difficulty.timing.toSec(e.timeMs));
}
