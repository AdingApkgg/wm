import { afterEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { type Area, areaCenter, padOf } from '../src/areas';
import { InputManager } from '../src/input';

const LAYOUT = { cx: 0, cy: 0, radius: 100 };
const AREAS: Area[] = ['C', ...['A', 'B', 'D', 'E'].flatMap(ring =>
  Array.from({ length: 8 }, (_, i) => `${ring}${i + 1}` as Area))];

// Same real EventTarget boundary as input-button-feedback.test.ts; no production handlers mocked.
function browserTargets() {
  const windowTarget = new EventTarget();
  const canvas = Object.assign(new EventTarget(), {
    style: { touchAction: '' },
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
  });
  vi.stubGlobal('window', windowTarget);
  const input = new InputManager();
  input.init(canvas as unknown as HTMLCanvasElement, () => LAYOUT);
  input.coarsePointer = false;
  return { input, windowTarget, canvas };
}

function inputEvent(type: string, timeStamp: number, fields: Record<string, number | string | boolean> = {}) {
  const event = new Event(type, { cancelable: true });
  for (const [key, value] of Object.entries({ timeStamp, ...fields })) {
    Object.defineProperty(event, key, { value });
  }
  return event;
}

const key = (type: string, at = 10, code = 'KeyW', repeat = false) =>
  inputEvent(type, at, { code, repeat });
function pointer(type: string, area: Area | null = 'A1', pointerId = 1, at = 10) {
  // On the spoke, r=.65 lies in the real gap between B and A.
  const p = area === null ? { x: Math.sin(Math.PI / 8) * 65, y: -Math.cos(Math.PI / 8) * 65 }
    : areaCenter(area, LAYOUT);
  return inputEvent(type, at, { pointerId, clientX: p.x, clientY: p.y });
}

function observe(input: InputManager) {
  const calls: [Area, boolean][] = [];
  const snapshots: boolean[] = [];
  input.onAreaChange = (area, held) => {
    calls.push([area, held]);
    snapshots.push(input.isAreaHeld(area));
  };
  return { calls, snapshots };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('synchronous optional feedback for all 33 touch regions', () => {
  test('public nullable callback defaults off, without clock samples or hold scans', () => {
    expectTypeOf<InputManager['onAreaChange']>().toEqualTypeOf<((area: Area, held: boolean) => void) | null>();
    const { input, windowTarget, canvas } = browserTargets();
    expect(input.onAreaChange).toBeNull();
    const now = vi.spyOn(performance, 'now');
    const held = vi.spyOn(input, 'isAreaHeld');
    windowTarget.dispatchEvent(key('keydown'));
    windowTarget.dispatchEvent(key('keyup'));
    canvas.dispatchEvent(pointer('pointerdown'));
    canvas.dispatchEvent(pointer('pointermove', 'B1'));
    canvas.dispatchEvent(pointer('pointerup'));
    input.panelDown('C1', 0);
    input.panelDown('C2', 1);
    input.panelUp('C1');
    input.panelClear();
    expect(now).not.toHaveBeenCalled();
    expect(held).not.toHaveBeenCalled();
    expect(input.flushButtons()).toStrictEqual([{ value: 1, at: 10 }, { value: 1, at: 10 }]);
    expect(input.flushAreas()).toStrictEqual(['A1', 'B1', 'A1', 'B1', 'C'].map((value, i) => ({ value, at: i === 4 ? 0 : 10 })));
  });

  test.each(AREAS)('pointer and panel give immediate down/up feedback on %s', area => {
    const { input, canvas } = browserTargets();
    const { calls, snapshots } = observe(input);
    canvas.dispatchEvent(pointer('pointerdown', area));
    expect(calls).toStrictEqual([[area, true]]);
    canvas.dispatchEvent(pointer('pointerup', area));
    expect(calls).toStrictEqual([[area, true], [area, false]]);
    input.panelDown(area, 0);
    expect(calls.at(-1)).toStrictEqual([area, true]);
    input.panelUp(area);
    expect(calls).toStrictEqual([[area, true], [area, false], [area, true], [area, false]]);
    expect(snapshots).toStrictEqual(calls.map(([, held]) => held));
    expect(input.flushAreas()).toStrictEqual([{ value: area, at: 10 }, { value: area, at: 0 }]);
  });

  test('keyboard covers A+B, ignores held repeats/unmapped keys and only releases a held mapped key', () => {
    const { input, windowTarget } = browserTargets();
    const { calls, snapshots } = observe(input);
    windowTarget.dispatchEvent(key('keydown', 1, 'Space'));
    windowTarget.dispatchEvent(key('keyup', 1));
    expect(calls).toStrictEqual([]);
    windowTarget.dispatchEvent(key('keydown', 2));
    expect(calls).toStrictEqual([['A1', true], ['B1', true]]);
    windowTarget.dispatchEvent(key('keydown', 3));
    windowTarget.dispatchEvent(key('keydown', 4, 'KeyW', true));
    expect(calls).toHaveLength(2);
    windowTarget.dispatchEvent(key('keyup', 5));
    windowTarget.dispatchEvent(key('keyup', 6));
    windowTarget.dispatchEvent(key('keyup', 6, 'Space'));
    expect(calls).toStrictEqual([['A1', true], ['B1', true], ['A1', false], ['B1', false]]);
    windowTarget.dispatchEvent(key('keydown', 7));
    expect(calls.slice(-2)).toStrictEqual([['A1', true], ['B1', true]]);
    expect(snapshots).toStrictEqual(calls.map(([, held]) => held));
    expect(input.flushButtons()).toStrictEqual([{ value: 1, at: 2 }, { value: 1, at: 7 }]);
    expect(input.flushAreas().map(p => p.at)).toStrictEqual([2, 2, 7, 7]);
  });

  test('mixed keyboard, two pointers and panel refs report logical OR, not source-local releases', () => {
    const { input, windowTarget, canvas } = browserTargets();
    const { calls, snapshots } = observe(input);
    windowTarget.dispatchEvent(key('keydown'));
    canvas.dispatchEvent(pointer('pointerdown', 'A1', 1));
    canvas.dispatchEvent(pointer('pointerdown', 'B1', 2));
    input.panelDown('A1', 0);
    windowTarget.dispatchEvent(key('keyup'));
    expect(calls.slice(-2)).toStrictEqual([['A1', true], ['B1', true]]);
    canvas.dispatchEvent(pointer('pointerup', 'A1', 1));
    expect(calls.at(-1)).toStrictEqual(['A1', true]);
    input.panelClear();
    expect(calls.at(-1)).toStrictEqual(['A1', false]);
    canvas.dispatchEvent(pointer('pointerup', 'B1', 2));
    expect(calls.at(-1)).toStrictEqual(['B1', false]);
    expect(input.isHeld(1)).toBe(false);
    expect(input.isAreaHeld('A1')).toBe(false);
    expect(input.isAreaHeld('B1')).toBe(false);
    expect(snapshots).toStrictEqual(calls.map(([, held]) => held));
    expect(input.flushButtons()).toHaveLength(3);
    expect(input.flushAreas()).toHaveLength(5);
  });

  test('moves update old/new pads after bookkeeping, including gaps and multiple IDs', () => {
    const { input, canvas } = browserTargets();
    const { calls, snapshots } = observe(input);
    expect(input.areaFor(Math.sin(Math.PI / 8) * 65, -Math.cos(Math.PI / 8) * 65)).toBeNull();
    canvas.dispatchEvent(pointer('pointermove', 'C', 99));
    canvas.dispatchEvent(pointer('pointerdown', 'A1', 1));
    canvas.dispatchEvent(pointer('pointerdown', 'A1', 2));
    canvas.dispatchEvent(pointer('pointermove', 'B1', 1));
    expect(calls).toStrictEqual([['A1', true], ['A1', true], ['A1', true], ['B1', true]]);
    canvas.dispatchEvent(pointer('pointermove', 'B1', 1));
    expect(calls).toHaveLength(4);
    canvas.dispatchEvent(pointer('pointermove', null, 1));
    expect(calls.at(-1)).toStrictEqual(['B1', false]);
    canvas.dispatchEvent(pointer('pointermove', null, 1));
    expect(calls).toHaveLength(5);
    canvas.dispatchEvent(pointer('pointermove', 'C', 1));
    canvas.dispatchEvent(pointer('pointerup', 'C', 1));
    canvas.dispatchEvent(pointer('pointerup', 'A1', 2));
    expect(calls.slice(-3)).toStrictEqual([['C', true], ['C', false], ['A1', false]]);
    expect(snapshots).toStrictEqual(calls.map(([, held]) => held));
    expect(input.flushButtons()).toStrictEqual([{ value: 1, at: 10 }, { value: 1, at: 10 }]);
    expect(input.flushAreas().map(p => p.value)).toStrictEqual(['A1', 'A1', 'B1', 'C']);
  });

  test('replacing a pointer ID invalidates its previous pad, including replacement with a gap', () => {
    const { input, canvas } = browserTargets();
    const { calls } = observe(input);
    canvas.dispatchEvent(pointer('pointerdown', 'B2'));
    canvas.dispatchEvent(pointer('pointerdown', 'E3'));
    expect(calls).toStrictEqual([['B2', true], ['B2', false], ['E3', true]]);
    canvas.dispatchEvent(pointer('pointerdown', null));
    expect(calls.at(-1)).toStrictEqual(['E3', false]);
    canvas.dispatchEvent(pointer('pointerup', null));
    expect(calls).toHaveLength(4);
    expect(input.flushAreas().map(p => p.value)).toStrictEqual(['B2', 'E3']);
  });

  test.each(['pointerup', 'pointercancel', 'pointerleave', 'window pointerup'])('%s deletes only an existing pointer before feedback', release => {
    const { input, canvas, windowTarget } = browserTargets();
    const { calls, snapshots } = observe(input);
    canvas.dispatchEvent(pointer('pointerdown', 'D4', 1));
    canvas.dispatchEvent(pointer('pointerdown', 'D4', 2));
    const target = release.startsWith('window') ? windowTarget : canvas;
    const type = release.replace('window ', '');
    target.dispatchEvent(pointer(type, 'D4', 1));
    expect(calls.at(-1)).toStrictEqual(['D4', true]);
    target.dispatchEvent(pointer(type, 'D4', 2));
    expect(calls.at(-1)).toStrictEqual(['D4', false]);
    const count = calls.length;
    for (const event of ['pointerup', 'pointercancel', 'pointerleave']) canvas.dispatchEvent(pointer(event, 'D4', 2));
    windowTarget.dispatchEvent(pointer('pointerup', 'D4', 2));
    expect(calls).toHaveLength(count);
    expect(snapshots).toStrictEqual(calls.map(([, held]) => held));
  });

  test('C1/C2 normalize to C once, refs do not queue/notify extra downs or release early', () => {
    const { input, canvas } = browserTargets();
    const { calls, snapshots } = observe(input);
    input.panelDown('C1', 0);
    input.panelDown('C2', 1);
    expect(calls).toStrictEqual([['C', true]]);
    expect(input.flushAreas()).toStrictEqual([{ value: 'C', at: 0 }]);
    input.panelUp('C1');
    expect(input.isAreaHeld('C2')).toBe(true);
    expect(calls.every(([area, held]) => area === 'C' && held)).toBe(true);
    canvas.dispatchEvent(pointer('pointerdown', 'C'));
    input.panelUp('C2');
    expect(calls.at(-1)).toStrictEqual(['C', true]);
    canvas.dispatchEvent(pointer('pointercancel', 'C'));
    expect(calls.at(-1)).toStrictEqual(['C', false]);
    input.panelDown('C2', 2);
    input.panelDown('C1', 3);
    input.panelUp('C1');
    input.panelUp('C2');
    expect(calls.at(-1)).toStrictEqual(['C', false]);
    const count = calls.length;
    input.panelUp('C1');
    expect(calls).toHaveLength(count);
    expect(snapshots).toStrictEqual(calls.map(([, held]) => held));
    expect(input.flushAreas()).toStrictEqual([{ value: 'C', at: 10 }, { value: 'C', at: 2 }]);
  });

  test('panelClear notifies all prior pads after clearing, respecting keyboard and pointer holds', () => {
    const { input, canvas, windowTarget } = browserTargets();
    windowTarget.dispatchEvent(key('keydown'));
    canvas.dispatchEvent(pointer('pointerdown', 'C'));
    for (const area of ['A1', 'B1', 'C1', 'C2', 'D8', 'E8'] as Area[]) input.panelDown(area, 0);
    const states: boolean[][] = [];
    const { calls } = observe(input);
    const record = input.onAreaChange!;
    input.onAreaChange = (area, held) => {
      record(area, held);
      states.push(['A1', 'B1', 'C', 'D8', 'E8'].map(pad => input.isAreaHeld(pad as Area)));
    };
    input.panelClear();
    expect(calls).toStrictEqual([['A1', true], ['B1', true], ['C', true], ['D8', false], ['E8', false]]);
    expect(states).toStrictEqual(Array.from({ length: 5 }, () => [true, true, true, false, false]));
    input.panelClear();
    expect(calls).toHaveLength(5);
    expect(input.flushAreas()).toHaveLength(8);
  });

  test.each(['keyboard', 'pointer', 'panel'] as const)('%s area callback runs after original queues and held updates, preserving button callback', source => {
    const { input, canvas, windowTarget } = browserTargets();
    const buttons = vi.fn();
    input.onButtonPress = buttons;
    const observations: unknown[] = [];
    input.onAreaChange = (area, held) => observations.push({ area, held, actual: input.isAreaHeld(area),
      buttons: input.flushButtons(), areas: input.flushAreas() });
    if (source === 'keyboard') windowTarget.dispatchEvent(key('keydown'));
    else if (source === 'pointer') canvas.dispatchEvent(pointer('pointerdown'));
    else input.panelDown('A1', 10);
    expect(observations).toStrictEqual([
      { area: 'A1', held: true, actual: true, buttons: [{ value: 1, at: 10 }],
        areas: (source === 'keyboard' ? ['A1', 'B1'] : ['A1']).map(value => ({ value, at: 10 })) },
      ...(source === 'keyboard' ? [{ area: 'B1', held: true, actual: true, buttons: [], areas: [] }] : []),
    ]);
    expect(buttons.mock.calls).toStrictEqual([[{ button: 1, at: 10, eventAt: 10, source: source === 'panel' ? 'serial' : source }]]);
  });

  test('throwing callbacks cannot skip derived notifications, enqueueing, moves, releases or clear', () => {
    const { input, canvas, windowTarget } = browserTargets();
    const areas = vi.fn(() => { throw new Error('visual unavailable'); });
    const buttons = vi.fn(() => { throw new Error('button unavailable'); });
    input.onAreaChange = areas;
    input.onButtonPress = buttons;
    expect(() => {
      windowTarget.dispatchEvent(key('keydown'));
      canvas.dispatchEvent(pointer('pointerdown'));
      canvas.dispatchEvent(pointer('pointermove', 'C'));
      canvas.dispatchEvent(pointer('pointercancel', 'C'));
      input.panelDown('A1', 0);
      input.panelDown('E2', 1);
      input.panelUp('E2');
      input.panelDown('D2', 2);
      input.panelClear();
      windowTarget.dispatchEvent(key('keyup'));
    }).not.toThrow();
    expect(areas.mock.calls).toStrictEqual([
      ['A1', true], ['B1', true], ['A1', true], ['A1', true], ['C', true], ['C', false],
      ['A1', true], ['E2', true], ['E2', false], ['D2', true], ['A1', true], ['D2', false],
      ['A1', false], ['B1', false],
    ]);
    expect(buttons).toHaveBeenCalledTimes(3);
    expect(input.flushButtons()).toStrictEqual([{ value: 1, at: 10 }, { value: 1, at: 10 }, { value: 1, at: 0 }]);
    expect(input.flushAreas().map(p => p.value)).toStrictEqual(['A1', 'B1', 'A1', 'C', 'A1', 'E2', 'D2']);
    expect(AREAS.every(area => !input.isAreaHeld(area))).toBe(true);
  });

  test.each([false, true])('observer off/on retains exact queues, raw timestamps, timing identity and clock samples (capture=%s)', capture => {
    function replay(subscribed: boolean, raw: number) {
      const { input, canvas, windowTarget } = browserTargets();
      input.captureLatency = capture;
      const notifications = subscribed ? observe(input) : null;
      let samples = 0;
      const now = vi.spyOn(performance, 'now').mockImplementation(() => 700.123456789 + ++samples / 1024);
      const buttons = vi.fn();
      input.onButtonPress = buttons;
      windowTarget.dispatchEvent(key('keydown', raw));
      windowTarget.dispatchEvent(key('keydown', raw, 'KeyW', true));
      canvas.dispatchEvent(pointer('pointerdown', 'A1', 1, raw));
      canvas.dispatchEvent(pointer('pointerdown', 'A1', 2, raw));
      canvas.dispatchEvent(pointer('pointermove', 'B1', 1, raw));
      canvas.dispatchEvent(pointer('pointermove', null, 1, raw));
      canvas.dispatchEvent(pointer('pointermove', 'C', 1, raw));
      input.panelDown('A1', raw);
      input.panelDown('C1', raw);
      input.panelDown('C2', raw);
      input.panelUp('C1');
      windowTarget.dispatchEvent(key('keyup', raw));
      canvas.dispatchEvent(pointer('pointerup', 'C', 1, raw));
      windowTarget.dispatchEvent(pointer('pointerup', 'A1', 2, raw));
      input.panelClear();
      const buttonQueue = input.flushButtons();
      const areaQueue = input.flushAreas();
      if (capture) {
        expect(areaQueue[0]!.timing).toBe(buttonQueue[0]!.timing);
        expect(areaQueue[1]!.timing).toBe(buttonQueue[0]!.timing);
        expect(areaQueue[2]!.timing).toBe(buttonQueue[1]!.timing);
        expect(areaQueue[6]!.timing).toBe(buttonQueue[3]!.timing);
      }
      if (notifications) expect(notifications.calls.length).toBeGreaterThan(10);
      now.mockRestore();
      return { buttonQueue, areaQueue, buttonFeedback: buttons.mock.calls, samples,
        held: AREAS.map(area => input.isAreaHeld(area)), buttonsHeld: Array.from({ length: 8 }, (_, i) => input.isHeld(i + 1)) };
    }
    for (const raw of [0, NaN, -1, Infinity, -Infinity, 12.123456789]) {
      const off = replay(false, raw);
      const on = replay(true, raw);
      expect(on).toStrictEqual(off); // No rounding: all grading/diagnostic timestamps compared raw.
      expect(off.buttonQueue.map(p => p.at).slice(-1)).toStrictEqual([raw]);
      expect(off.areaQueue.at(-1)!.value).toBe(padOf('C2'));
      if (!capture && raw) expect(off.samples).toBe(0);
    }
  });
});
