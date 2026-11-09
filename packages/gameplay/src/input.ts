import { type Area, areaAt, buttonAt, isOuter, padOf } from './areas';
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

/** A press with the timestamp it actually happened at — judging a press at frame time alone throws
 *  away up to a frame of accuracy, which is a lot next to a 16.7 ms window. */
export interface Press<T> { value: T; at: number }

export class InputManager {
  private keys = new Set<string>();
  /** live pointers → the sensor they are currently over */
  private pointers = new Map<number, Area | null>();
  private buttonQueue: Press<number>[] = [];
  private areaQueue: Press<Area>[] = [];
  /** pads a hand console is currently holding, counted so overlapping sources don't release early */
  private panel = new Map<Area, number>();
  /** whether a console's `A` sensors also count as the eight buttons (there are none else on it) */
  panelButtons = true;
  private layout: () => Layout = () => ({ cx: 0, cy: 0, radius: 1 });

  init(canvas: HTMLCanvasElement, getLayout: () => Layout) {
    this.layout = getLayout;

    window.addEventListener('keydown', (e) => {
      const btn = KEY_MAP[e.code];
      if (!btn || this.keys.has(e.code)) return;
      this.keys.add(e.code);
      const at = e.timeStamp || performance.now();
      this.buttonQueue.push({ value: btn, at });
      for (const a of spokeAreas(btn)) this.areaQueue.push({ value: a, at });
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));

    canvas.style.touchAction = 'none';
    const at = (e: PointerEvent): { area: Area | null; x: number; y: number } => {
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      return { area: areaAt(x, y, this.layout()), x, y };
    };

    canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      /* synthetic pointers (tests, autoplay) have no capture target — not fatal */
      try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      const { area, x, y } = at(e);
      const when = e.timeStamp || performance.now();
      this.pointers.set(e.pointerId, area);
      if (area) this.areaQueue.push({ value: area, at: when });
      /* the outer ring doubles as the eight buttons; only a fresh press counts */
      const L = this.layout();
      if (isOuter(x, y, L)) this.buttonQueue.push({ value: buttonAt(x, y, L), at: when });
    });

    /* dragging across sensors is how slides get traced — no button presses here */
    canvas.addEventListener('pointermove', (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      const { area } = at(e);
      if (area !== this.pointers.get(e.pointerId)) {
        this.pointers.set(e.pointerId, area);
        if (area) this.areaQueue.push({ value: area, at: e.timeStamp || performance.now() });
      }
    });

    const release = (e: PointerEvent) => { this.pointers.delete(e.pointerId); };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);
    canvas.addEventListener('pointerleave', release);
  }

  /**
   * A console sensor going down. The console reports whole-panel snapshots at ~100 Hz, so the app
   * diffs them and calls this only on a transition; `at` is the frame's arrival time.
   */
  panelDown(area: Area, at: number) {
    const pad = padOf(area);
    const n = (this.panel.get(pad) ?? 0) + 1;
    this.panel.set(pad, n);
    if (n > 1) return;
    this.areaQueue.push({ value: pad, at });
    if (this.panelButtons && pad[0] === 'A') this.buttonQueue.push({ value: parseInt(pad.slice(1), 10), at });
  }

  panelUp(area: Area) {
    const pad = padOf(area);
    const n = (this.panel.get(pad) ?? 0) - 1;
    if (n > 0) this.panel.set(pad, n);
    else this.panel.delete(pad);
  }

  /** Drop every console hold — called when the cable is pulled so nothing sticks. */
  panelClear() {
    this.panel.clear();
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
