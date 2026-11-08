/**
 * The playable view of a chart.
 *
 * The engine renders straight from its own `Chart`, so gameplay must judge the *same* note objects
 * — that identity is what lets a judged note disappear from the field. Each `Playable` is therefore
 * a thin gameplay record pointing back at the engine note it came from.
 */
import type {
  Chart as MceChart,
  HoldEndNote,
  HoldStartNote,
  Note as MceNote,
  SlideNote,
  SlideSegment,
  TapNote,
  TouchHoldStartNote,
  TouchNote,
} from '@wmai/chart-engine/types';
import type { Area } from './areas';

export type Kind = 'tap' | 'hold' | 'slide-head' | 'slide' | 'touch' | 'touch-hold';

export interface Playable {
  /** The engine note this belongs to — render state is keyed on it. */
  src: MceNote;
  kind: Kind;
  /** Audio time in seconds (engine lead-in removed, `&first` applied). */
  time: number;
  /** Outer button 1-8; 0 for sensor notes. */
  button: number;
  area?: Area;
  duration?: number;
  slideSegs?: SlideSegment[];
  slideDelay?: number;
  slideDur?: number;
  isBreak: boolean;
  isEx: boolean;
  isEach: boolean;
}

export interface Timing {
  /** The engine prepends one 4/4 measure before the chart body. */
  leadInMs: number;
  firstMs: number;
  toSec(ms: number): number;
  toMs(sec: number): number;
}

export function chartTiming(chart: MceChart): Timing {
  const leadInMs = (60000 * 4) / chart.bpm;
  const firstMs = chart.firstMs ?? 0;
  return {
    leadInMs,
    firstMs,
    toSec: (ms) => (ms - leadInMs + firstMs) / 1000,
    toMs: (sec) => sec * 1000 - firstMs + leadInMs,
  };
}

/** Notes within this many seconds of each other count as EACH. */
const EACH_EPS = 0.002;

export function buildPlayables(chart: MceChart, timing: Timing): Playable[] {
  /* hold ends only exist to close their start note */
  const holdEndMs = new Map<string, number>();
  for (const n of chart.notes) {
    if (n.type === 'hold-end' || n.type === 'hold-end-simultaneous' || n.type === 'touch-hold-end') {
      const end = n as HoldEndNote;
      holdEndMs.set(`${n.position}@${end.holdStartTiming.toFixed(4)}`, n.timingMs);
    }
  }
  const holdSeconds = (n: HoldStartNote | TouchHoldStartNote): number => {
    const end = holdEndMs.get(`${n.position}@${n.timing.toFixed(4)}`);
    if (end !== undefined) return Math.max(0, (end - n.timingMs) / 1000);
    return Math.max(0, (n.duration * 60) / n.bpm);
  };

  const out: Playable[] = [];
  const base = (src: MceNote, kind: Kind, extra: Partial<Playable> = {}): Playable => ({
    src, kind, time: timing.toSec(src.timingMs), button: 0,
    isBreak: false, isEx: false, isEach: false, ...extra,
  });

  for (const n of chart.notes) {
    switch (n.type) {
      case 'tap':
      case 'break':
      case 'simultaneous': {
        const t = n as TapNote;
        out.push(base(n, 'tap', { button: t.position, isBreak: t.type === 'break', isEx: !!t.isEx }));
        break;
      }
      case 'hold-start':
      case 'hold-start-simultaneous': {
        const h = n as HoldStartNote;
        out.push(base(n, 'hold', {
          button: h.position, isBreak: !!h.isBreakHold, isEx: !!h.isEx, duration: holdSeconds(h),
        }));
        break;
      }
      case 'slide': {
        const s = n as SlideNote;
        const paths = s.allSlideSegments?.length ? s.allSlideSegments : [s.slideSegments];
        /* the star head is its own note in maimai; a headless slide simply has none */
        if (!s.isHeadless) {
          out.push(base(n, 'slide-head', { button: s.position, isBreak: !!s.isStartBreak, isEx: !!s.isEx }));
        }
        out.push(base(n, 'slide', {
          button: s.position,
          /* `1b-5` breaks the star, `1-5b` breaks the track — separate notes, separate flags */
          isBreak: !!s.allSlideBreaks?.[0],
          isEx: !!s.isEx,
          slideSegs: paths[0] ?? [],
          slideDelay: (s.allDelayMs?.[0] ?? s.delayMs ?? 0) / 1000,
          slideDur: (s.allDurationMs?.[0] ?? s.durationMs) / 1000,
        }));
        break;
      }
      case 'touch': {
        const t = n as TouchNote;
        out.push(base(n, 'touch', { area: t.position as Area }));
        break;
      }
      case 'touch-hold-start': {
        const t = n as TouchHoldStartNote;
        out.push(base(n, 'touch-hold', { area: t.position as Area, duration: holdSeconds(t) }));
        break;
      }
    }
  }

  out.sort((a, b) => a.time - b.time);
  markEach(out);
  return out;
}

/**
 * EACH is simultaneity, which the parser folds into the note type and drops for BREAKs — derive it
 * from the timestamps instead. A slide's own head and track share a timestamp and are not an EACH.
 */
function markEach(all: Playable[]) {
  let i = 0;
  while (i < all.length) {
    let j = i + 1;
    while (j < all.length && all[j].time - all[i].time <= EACH_EPS) j++;
    const distinct = new Set<MceNote>();
    for (let k = i; k < j; k++) distinct.add(all[k].src);
    if (distinct.size >= 2) for (let k = i; k < j; k++) all[k].isEach = true;
    i = j;
  }
}
