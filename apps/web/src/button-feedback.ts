import type { LatencyDistribution } from './input-latency';

export type ButtonCueOutcome = 'scheduled' | 'not-running' | 'unavailable';
export type ButtonCueReport = {
  total: number; scheduled: number; dropped: number; failed: number;
  invalidCalls: number; invalidEventTimestamps: number; retained: number;
  eventToReturn: LatencyDistribution;
  call: LatencyDistribution;
};
const finiteTime = (value: number) => Number.isFinite(value) && value >= 0;
function summary(values: number[]): LatencyDistribution {
  values.sort((a, b) => a - b);
  const count = values.length;
  return {
    count, p50Ms: count ? values[Math.ceil(count * 0.5) - 1] : null,
    p95Ms: count ? values[Math.ceil(count * 0.95) - 1] : null,
    maxMs: count ? values[count - 1] : null,
  };
}

/** Independent cue observations, never JudgeSession onSound/activeLatency samples. */
export class ButtonCueStatistics {
  private samples: { event: number | null; call: number }[] = [];
  private cursor = 0;
  private total = 0;
  private scheduled = 0;
  private dropped = 0;
  private failed = 0;
  private invalidCalls = 0;
  private invalidEventTimestamps = 0;

  reset() {
    this.samples = [];
    this.cursor = this.total = this.scheduled = this.dropped = this.failed = 0;
    this.invalidCalls = this.invalidEventTimestamps = 0;
  }

  record(eventAt: number, calledAt: number, returnedAt: number, outcome: ButtonCueOutcome) {
    this.total++;
    if (outcome === 'not-running') { this.dropped++; return; }
    if (outcome === 'unavailable') { this.failed++; return; }
    this.scheduled++;
    if (!finiteTime(calledAt) || !finiteTime(returnedAt) || returnedAt < calledAt) {
      this.invalidCalls++; return;
    }
    const validEvent = finiteTime(eventAt) && eventAt <= calledAt;
    if (!validEvent) this.invalidEventTimestamps++;
    this.samples[this.cursor] = { event: validEvent ? returnedAt - eventAt : null, call: returnedAt - calledAt };
    this.cursor = (this.cursor + 1) % 512;
  }

  snapshot(): ButtonCueReport {
    return {
      total: this.total, scheduled: this.scheduled, dropped: this.dropped, failed: this.failed,
      invalidCalls: this.invalidCalls, invalidEventTimestamps: this.invalidEventTimestamps,
      retained: this.samples.length,
      eventToReturn: summary(this.samples.flatMap(s => s.event === null ? [] : [s.event])),
      call: summary(this.samples.map(s => s.call)),
    };
  }
}
