import { type Area, type Layout, pads, C_R, areaCenter, padOf } from '@wmai/gameplay';

const NS = 'http://www.w3.org/2000/svg';
const CYAN = '#66cfe4';
const BRIGHT = '#9aeeff';
const OUTLINE = 0.36;
const FILL = 0.26;

interface Sensor {
  shape: SVGPolygonElement | SVGCircleElement;
  label: SVGTextElement;
  animation?: Animation;
}

/** Input-only decoration. Layout coordinates are CSS pixels relative to host, just like InputManager.
 * The caller owns host positioning and forwards layout/input/lifecycle changes; no input listeners,
 * resize observers, persistence, judgment state, or continuously running animation loop live here.
 */
export class TouchPanelView {
  private readonly svg = document.createElementNS(NS, 'svg');
  private readonly labels = document.createElementNS(NS, 'g');
  private readonly sensors = new Map<Area, Sensor>();
  private readonly held = new Set<Area>();
  private outlines = true;
  private feedback = true;

  constructor(host: HTMLElement) {
    this.svg.classList.add('wmai-touch-panel');
    this.svg.setAttribute('aria-hidden', 'true');
    this.svg.setAttribute('focusable', 'false');
    // Deliberately SVG, not canvas: .wmai-field canvas belongs to the renderer (z=1).
    Object.assign(this.svg.style, {
      position: 'absolute', inset: '0', width: '100%', height: '100%',
      zIndex: '2', pointerEvents: 'none',
    });
    this.svg.setAttribute('pointer-events', 'none');
    for (let n = 1; n <= 8; n++) {
      for (const ring of 'ABDE') this.add(`${ring}${n}` as Area, 'polygon');
    }
    this.add('C' as Area, 'circle');
    this.labels.setAttribute('fill', '#a4d2dc');
    this.labels.setAttribute('fill-opacity', '0.65');
    this.labels.setAttribute('font-family', 'system-ui, sans-serif');
    this.labels.setAttribute('font-weight', '500');
    this.labels.setAttribute('text-anchor', 'middle');
    this.labels.setAttribute('dominant-baseline', 'central');
    this.svg.append(this.labels);
    host.append(this.svg);
  }

  /** Reuses the gameplay polygons verbatim, including their physical gaps. Nodes stay stable. */
  setLayout(L: Layout): void {
    for (const { area, poly } of pads(L)) {
      this.sensors.get(area)!.shape.setAttribute('points', poly.join(' '));
    }
    const centre = this.sensors.get('C' as Area)!.shape;
    centre.setAttribute('cx', String(L.cx));
    centre.setAttribute('cy', String(L.cy));
    centre.setAttribute('r', String(C_R * L.radius));
    for (const [area, { label }] of this.sensors) {
      const p = areaCenter(area, L);
      label.setAttribute('x', String(p.x));
      label.setAttribute('y', String(p.y));
    }
    this.labels.setAttribute('font-size', String(Math.max(7, Math.min(11, L.radius * 0.05))));
  }

  /** Independent switches; disabling feedback cancels residue but retains actual held input. */
  setEnabled(outlines: boolean, feedback: boolean): void {
    this.outlines = outlines;
    this.feedback = feedback;
    this.labels.setAttribute('visibility', outlines ? 'visible' : 'hidden');
    for (const [area, sensor] of this.sensors) {
      if (!feedback) this.cancel(sensor);
      this.paint(area, sensor);
      // Retarget an in-flight fade without restarting its clock when only the grid changes.
      if (sensor.animation) {
        (sensor.animation.effect as KeyframeEffect).setKeyframes(this.releaseFrames());
      }
    }
  }

  /** Synchronous physical state; C1/C2 share C. pulse=false silently resyncs lifecycle state. */
  setHeld(area: Area, held: boolean, pulse = true): void {
    area = padOf(area);
    const sensor = this.sensors.get(area);
    if (!sensor) return;
    if (this.held.has(area) === held) {
      if (!pulse) {
        this.cancel(sensor);
        this.paint(area, sensor);
      }
      return;
    }
    if (held) this.held.add(area);
    else this.held.delete(area);
    this.cancel(sensor);
    this.paint(area, sensor);
    if (!held && this.feedback && pulse) {
      // A same-task down/up still paints for several frames. Opacity/color only (also under
      // prefers-reduced-motion); no expansion, timer, rAF loop, or per-press DOM allocation.
      const animation = sensor.shape.animate(this.releaseFrames(), {
        duration: 240, easing: 'linear', iterations: 1, fill: 'none',
      });
      sensor.animation = animation;
      animation.onfinish = () => {
        if (sensor.animation !== animation) return;
        sensor.animation = undefined;
        animation.onfinish = null;
        animation.cancel();
      };
    }
  }

  /** Drop raw holds and all transient feedback, preserving layout and both visibility choices. */
  clear(): void {
    this.held.clear();
    for (const [area, sensor] of this.sensors) {
      this.cancel(sensor);
      this.paint(area, sensor);
    }
  }

  private add(area: Area, tag: 'polygon' | 'circle'): void {
    const shape = document.createElementNS(NS, tag);
    shape.dataset.area = area;
    shape.setAttribute('fill', '#53dcf5');
    shape.setAttribute('stroke-width', '0.8');
    shape.setAttribute('stroke-linejoin', 'round');
    shape.setAttribute('vector-effect', 'non-scaling-stroke');
    const label = document.createElementNS(NS, 'text');
    label.textContent = area;
    const sensor = { shape, label };
    this.sensors.set(area, sensor);
    this.paint(area, sensor);
    this.svg.append(shape);
    this.labels.append(label);
  }

  private paint(area: Area, { shape }: Sensor): void {
    const held = this.held.has(area);
    const active = held && this.feedback;
    shape.dataset.held = String(held);
    shape.setAttribute('fill-opacity', active ? String(FILL) : '0');
    shape.setAttribute('stroke', active ? BRIGHT : CYAN);
    shape.setAttribute('stroke-opacity', active ? '0.95' : this.outlines ? String(OUTLINE) : '0');
  }

  private releaseFrames(): Keyframe[] {
    return [
      { fillOpacity: FILL, strokeOpacity: 0.95, stroke: BRIGHT, offset: 0 },
      { fillOpacity: FILL, strokeOpacity: 0.95, stroke: BRIGHT, offset: 0.25 },
      { fillOpacity: 0, strokeOpacity: this.outlines ? OUTLINE : 0, stroke: CYAN, offset: 1 },
    ];
  }

  private cancel(sensor: Sensor): void {
    if (!sensor.animation) return;
    sensor.animation.onfinish = null;
    sensor.animation.cancel();
    sensor.animation = undefined;
  }
}
