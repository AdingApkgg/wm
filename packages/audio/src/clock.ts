import { getAudioContextOutputTime } from '@wmai/chart-engine/core/audio/audioClock';

/** Scheduling lead-in: enough to survive a resume() without starting late. */
const START_LEAD = 0.1;

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;
  /** Fallback for tracks the page may not read (no CORS header): played by the media stack. */
  private media: HTMLAudioElement | null = null;
  /** ctx time − media playhead, so the output clock maps onto the track */
  private mediaOffset = 0;
  /** Context time that track position 0 maps to. */
  private startedAt = 0;
  private _playing = false;
  private _lastTime = 0;
  /** master gain — everything plays through it, so volume/mute is one node */
  private gain: GainNode | null = null;

  async init() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.gain = this.ctx.createGain();
    this.gain.connect(this.ctx.destination);
  }

  /** 0-1. Muting still keeps the clock running, so a muted preview stays in sync. */
  get volume(): number { return this.gain?.gain.value ?? 1; }
  set volume(v: number) { if (this.gain) this.gain.gain.value = Math.max(0, Math.min(1, v)); }

  async loadTrack(url: string) {
    if (!this.ctx) return;
    this.stop();
    this.buffer = null;
    this.dropMedia();
    try {
      /* same-origin blobs and CORS-friendly hosts decode into memory for sample-accurate seeking */
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${res.status}`);
      this.buffer = await this.ctx.decodeAudioData(await res.arrayBuffer());
    } catch {
      /* a cross-origin host without `Access-Control-Allow-Origin` is still playable as a stream */
      await this.loadMedia(url);
    }
  }

  private loadMedia(url: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const el = new Audio();
      el.preload = 'auto';
      el.src = url;
      el.addEventListener('canplay', () => resolve(), { once: true });
      el.addEventListener('error', () => reject(new Error(`audio: ${url}`)), { once: true });
      this.media = el;
    });
  }

  private dropMedia() {
    const el = this.media;
    if (!el) return;
    el.pause();
    el.removeAttribute('src');
    el.load();
    this.media = null;
  }

  /** Start (or resume) the track at `fromSec` of its own timeline. */
  async play(fromSec = 0) {
    if (!this.ctx) return;
    if (!this.buffer) {
      const el = this.media;
      if (!el) return;
      this.stop();
      const from = Math.max(0, fromSec);
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      el.currentTime = from;
      await el.play();
      this._lastTime = from;
      this.mediaOffset = this.outputTime - el.currentTime;
      this._playing = true;
      return;
    }
    this.stop();
    const from = Math.max(0, fromSec);
    // Hold the clock in the pre-roll until the track is actually scheduled.
    this._lastTime = from - START_LEAD;
    if (this.ctx.state === 'suspended') await this.ctx.resume();

    const startAt = this.ctx.currentTime + START_LEAD;
    this.source = this.ctx.createBufferSource();
    this.source.buffer = this.buffer;
    this.source.connect(this.gain ?? this.ctx.destination);
    this.source.onended = () => { this._playing = false; };
    this.source.start(startAt, from);
    /* the clock reads `from` at startAt, so track position stays continuous across a pause */
    this.startedAt = startAt - from;
    this._playing = true;
  }

  /** Stop and freeze the clock where it is; returns that position. */
  pause(): number {
    const at = this.currentTime;
    this.stop();
    this._lastTime = at;
    return at;
  }

  stop() {
    this.media?.pause();
    if (this.source) {
      this.source.onended = null;
      try { this.source.stop(); } catch { /* already stopped */ }
      this.source.disconnect();
      this.source = null;
    }
    this._playing = false;
  }

  /**
   * Track position in seconds, measured at the *output* — i.e. what the player is hearing right
   * now, not what the context has queued. `AudioContext.currentTime` runs ahead of the speakers by
   * the output latency (tens of ms, device dependent), which is the difference between a chart that
   * feels aligned and one that judges consistently early.
   *
   * Negative until the scheduled start; frozen at its last value once stopped.
   */
  get currentTime(): number {
    if (!this.ctx || !this._playing) return this._lastTime;
    if (this.media) {
      const el = this.media;
      const out = this.outputTime;
      /* the element's playhead is the authority; the output clock only smooths it out */
      if (Math.abs(out - this.mediaOffset - el.currentTime) > 0.05) this.mediaOffset = out - el.currentTime;
      this._lastTime = Math.max(0, out - this.mediaOffset);
      return this._lastTime;
    }
    this._lastTime = getAudioContextOutputTime(this.ctx) - this.startedAt;
    return this._lastTime;
  }

  get playing() { return this._playing; }

  get duration(): number {
    const d = this.buffer?.duration ?? this.media?.duration ?? 0;
    return Number.isFinite(d) ? d : 0;
  }

  /** The context, for scheduling sound effects on the same clock. */
  get context(): AudioContext | null { return this.ctx; }

  /** Master gain — route effects through it so volume and mute cover everything. */
  get output(): AudioNode | null { return this.gain; }

  /** Context time currently reaching the speakers; the reference gameplay is judged against. */
  get outputTime(): number { return this.ctx ? getAudioContextOutputTime(this.ctx) : 0; }

  /** Measured output latency in seconds (0 when the browser doesn't report one). */
  get outputLatency(): number {
    const ctx = this.ctx;
    if (!ctx) return 0;
    const l = ctx.outputLatency ?? ctx.baseLatency ?? 0;
    return Number.isFinite(l) && l > 0 ? l : 0;
  }
}
