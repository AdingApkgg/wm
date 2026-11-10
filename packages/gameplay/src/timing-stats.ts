import type { Kind } from './play';
import type { Judgment } from './types';

export interface TimingSummary {
  count: number;
  fast: number;
  late: number;
  onTime: number;
  avgMs: number | null;
  stdDevMs: number | null;
}

const KINDS = ['tap', 'hold', 'slide-head', 'slide', 'touch', 'touch-hold'] as const;

interface Accumulator {
  count: number;
  fast: number;
  late: number;
  onTime: number;
  meanMs: number;
  /** Sum of squared distances from the running mean, in ms². */
  m2: number;
}

function empty(): Accumulator {
  return { count: 0, fast: 0, late: 0, onTime: 0, meanMs: 0, m2: 0 };
}

function summarize(a: Accumulator): TimingSummary {
  return {
    count: a.count,
    fast: a.fast,
    late: a.late,
    onTime: a.onTime,
    avgMs: a.count === 0 ? null : a.meanMs,
    stdDevMs: a.count < 2 ? null : Math.sqrt(Math.max(0, a.m2 / a.count)),
  };
}

/**
 * Headless sampled timing (including CP), NOT arcade scoring FAST/LATE counts.
 * Negative offsets are early, positive offsets late; both signed zeros are on time.
 * Keeps only six online accumulators, never the run's individual samples.
 */
export class TimingStatistics {
  private readonly groups: Record<Kind, Accumulator> = {
    tap: empty(), hold: empty(), 'slide-head': empty(),
    slide: empty(), touch: empty(), 'touch-hold': empty(),
  };

  record(kind: Kind, deltaSec: number, judgment: Judgment): void {
    if (judgment === 'miss' || !Number.isFinite(deltaSec)) return;
    const a = this.groups[kind];
    a.count++;
    if (deltaSec < 0) a.fast++;
    else if (deltaSec > 0) a.late++;
    else a.onTime++;

    // Welford's update avoids subtracting two large sums of squares.
    const ms = deltaSec * 1000;
    const delta = ms - a.meanMs;
    a.meanMs += delta / a.count;
    a.m2 += delta * (ms - a.meanMs);
  }

  /** Omitted kinds selects all; an empty list selects none. Duplicate kinds count once. */
  summary(kinds: readonly Kind[] = KINDS): TimingSummary {
    const total = empty();
    for (const kind of new Set(kinds)) {
      const group = this.groups[kind];
      if (group.count === 0) continue;
      if (total.count === 0) {
        Object.assign(total, group);
        continue;
      }
      // Parallel Welford merge includes both within- and between-group variance.
      const count = total.count + group.count;
      const delta = group.meanMs - total.meanMs;
      total.m2 += group.m2 + delta * delta * total.count * (group.count / count);
      total.meanMs += delta * (group.count / count);
      total.count = count;
      total.fast += group.fast;
      total.late += group.late;
      total.onTime += group.onTime;
    }
    return summarize(total);
  }

  /** Fresh outer object and fresh summaries; callers cannot modify the accumulators. */
  byKind(): Record<Kind, TimingSummary> {
    return {
      tap: summarize(this.groups.tap),
      hold: summarize(this.groups.hold),
      'slide-head': summarize(this.groups['slide-head']),
      slide: summarize(this.groups.slide),
      touch: summarize(this.groups.touch),
      'touch-hold': summarize(this.groups['touch-hold']),
    };
  }
}
