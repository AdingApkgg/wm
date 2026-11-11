import { type Area, C_R, areaAt, areaCenter, buttonAt, isOuter, padOf } from './areas';
import type { Layout } from './slide';

const KEY_MAP: Record<string, number> = {
  'KeyQ': 8, 'KeyW': 1, 'KeyE': 2,
  'KeyA': 7,                        'KeyD': 3,
  'KeyZ': 6, 'KeyX': 5, 'KeyC': 4,
};

/** A key press stands in for a hand covering that spoke: the outer and inner sensor both. */
function spokeAreas(button: number): Area[] {
  return [`A${button}` as Area, `B${button}` as Area];
}

export type InputSource = 'keyboard' | 'pointer' | 'serial';

/** Immediate button feedback, independent of charts and the judging queues.
 * at keeps grading's timestamp fallback; eventAt is diagnostic only: positive finite DOM time
 * (otherwise NaN), or the caller's serial receipt timestamp unchanged, including zero. */
export interface ButtonPress { button: number; at: number; eventAt: number; source: InputSource }

/** Observational metadata only: receivedAt is local handler entry time, not a hardware scan time.
 * queuedAt is sampled after input processing, immediately before queuing the derived presses.
 * eventAt is the raw positive finite DOM timestamp (otherwise NaN), or the caller's serial receipt
 * timestamp unchanged, including an explicit zero. It never uses the grading timestamp fallback. */
export interface PressTiming { source: InputSource; eventAt: number; receivedAt: number; queuedAt: number }

function domEventAt(timeStamp: number): number {
  return Number.isFinite(timeStamp) && timeStamp > 0 ? timeStamp : NaN;
}

/** A press with the timestamp it actually happened at — judging a press at frame time alone throws
 *  away up to a frame of accuracy, which is a lot next to a 16.7 ms window. */
export interface Press<T> { value: T; at: number; timing?: PressTiming }

export class InputManager {
  public captureLatency = false;
  /** Runs synchronously after queue/hold updates; feedback failures never interrupt input. */
  public onButtonPress: ((press: ButtonPress) => void) | null = null;
  /** Immediate logical pad holds, after queue/hold updates; feedback failures are isolated. */
  public onAreaChange: ((area: Area, held: boolean) => void) | null = null;
  private keys = new Set<string>();
  /** live pointers → the sensor they are currently over */
  private pointers = new Map<number, Area | null>();
  private buttonQueue: Press<number>[] = [];
  private areaQueue: Press<Area>[] = [];
  /** pads a hand console is currently holding, counted so overlapping sources don't release early */
  private panel = new Map<Area, number>();
  /** whether a console's `A` sensors also count as the eight buttons (there are none else on it) */
  panelButtons = true;
  /**
   * Coarse pointers get a forgiving hit test. The cabinet's pad gaps are deliberate, but on a phone
   * they are a few pixels wide and every miss reads as an unfair drop.
   */
  coarsePointer = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  private layout: () => Layout = () => ({ cx: 0, cy: 0, radius: 1 });

  setLayout(getLayout: () => Layout) { this.layout = getLayout; return this; }

