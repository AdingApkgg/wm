/**
 * Chart loading: the engine's own simai parser, plus the gameplay view of each difficulty.
 * The engine `Chart` is handed to the renderer as-is; `notes` is what the judge works on.
 */
import { getAvailableDifficulties, parseSimaiChart } from '@wmai/chart-engine/core/parser/SimaiParser';
import { TimingTimeline } from '@wmai/chart-engine/core/timing/TimingTimeline';
import type { Chart as MceChart, ChartDifficulty } from '@wmai/chart-engine/types';
import { type Playable, type Timing, buildPlayables, chartTiming } from './play';

const DIFF_LABELS: Record<number, string> = {
  1: 'Easy', 2: 'Basic', 3: 'Advanced', 4: 'Expert', 5: 'Master', 6: 'Re:Master', 7: 'Utage',
};

/**
 * What the file itself declares. The engine's own helper only looks for `inote_1..6`, so a 宴会場
 * package — whose single section is `inote_7` — reads as "no inote at all" and gets guessed as
 * MASTER, which is how those songs ended up as "no charts in this package". `lv_7`/`des_7` are
 * likewise invisible to the engine's metadata switch, so they are read here too.
 */
function scanSections(content: string) {
  const slots: number[] = [];
  const level: Record<string, string> = {};
  const designer: Record<string, string> = {};
  for (const raw of content.split('\n')) {
    const line = raw.trim();
    /* the inote test is as strict as the engine's, so we never claim a section it cannot open */
    const inote = /^&inote_(\d+)=/i.exec(line);
    if (inote) {
      const n = Number(inote[1]);
      if (!slots.includes(n)) slots.push(n);
      continue;
    }
    const meta = /^&(lv|des)_(\d+)\s*=(.*)$/i.exec(line);
    if (!meta) continue;
    const key = `${meta[1].toLowerCase()}_${Number(meta[2])}`;
    (meta[1].toLowerCase() === 'lv' ? level : designer)[key] = meta[3].trim();
  }
  slots.sort((a, b) => a - b);
  return { slots, level, designer };
}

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
  const sections = scanSections(content);
  /* Single-chart files carry no marker at all; keep the engine's own guess for those. */
  const slots = sections.slots.length
    ? sections.slots
    : Object.keys(getAvailableDifficulties(content)).map(Number).sort((a, b) => a - b);
  const difficulties: Difficulty[] = [];
  let title = 'Unknown', artist = 'Unknown', bpm = 0;

  for (const d of slots) {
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
      level: sections.level[`lv_${d}`] ?? chart.level[`lv_${d}` as keyof typeof chart.level] ?? '?',
      designer: sections.designer[`des_${d}`] ?? chart.designer ?? '',
      chart,
      timing,
      timeline: TimingTimeline.fromChart(chart),
      notes: buildPlayables(chart, timing),
    });
  }

  return { title, artist, bpm, difficulties };
}
