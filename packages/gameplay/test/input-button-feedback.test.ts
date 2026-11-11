import { afterEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import type { Area } from '../src/areas';
import { InputManager, type ButtonPress } from '../src/input';

const LAYOUT = { cx: 0, cy: 0, radius: 100 };

// Real Node EventTarget dispatch; only the canvas style/geometry boundary is supplied.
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

const pointer = (type: string, at: number, pointerId = 1, clientX = 40, clientY = -90) =>
  inputEvent(type, at, { pointerId, clientX, clientY });
const key = (type: string, at: number, code = 'KeyW', repeat = false) =>
  inputEvent(type, at, { code, repeat });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('optional immediate button feedback', () => {
  test('exported payload and nullable callback contract', () => {
    expectTypeOf<ButtonPress>().toEqualTypeOf<{
      button: number; at: number; eventAt: number; source: 'keyboard' | 'pointer' | 'serial';
    }>();
    expectTypeOf<InputManager['onButtonPress']>().toEqualTypeOf<((press: ButtonPress) => void) | null>();
  });

  test('defaults to no subscriber, leaving old queues/holds intact with no clock samples', () => {
    const { input, windowTarget, canvas } = browserTargets();
    const now = vi.spyOn(performance, 'now');
    expect(input.onButtonPress).toBeNull();
    windowTarget.dispatchEvent(key('keydown', 10));
    canvas.dispatchEvent(pointer('pointerdown', 11));
    input.panelDown('A1', 0);
    expect(input.flushButtons()).toStrictEqual([
      { value: 1, at: 10 }, { value: 1, at: 11 }, { value: 1, at: 0 },
    ]);
    expect(input.flushAreas()).toStrictEqual([
      { value: 'A1', at: 10 }, { value: 'B1', at: 10 },
      { value: 'A1', at: 11 }, { value: 'A1', at: 0 },
    ]);
    expect(input.isHeld(1)).toBe(true);
    expect(input.isAreaHeld('B1')).toBe(true);
    expect(now).not.toHaveBeenCalled();
  });

  test('keyboard empty press synchronously notifies once, without consuming either queue', () => {
    const { input, windowTarget } = browserTargets();
    const notify = vi.fn<(press: ButtonPress) => void>();
    input.onButtonPress = notify;
    windowTarget.dispatchEvent(key('keydown', 12.5));
    expect(notify.mock.calls).toStrictEqual([[{ button: 1, at: 12.5, eventAt: 12.5, source: 'keyboard' }]]);
    expect(input.flushButtons()).toStrictEqual([{ value: 1, at: 12.5 }]);
    expect(input.flushAreas()).toStrictEqual([{ value: 'A1', at: 12.5 }, { value: 'B1', at: 12.5 }]);
    expect(input.isHeld(1)).toBe(true);
    expect(input.isAreaHeld('A1')).toBe(true);
    expect(input.isAreaHeld('B1')).toBe(true);
    expect(input.flushButtons()).toStrictEqual([]);
  });

  test.each(['keyboard', 'pointer', 'serial'] as const)('%s callback sees all original pushes and held updates already finished', (source) => {
    const { input, windowTarget, canvas } = browserTargets();
    const observations: unknown[] = [];
    input.onButtonPress = press => {
      // Consume only in this observer to inspect ordering through the public API.
      observations.push({ press, buttons: input.flushButtons(), areas: input.flushAreas(),
        held: input.isHeld(1), areaHeld: input.isAreaHeld('A1'), innerHeld: input.isAreaHeld('B1') });
    };
    if (source === 'keyboard') windowTarget.dispatchEvent(key('keydown', 10));
    else if (source === 'pointer') canvas.dispatchEvent(pointer('pointerdown', 10));
    else input.panelDown('A1', 10);
    expect(observations).toStrictEqual([{
      press: { button: 1, at: 10, eventAt: 10, source }, buttons: [{ value: 1, at: 10 }],
      areas: source === 'keyboard' ? [{ value: 'A1', at: 10 }, { value: 'B1', at: 10 }] : [{ value: 'A1', at: 10 }],
      held: true, areaHeld: true, innerHeld: source === 'keyboard',
    }]);
  });

  test('invalid keys, held repeats and releases do not notify; arbitrarily fast fresh presses do', () => {
    const { input, windowTarget } = browserTargets();
    const notify = vi.fn<(press: ButtonPress) => void>();
    input.onButtonPress = notify;
    windowTarget.dispatchEvent(key('keydown', 1, 'Space'));
    windowTarget.dispatchEvent(key('keydown', 2));
    windowTarget.dispatchEvent(key('keydown', 2.001));
    windowTarget.dispatchEvent(key('keydown', 2.002, 'KeyW', true));
    windowTarget.dispatchEvent(key('keyup', 2.003));
    expect(notify).toHaveBeenCalledTimes(1);
    for (const at of [2.004, 2.005, 2.005]) {
      windowTarget.dispatchEvent(key('keydown', at));
      windowTarget.dispatchEvent(key('keyup', at));
    }
    expect(notify.mock.calls.map(([press]) => press)).toStrictEqual(
      [2, 2.004, 2.005, 2.005].map(at => ({ button: 1, at, eventAt: at, source: 'keyboard' })),
    );
    expect(input.flushButtons()).toStrictEqual([2, 2.004, 2.005, 2.005].map(at => ({ value: 1, at })));
    expect(input.flushAreas()).toHaveLength(8);
    expect(input.isHeld(1)).toBe(false);
  });

  test('serial first references only; panelUp/panelClear and non-A pads never notify', () => {
    const input = new InputManager();
    const notify = vi.fn<(press: ButtonPress) => void>();
    input.onButtonPress = notify;
    input.panelDown('A4', 0);
    input.panelDown('A4', 1);
    input.panelUp('A4');
    expect(input.isHeld(4)).toBe(true);
    input.panelDown('A4', 2);
    input.panelUp('A4');
    input.panelUp('A4');
    expect(input.isHeld(4)).toBe(false);
    expect(notify).toHaveBeenCalledTimes(1);
    input.panelDown('A4', 2.001);
    input.panelClear();
    expect(input.isHeld(4)).toBe(false);
    expect(notify).toHaveBeenCalledTimes(2);
    input.panelDown('A4', 2.001);
    for (const area of ['B4', 'C1', 'C2', 'D4', 'E4'] as Area[]) input.panelDown(area, 3);
    expect(notify.mock.calls.map(([press]) => press)).toStrictEqual(
      [0, 2.001, 2.001].map(at => ({ button: 4, at, eventAt: at, source: 'serial' })),
    );
    expect(input.flushButtons()).toStrictEqual([0, 2.001, 2.001].map(at => ({ value: 4, at })));
    expect(input.flushAreas().map(p => p.value)).toStrictEqual(['A4', 'A4', 'A4', 'B4', 'C', 'D4', 'E4']);
  });

  test('panelButtons off queues only areas, even when enabled again during an existing reference', () => {
    const input = new InputManager();
    const notify = vi.fn<(press: ButtonPress) => void>();
    input.onButtonPress = notify;
    input.panelButtons = false;
    input.panelDown('A8', 1);
    expect(input.isHeld(8)).toBe(true);
    expect(notify).not.toHaveBeenCalled();
    expect(input.flushButtons()).toStrictEqual([]);
    expect(input.flushAreas()).toStrictEqual([{ value: 'A8', at: 1 }]);
    input.panelButtons = true;
    input.panelDown('A8', 2);
    expect(notify).not.toHaveBeenCalled();
    input.panelUp('A8');
    input.panelUp('A8');
    input.panelDown('A8', 3);
    expect(notify.mock.calls).toStrictEqual([[{ button: 8, at: 3, eventAt: 3, source: 'serial' }]]);
  });

  test('same button/time across independent sources is never merged', () => {
    const { input, windowTarget, canvas } = browserTargets();
    const notify = vi.fn<(press: ButtonPress) => void>();
    const now = vi.spyOn(performance, 'now');
    input.onButtonPress = notify;
    windowTarget.dispatchEvent(key('keydown', 10));
    canvas.dispatchEvent(pointer('pointerdown', 10, 1));
    input.panelDown('A1', 10);
    canvas.dispatchEvent(pointer('pointerdown', 10, 2));
    expect(notify.mock.calls.map(([press]) => press)).toStrictEqual(
      ['keyboard', 'pointer', 'serial', 'pointer'].map(source => ({ button: 1, at: 10, eventAt: 10, source })),
    );
    expect(input.flushButtons()).toStrictEqual(Array.from({ length: 4 }, () => ({ value: 1, at: 10 })));
    expect(input.flushAreas()).toHaveLength(5);
    expect(now).not.toHaveBeenCalled();
  });

  test('only outer pointerdown notifies, never inner-only touches, moves or releases', () => {
    const { input, canvas, windowTarget } = browserTargets();
    const notify = vi.fn<(press: ButtonPress) => void>();
    input.onButtonPress = notify;
    canvas.dispatchEvent(pointer('pointermove', 1)); // no active pointer
    canvas.dispatchEvent(pointer('pointerdown', 2, 1, 0, 0)); // inner-only
    canvas.dispatchEvent(pointer('pointermove', 3)); // inner -> outer remains a slide
    canvas.dispatchEvent(pointer('pointermove', 4, 1, 90, -40));
    canvas.dispatchEvent(pointer('pointerup', 5));
    expect(notify).not.toHaveBeenCalled();
    expect(input.flushButtons()).toStrictEqual([]);
    expect(input.flushAreas().map(p => p.value)).toStrictEqual(['C', 'A1', 'A2']);
    canvas.dispatchEvent(pointer('pointerdown', 6));
    expect(notify.mock.calls).toStrictEqual([[{ button: 1, at: 6, eventAt: 6, source: 'pointer' }]]);
    canvas.dispatchEvent(pointer('pointermove', 7, 1, 0, 0));
    canvas.dispatchEvent(pointer('pointercancel', 8));
    canvas.dispatchEvent(pointer('pointerleave', 9));
    windowTarget.dispatchEvent(pointer('pointerup', 10));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(input.flushButtons()).toStrictEqual([{ value: 1, at: 6 }]);
    expect(input.flushAreas()).toStrictEqual([{ value: 'A1', at: 6 }, { value: 'C', at: 7 }]);
    expect(input.isAreaHeld('C')).toBe(false);
  });

  test.each(['keyboard', 'pointer', 'serial'] as const)('%s callback errors are isolated and original queues still flush', (source) => {
    const { input, windowTarget, canvas } = browserTargets();
    const notify = vi.fn(() => { throw new Error('audio unavailable'); });
    input.onButtonPress = notify;
    const press = (at: number) => {
      if (source === 'keyboard') windowTarget.dispatchEvent(key('keydown', at));
      else if (source === 'pointer') canvas.dispatchEvent(pointer('pointerdown', at));
      else input.panelDown('A1', at);
    };
    expect(() => press(10)).not.toThrow();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(input.isHeld(1)).toBe(true);
    expect(input.isAreaHeld('A1')).toBe(true);
    expect(input.flushButtons()).toStrictEqual([{ value: 1, at: 10 }]);
    expect(input.flushAreas()).toStrictEqual(source === 'keyboard'
      ? [{ value: 'A1', at: 10 }, { value: 'B1', at: 10 }] : [{ value: 'A1', at: 10 }]);
    windowTarget.dispatchEvent(key('keyup', 11));
    canvas.dispatchEvent(pointer('pointerup', 11));
    input.panelUp('A1');
    expect(input.isHeld(1)).toBe(false);
    input.onButtonPress = null;
    press(12);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(input.flushButtons()).toStrictEqual([{ value: 1, at: 12 }]);
  });

  test.each([0, NaN])('DOM feedback eventAt stays invalid without capture while at uses fallback raw=%s', raw => {
    const { input, windowTarget, canvas } = browserTargets();
    const notify = vi.fn<(press: ButtonPress) => void>();
    input.onButtonPress = notify;
    expect(input.captureLatency).toBe(false);
    const now = vi.spyOn(performance, 'now').mockReturnValueOnce(500).mockReturnValueOnce(501);
    windowTarget.dispatchEvent(key('keydown', raw));
    canvas.dispatchEvent(pointer('pointerdown', raw));
    expect(notify.mock.calls).toStrictEqual([
      [{ button: 1, at: 500, eventAt: NaN, source: 'keyboard' }],
      [{ button: 1, at: 501, eventAt: NaN, source: 'pointer' }],
    ]);
    expect(input.flushButtons()).toStrictEqual([{ value: 1, at: 500 }, { value: 1, at: 501 }]);
    expect(input.flushAreas()).toStrictEqual([
      { value: 'A1', at: 500 }, { value: 'B1', at: 500 }, { value: 'A1', at: 501 },
    ]);
    expect(now).toHaveBeenCalledTimes(2);
  });

  test.each([0, NaN, -1, Infinity, -Infinity, 12.5])('subscribed DOM feedback keeps original timestamp fallback and diagnostics raw=%s', raw => {
    const { input, windowTarget, canvas } = browserTargets();
    const notify = vi.fn<(press: ButtonPress) => void>();
    input.onButtonPress = notify;
    input.captureLatency = true;
    const now = vi.spyOn(performance, 'now').mockReturnValue(500);
    windowTarget.dispatchEvent(key('keydown', raw));
    canvas.dispatchEvent(pointer('pointerdown', raw));
    const at = raw || 500;
    const eventAt = Number.isFinite(raw) && raw > 0 ? raw : NaN;
    expect(notify.mock.calls.map(([press]) => press)).toStrictEqual([
      { button: 1, at, eventAt, source: 'keyboard' }, { button: 1, at, eventAt, source: 'pointer' },
    ]);
    const buttons = input.flushButtons();
    expect(buttons).toStrictEqual(['keyboard', 'pointer'].map(source => ({ value: 1, at, timing: {
      source, eventAt: Number.isFinite(raw) && raw > 0 ? raw : NaN, receivedAt: 500, queuedAt: 500,
    } })));
    const areas = input.flushAreas();
    expect(areas.map(p => p.value)).toStrictEqual(['A1', 'B1', 'A1']);
    expect(areas[0]!.timing).toBe(buttons[0]!.timing);
    expect(areas[1]!.timing).toBe(buttons[0]!.timing);
    expect(areas[2]!.timing).toBe(buttons[1]!.timing);
    expect(now).toHaveBeenCalledTimes(raw ? 4 : 6);
  });

  test.each([0, NaN, -1, Infinity, -Infinity, 12.5])('serial feedback preserves caller at=%s and existing diagnostic sampling', at => {
    const input = new InputManager();
    const notify = vi.fn<(press: ButtonPress) => void>();
    input.onButtonPress = notify;
    input.captureLatency = true;
    const now = vi.spyOn(performance, 'now').mockReturnValueOnce(100).mockReturnValueOnce(101);
    input.panelDown('A1', at);
    expect(notify.mock.calls).toStrictEqual([[{ button: 1, at, eventAt: at, source: 'serial' }]]);
    const buttons = input.flushButtons();
    expect(buttons).toStrictEqual([{ value: 1, at, timing: { source: 'serial', eventAt: at, receivedAt: 100, queuedAt: 101 } }]);
    const areas = input.flushAreas();
    expect(areas).toStrictEqual([{ value: 'A1', at, timing: buttons[0]!.timing }]);
    expect(areas[0]!.timing).toBe(buttons[0]!.timing);
    expect(now).toHaveBeenCalledTimes(2);
  });
});
