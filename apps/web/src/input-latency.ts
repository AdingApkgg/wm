import type { InputSource } from '@wmai/gameplay';

export type LatencyMetric = 'handler' | 'queueWait' | 'frameDispatch' | 'eventToConsume' | 'dispatch'
  | 'dispatchToSound' | 'soundCall' | 'eventToSoundReturn' | 'judgmentCallback';
export interface LatencySample {
  source: InputSource;
  lane: 'button' | 'area';
  /** All timestamps use performance.now()'s millisecond time origin. */
  eventAt: number;
  receivedAt: number;
  queuedAt: number;
  frameAt: number;
  consumedAt: number;
  finishedAt: number;
  judgmentAt?: number;
  /** Only the first directly associated onSound callback is sampled for each queue entry. */
  sound?: {
    status: 'scheduled' | 'unavailable' | 'not-running' | 'muted';
    calledAt?: number;
    returnedAt?: number;
  };
}
export interface LatencyDistribution {
  count: number;
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
}
export interface LatencySnapshot {
  capacity: number;
  total: number;
  retained: number;
  invalid: number;
  invalidEventTimestamps: number;
  unpairedSounds: number;
  sources: Record<InputSource, number>;
  lanes: Record<LatencySample['lane'], number>;
  outcomes: Record<NonNullable<LatencySample['sound']>['status'], number>;
  metrics: Record<LatencyMetric, LatencyDistribution>;
}

const CAPACITY = 512;
const METRICS: LatencyMetric[] = ['handler', 'queueWait', 'frameDispatch', 'eventToConsume', 'dispatch',
  'dispatchToSound', 'soundCall', 'eventToSoundReturn', 'judgmentCallback'];
const SOURCES = ['keyboard', 'pointer', 'serial'];
const validTime = (t: number | undefined): t is number => t !== undefined && Number.isFinite(t) && t >= 0;
const eventValid = (s: LatencySample) => validTime(s.eventAt) && s.eventAt <= s.receivedAt;
const distribution = (values: number[]): LatencyDistribution => {
  values.sort((a, b) => a - b);
  const count = values.length;
  // Empirical nearest-rank quantiles, not an interpolated hardware-latency estimate.
  return {
    count,
    p50Ms: count ? values[Math.ceil(count * 0.5) - 1] : null,
    p95Ms: count ? values[Math.ceil(count * 0.95) - 1] : null,
    maxMs: count ? values[count - 1] : null,
  };
};

/** Bounded, run-local software observations. No audio, clocks, input ownership or persistence. */
export class LatencyRecorder {
  private samples: LatencySample[] = [];
  private cursor = 0;
  private total = 0;
  private invalid = 0;
  private unpaired = 0;

  reset() {
    this.samples = [];
    this.cursor = this.total = this.invalid = this.unpaired = 0;
  }

  unpairedSound() { this.unpaired++; }

  record(sample: LatencySample) {
    this.total++;
    const ordered = [sample.receivedAt, sample.queuedAt, sample.frameAt, sample.consumedAt, sample.finishedAt];
    if (!SOURCES.includes(sample.source) || !['button', 'area'].includes(sample.lane)
      || ordered.some((t, i) => !validTime(t) || (i > 0 && t < ordered[i - 1]))) {
      this.invalid++;
      return;
    }
    this.samples[this.cursor] = { ...sample, sound: sample.sound ? { ...sample.sound } : undefined };
    this.cursor = (this.cursor + 1) % CAPACITY;
  }

  snapshot(): LatencySnapshot {
    const values = Object.fromEntries(METRICS.map(k => [k, [] as number[]])) as Record<LatencyMetric, number[]>;
    const sources = { keyboard: 0, pointer: 0, serial: 0 };
    const lanes = { button: 0, area: 0 };
    const outcomes = { scheduled: 0, unavailable: 0, 'not-running': 0, muted: 0 };
    let invalidEventTimestamps = 0;
    const add = (key: LatencyMetric, from: number, to: number) => { values[key].push(to - from); };
    for (const s of this.samples) {
      sources[s.source]++;
      lanes[s.lane]++;
      add('handler', s.receivedAt, s.queuedAt);
      add('queueWait', s.queuedAt, s.frameAt);
      add('frameDispatch', s.frameAt, s.consumedAt);
      add('dispatch', s.consumedAt, s.finishedAt);
      const hasEvent = eventValid(s);
      if (hasEvent) add('eventToConsume', s.eventAt, s.consumedAt);
      else invalidEventTimestamps++;
      if (validTime(s.judgmentAt) && s.judgmentAt >= s.consumedAt && s.judgmentAt <= s.finishedAt) {
        add('judgmentCallback', s.consumedAt, s.judgmentAt);
      }
      const sound = s.sound;
      if (!sound) continue;
      outcomes[sound.status]++;
      const { calledAt, returnedAt } = sound;
      if (sound.status !== 'scheduled' || !validTime(calledAt) || !validTime(returnedAt)
        || calledAt < s.consumedAt || returnedAt < calledAt || returnedAt > s.finishedAt) continue;
      add('dispatchToSound', s.consumedAt, calledAt);
      add('soundCall', calledAt, returnedAt);
      if (hasEvent) add('eventToSoundReturn', s.eventAt, returnedAt);
    }
    return {
      capacity: CAPACITY, total: this.total, retained: this.samples.length, invalid: this.invalid,
      invalidEventTimestamps, unpairedSounds: this.unpaired, sources, lanes, outcomes,
      metrics: Object.fromEntries(METRICS.map(k => [k, distribution(values[k])])) as Record<LatencyMetric, LatencyDistribution>,
    };
  }
}