  init(canvas: HTMLCanvasElement, getLayout: () => Layout) {
    this.setLayout(getLayout);
    if (typeof matchMedia === 'function') {
      matchMedia('(pointer: coarse)').addEventListener('change', (e) => { this.coarsePointer = e.matches; });
    }

    window.addEventListener('keydown', (e) => {
      const receivedAt = this.captureLatency ? performance.now() : undefined;
      const btn = KEY_MAP[e.code];
      if (!btn || this.keys.has(e.code)) return;
      this.keys.add(e.code);
      const at = e.timeStamp || performance.now();
      const timing = receivedAt !== undefined
        ? { timing: { source: 'keyboard' as const, eventAt: domEventAt(e.timeStamp), receivedAt, queuedAt: performance.now() } } : {};
      this.buttonQueue.push({ value: btn, at, ...timing });
      for (const a of spokeAreas(btn)) this.areaQueue.push({ value: a, at, ...timing });
      this.notifyButtonPress(btn, at, 'keyboard', e.timeStamp);
      if (this.onAreaChange) for (const area of spokeAreas(btn)) this.notifyAreaChange(area);
    });
    window.addEventListener('keyup', (e) => {
      const wasHeld = this.keys.delete(e.code);
      const btn = KEY_MAP[e.code];
      if (wasHeld && btn && this.onAreaChange) {
        for (const area of spokeAreas(btn)) this.notifyAreaChange(area);
      }
    });

    canvas.style.touchAction = 'none';
    const at = (e: PointerEvent): { area: Area | null; x: number; y: number } => {
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      return { area: this.areaFor(x, y), x, y };
    };

    canvas.addEventListener('pointerdown', (e) => {
      const receivedAt = this.captureLatency ? performance.now() : undefined;
      e.preventDefault();
      /* synthetic pointers (tests, autoplay) have no capture target — not fatal */
      try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      const { area, x, y } = at(e);
      const when = e.timeStamp || performance.now();
      const previous = this.pointers.get(e.pointerId);
      this.pointers.set(e.pointerId, area);
      /* the outer ring doubles as the eight buttons; only a fresh press counts */
      const L = this.layout();
      const button = isOuter(x, y, L) ? buttonAt(x, y, L) : null;
      const timing = receivedAt !== undefined && (area || button !== null)
        ? { timing: { source: 'pointer' as const, eventAt: domEventAt(e.timeStamp), receivedAt, queuedAt: performance.now() } } : {};
      if (area) this.areaQueue.push({ value: area, at: when, ...timing });
      if (button !== null) {
        this.buttonQueue.push({ value: button, at: when, ...timing });
        this.notifyButtonPress(button, when, 'pointer', e.timeStamp);
      }
      if (previous && previous !== area) this.notifyAreaChange(previous);
      if (area) this.notifyAreaChange(area);
    });

    /* dragging across sensors is how slides get traced — no button presses here */
    canvas.addEventListener('pointermove', (e) => {
      const receivedAt = this.captureLatency ? performance.now() : undefined;
      if (!this.pointers.has(e.pointerId)) return;
      const { area } = at(e);
      const previous = this.pointers.get(e.pointerId);
      if (area !== previous) {
        this.pointers.set(e.pointerId, area);
        if (area) {
          const when = e.timeStamp || performance.now();
          const timing = receivedAt !== undefined
            ? { timing: { source: 'pointer' as const, eventAt: domEventAt(e.timeStamp), receivedAt, queuedAt: performance.now() } } : {};
          this.areaQueue.push({ value: area, at: when, ...timing });
        }
        if (previous) this.notifyAreaChange(previous);
        if (area) this.notifyAreaChange(area);
      }
    });

    const release = (e: PointerEvent) => {
      const previous = this.pointers.get(e.pointerId);
      this.pointers.delete(e.pointerId);
      if (previous) this.notifyAreaChange(previous);
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);
    canvas.addEventListener('pointerleave', release);
    /* a finger that lifts outside the field still ends the touch, even without capture */
    window.addEventListener('pointerup', release);
  }

