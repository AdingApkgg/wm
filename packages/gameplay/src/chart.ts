/**
 * Chart loading: the engine's own simai parser, plus the gameplay view of each difficulty.
 * The engine `Chart` is handed to the renderer as-is; `notes` is what the judge works on.
 */
import { getAvailableDifficulties, parseSimaiChart } from '@wmai/chart-engine/core/parser/SimaiParser';
import { TimingTimeline } from '@wmai/chart-engine/core/timing/TimingTimeline';
import type { Chart as MceChart, ChartDifficulty } from '@wmai/chart-engine/types';
import { type Playable, type Timing, buildPlayables, chartTiming } from './play';

const DIFF_LABELS: Record<number, string> = {
  1: 'Easy', 2: 'Basic', 3: 'Advanced', 4: 'Expert', 5: 'Master', 6: 'Re:Master',
};

export interface Difficulty {
  index: number;
  label: string;
  level: string;
  designer: string;
  chart: MceChart;
  timing: Timing;
  timeline: TimingTimeline;
  notes: Playable[];
}

export interface ChartSet {
  title: string;
  artist: string;
  bpm: number;
  difficulties: Difficulty[];
}

/** Parse a `maidata.txt`; difficulties that fail are skipped so one bad chart cannot sink a set. */
export function parseMaidata(content: string): ChartSet {
  const available = getAvailableDifficulties(content);
  const difficulties: Difficulty[] = [];
  let title = 'Unknown', artist = 'Unknown', bpm = 0;

  for (let d = 1; d <= 6; d++) {
    if (!available[d as ChartDifficulty]) continue;
    let chart: MceChart;
    try {
      chart = parseSimaiChart(content, d as ChartDifficulty);
    } catch (err) {
      console.warn(`[chart] difficulty ${d} failed to parse:`, err);
      continue;
    }
    title = chart.title || title;
    artist = chart.artist || artist;
    bpm = bpm || chart.bpm;

    const timing = chartTiming(chart);
    difficulties.push({
      index: d,
      label: DIFF_LABELS[d] ?? `Lv${d}`,
      level: chart.level[`lv_${d}` as keyof typeof chart.level] ?? '?',
      designer: chart.designer || '',
      chart,
      timing,
      timeline: TimingTimeline.fromChart(chart),
      notes: buildPlayables(chart, timing),
    });
  }

  return { title, artist, bpm, difficulties };
}
