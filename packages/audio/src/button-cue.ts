/** Independent, original soft UI click; no game-hit, guide or sampled audio assets. */
export class ButtonCueBank {
  private ctx: AudioContext | null = null;
  private out: AudioNode | null = null;
  private buffer: AudioBuffer | null = null;
  private sources = new Set<AudioBufferSourceNode>();
  private readonly onStateChange = () => {
    if (this.ctx?.state !== 'running') this.stop();
  };

  /** Borrow the owner's graph; never create or control its Context. */
  init(ctx: AudioContext, out: AudioNode): void {
    this.stop();
    this.ctx?.removeEventListener('statechange', this.onStateChange);
    this.ctx = ctx;
    this.out = out;
    this.buffer = null;
    ctx.addEventListener('statechange', this.onStateChange);

    const frames = Math.ceil(ctx.sampleRate * 0.012);
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Two inharmonic, damped components with a softened attack and zero-ended tail.
    // Low amplitude is baked into PCM, so each press needs only one native node.
    for (let i = 0; i < frames; i++) {
      const time = i / ctx.sampleRate;
      const phase = i / (frames - 1);
      const envelope = Math.min(1, time / 0.00035) * (1 - phase) ** 2 * Math.exp(-5 * phase);
      data[i] = 0.06 * envelope * (
        0.65 * Math.sin(2 * Math.PI * 1870 * time) +
        0.35 * Math.sin(2 * Math.PI * 3217 * time)
      );
    }
    this.buffer = buffer;
  }

  /** Suspended input is discarded, never queued for a later resume. */
  play(): AudioBufferSourceNode | undefined {
    const { ctx, out, buffer } = this;
    if (!ctx || ctx.state !== 'running' || !out || !buffer) return;
    let source: AudioBufferSourceNode | undefined;
    try {
      source = ctx.createBufferSource();
      source.buffer = buffer;
      this.sources.add(source);
      const node = source;
      node.onended = () => this.release(node);
      node.connect(out);
      node.start(0);
      return node;
    } catch {
      // A native failure may occur after connecting or even starting the source.
      if (source) this.release(source, true);
      return;
    }
  }

  /** Cancel only this bank's sources, without touching the shared output. */
  stop(): void {
    for (const source of this.sources) this.release(source, true);
  }

  private release(source: AudioBufferSourceNode, cancel = false): void {
    this.sources.delete(source);
    source.onended = null;
    if (cancel) {
      try { source.stop(0); } catch { /* Continue disconnecting other nodes too. */ }
    }
    try { source.disconnect(); } catch { /* Already disconnected or graph unavailable. */ }
  }
}