  /**
   * A finger on a small screen: land on the pad the touch was aimed at, not on the gap beside it.
   * Fine pointers keep the exact pad shapes, gaps included.
   */
  areaFor(x: number, y: number): Area | null {
    const L = this.layout();
    const area = areaAt(x, y, L);
    if (area || !this.coarsePointer) return area;
    const dx = x - L.cx, dy = y - L.cy;
    const r = Math.hypot(dx, dy) / L.radius;
    if (r <= C_R * 1.12) return 'C';
    if (r > 1.55) return null;                       // beyond the field's corners
    /* the four pads bracketing the angle are the only ones worth comparing */
    const turn = (Math.atan2(dy, dx) / Math.PI + 5 / 8) * 4;
    const spoke = ((Math.round(turn) - 1) % 8 + 8) % 8 + 1;
    const boundary = ((Math.round(turn + 0.5) - 1) % 8 + 8) % 8 + 1;
    let best: Area = `A${spoke}` as Area;
    let near = Infinity;
    for (const c of [`B${spoke}`, `A${spoke}`, `E${boundary}`, `D${boundary}`] as Area[]) {
      const p = areaCenter(c, L);
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < near) { near = d; best = c; }
    }
    return best;
  }

  /**
   * A console sensor going down. The console reports whole-panel snapshots at ~100 Hz, so the app
   * diffs them and calls this only on a transition; `at` is the caller's frame arrival time, preserved
   * unchanged. Diagnostic receivedAt is local entry time, not the device's hardware scan time.
   */
  panelDown(area: Area, at: number) {
    const receivedAt = this.captureLatency ? performance.now() : undefined;
    const pad = padOf(area);
    const n = (this.panel.get(pad) ?? 0) + 1;
    this.panel.set(pad, n);
    if (n > 1) return;
    const timing = receivedAt !== undefined
      ? { timing: { source: 'serial' as const, eventAt: at, receivedAt, queuedAt: performance.now() } } : {};
    this.areaQueue.push({ value: pad, at, ...timing });
    if (this.panelButtons && pad[0] === 'A') {
      const button = parseInt(pad.slice(1), 10);
      this.buttonQueue.push({ value: button, at, ...timing });
      this.notifyButtonPress(button, at, 'serial', at);
    }
    this.notifyAreaChange(pad);
  }

  private notifyAreaChange(area: Area) {
    if (!this.onAreaChange) return;
    const pad = padOf(area);
    try { this.onAreaChange(pad, this.isAreaHeld(pad)); } catch { /* feedback is best-effort */ }
  }

  private notifyButtonPress(button: number, at: number, source: InputSource, rawEventAt: number) {
    if (!this.onButtonPress) return;
    const eventAt = source === 'serial' ? rawEventAt : domEventAt(rawEventAt);
    try { this.onButtonPress({ button, at, eventAt, source }); } catch { /* feedback is best-effort */ }
  }

  panelUp(area: Area) {
    const pad = padOf(area);
    const previous = this.panel.get(pad);
    const n = (previous ?? 0) - 1;
    if (n > 0) this.panel.set(pad, n);
    else this.panel.delete(pad);
    if (previous) this.notifyAreaChange(pad);
  }

  /** Drop every console hold — called when the cable is pulled so nothing sticks. */
  panelClear() {
    const previous = this.onAreaChange ? [...this.panel.keys()] : null;
    this.panel.clear();
    if (previous) for (const area of previous) this.notifyAreaChange(area);
  }

  /** Button presses since the last call, each with the time it happened. */
  flushButtons(): Press<number>[] {
    const out = this.buttonQueue;
    this.buttonQueue = [];
    return out;
  }

  /** Sensor touches since the last call, in order. */
  flushAreas(): Press<Area>[] {
    const out = this.areaQueue;
    this.areaQueue = [];
    return out;
  }

  isHeld(button: number): boolean {
    if (this.panel.get(`A${button}` as Area)) return true;
    for (const [code, btn] of Object.entries(KEY_MAP)) {
      if (btn === button && this.keys.has(code)) return true;
    }
    const L = this.layout();
    for (const area of this.pointers.values()) {
      if (area && area[0] === 'A' && parseInt(area[1], 10) === button) return true;
      void L;
    }
    return false;
  }

  isAreaHeld(area: Area): boolean {
    const pad = padOf(area);
    if (this.panel.get(pad)) return true;
    for (const held of this.pointers.values()) if (held && padOf(held) === pad) return true;
    if (pad[0] === 'A' || pad[0] === 'B') {
      const btn = parseInt(pad[1], 10);
      for (const [code, b] of Object.entries(KEY_MAP)) {
        if (b === btn && this.keys.has(code)) return true;
      }
    }
    return false;
  }
}
