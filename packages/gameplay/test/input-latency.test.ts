import { afterEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import type { Area } from '../src/areas';
import { InputManager, type InputSource, type Press, type PressTiming } from '../src/input';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Real Node dispatch; only the canvas geometry/style boundary is supplied. */
function browserTargets() {
  const windowTarget = new EventTarget();
  const canvas = Object.assign(new EventTarget(), {
    style: { touchAction: '' },
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
  });
  vi.stubGlobal('window', windowTarget);
  const input = new InputManager();
  input.init(canvas as unknown as HTMLCanvasElement, () => ({ cx: 0, cy: 0, radius: 100 }));
  return { input, windowTarget, canvas };
}

function inputEvent(type: string, timeStamp: number, fields: Record<string, number | string> = {}) {
  const event = new Event(type, { cancelable: true });
  for (const [key, value] of Object.entries({ timeStamp, ...fields })) {
    Object.defineProperty(event, key, { value });
  }
  return event;
}

const DOM_TIMESTAMPS = [
  { raw: 0, at: 502, eventAt: NaN, samples: 3 },
  { raw: NaN, at: 502, eventAt: NaN, samples: 3 },
  { raw: -1, at: -1, eventAt: NaN, samples: 2 },
  { raw: Infinity, at: Infinity, eventAt: NaN, samples: 2 },
  { raw: -Infinity, at: -Infinity, eventAt: NaN, samples: 2 },
  { raw: 12.5, at: 12.5, eventAt: 12.5, samples: 2 },
];

describe('diagnostic event origin is independent of grading time', () => {
  test.each(DOM_TIMESTAMPS)('keyboard raw=$raw preserves grading at=$at', ({ raw, at, eventAt, samples }) => {
    const { input, windowTarget } = browserTargets();
    input.captureLatency = true;
    const now = vi.spyOn(performance, 'now')
      .mockReturnValueOnce(500).mockReturnValueOnce(502).mockReturnValueOnce(505);
    windowTarget.dispatchEvent(inputEvent('keydown', raw, { code: 'KeyW' }));
    const buttons = input.flushButtons();
    const areas = input.flushAreas();
    expect(buttons).toStrictEqual([
      { value: 1, at, timing: { source: 'keyboard', eventAt, receivedAt: 500, queuedAt: samples === 3 ? 505 : 502 } },
    ]);
    expect(areas.map(p => p.value)).toStrictEqual(['A1', 'B1']);
    expect(areas.every(p => p.at === at && p.timing === buttons[0]!.timing)).toBe(true);
    expect(now).toHaveBeenCalledTimes(samples);
  });

  test.each(DOM_TIMESTAMPS)('pointer down/move raw=$raw preserves grading at=$at', ({ raw, at, eventAt, samples }) => {
    const { input, canvas } = browserTargets();
    input.captureLatency = true;
    const now = vi.spyOn(performance, 'now')
      .mockReturnValueOnce(500).mockReturnValueOnce(502).mockReturnValueOnce(505);
    canvas.dispatchEvent(inputEvent('pointerdown', raw, { pointerId: 1, clientX: 40, clientY: -90 }));
    const buttons = input.flushButtons();
    const areas = input.flushAreas();
    expect(buttons).toStrictEqual([
      { value: 1, at, timing: { source: 'pointer', eventAt, receivedAt: 500, queuedAt: samples === 3 ? 505 : 502 } },
    ]);
    expect(areas).toStrictEqual([{ value: 'A1', at, timing: buttons[0]!.timing }]);
    expect(areas[0]!.timing).toBe(buttons[0]!.timing);
    expect(now).toHaveBeenCalledTimes(samples);

    now.mockReset().mockReturnValueOnce(500).mockReturnValueOnce(502).mockReturnValueOnce(505);
    canvas.dispatchEvent(inputEvent('pointermove', raw, { pointerId: 1, clientX: 0, clientY: 0 }));
    expect(input.flushAreas()).toStrictEqual([
      { value: 'C', at, timing: { source: 'pointer', eventAt, receivedAt: 500, queuedAt: samples === 3 ? 505 : 502 } },
    ]);
    expect(input.flushButtons()).toStrictEqual([]);
    expect(input.isAreaHeld('C')).toBe(true);
    expect(now).toHaveBeenCalledTimes(samples);
  });

  test('disabled DOM capture has no metadata or extra sampling, including grading fallback', () => {
    const { input, windowTarget, canvas } = browserTargets();
    const now = vi.spyOn(performance, 'now').mockReturnValue(600);
    windowTarget.dispatchEvent(inputEvent('keydown', 10, { code: 'KeyW' }));
    canvas.dispatchEvent(inputEvent('pointerdown', 20, { pointerId: 1, clientX: 40, clientY: -90 }));
    canvas.dispatchEvent(inputEvent('pointermove', 30, { pointerId: 1, clientX: 0, clientY: 0 }));
    expect(input.flushButtons()).toStrictEqual([{ value: 1, at: 10 }, { value: 1, at: 20 }]);
    expect(input.flushAreas()).toStrictEqual([
      { value: 'A1', at: 10 }, { value: 'B1', at: 10 }, { value: 'A1', at: 20 }, { value: 'C', at: 30 },
    ]);
    expect(now).not.toHaveBeenCalled();
    windowTarget.dispatchEvent(inputEvent('keydown', 0, { code: 'KeyE' }));
    expect(input.flushButtons()).toStrictEqual([{ value: 2, at: 600 }]);
    expect(input.flushAreas()).toStrictEqual([{ value: 'A2', at: 600 }, { value: 'B2', at: 600 }]);
    expect(now).toHaveBeenCalledTimes(1);
  });

  test.each([0, NaN, -1, Infinity, 12.5])('serial eventAt preserves caller at=%s without DOM normalization', (at) => {
    const input = new InputManager();
    input.captureLatency = true;
    const now = vi.spyOn(performance, 'now').mockReturnValueOnce(700).mockReturnValueOnce(705);
    input.panelDown('A1', at);
    expect(input.flushButtons()).toStrictEqual([
      { value: 1, at, timing: { source: 'serial', eventAt: at, receivedAt: 700, queuedAt: 705 } },
    ]);
    expect(now).toHaveBeenCalledTimes(2);
  });
});

describe('input latency metadata (real panel input)', () => {
  test('capture is opt-in and default presses keep exactly value/at without clock sampling', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(900);
    const input = new InputManager();
    expect(input.captureLatency).toBe(false);

    input.panelDown('A4', 0);
    input.panelDown('B3', 12.5);
    input.panelDown('A4', 99);
    input.panelUp('A4');
    expect(input.isHeld(4)).toBe(true);
    input.panelUp('A4');
    expect(input.isHeld(4)).toBe(false);
    input.panelUp('B3');
    expect(input.isAreaHeld('B3')).toBe(false);
    expect(input.flushButtons()).toStrictEqual([{ value: 4, at: 0 }]);
    expect(input.flushAreas()).toStrictEqual([{ value: 'A4', at: 0 }, { value: 'B3', at: 12.5 }]);
    expect(now).not.toHaveBeenCalled();
  });

  test('one serial invocation shares timing across derived presses, not across invocations', () => {
    const now = vi.spyOn(performance, 'now')
      .mockReturnValueOnce(700).mockReturnValueOnce(703)
      .mockReturnValueOnce(710).mockReturnValueOnce(715);
    const input = new InputManager();
    input.captureLatency = true;
    input.panelDown('A4', 12.5);
    input.panelDown('A2', 0);

    const buttons = input.flushButtons();
    const areas = input.flushAreas();
    expect(buttons).toStrictEqual([
      { value: 4, at: 12.5, timing: { source: 'serial', eventAt: 12.5, receivedAt: 700, queuedAt: 703 } },
      { value: 2, at: 0, timing: { source: 'serial', eventAt: 0, receivedAt: 710, queuedAt: 715 } },
    ]);
    expect(areas).toStrictEqual([
      { value: 'A4', at: 12.5, timing: { source: 'serial', eventAt: 12.5, receivedAt: 700, queuedAt: 703 } },
      { value: 'A2', at: 0, timing: { source: 'serial', eventAt: 0, receivedAt: 710, queuedAt: 715 } },
    ]);
    expect(buttons[0]!.timing).toBe(areas[0]!.timing);
    expect(buttons[1]!.timing).toBe(areas[1]!.timing);
    expect(buttons[0]!.timing).not.toBe(buttons[1]!.timing);
    expect(input.flushButtons()).toStrictEqual([]);
    expect(input.flushAreas()).toStrictEqual([]);
    expect(input.isHeld(4)).toBe(true);
    expect(input.isAreaHeld('A2')).toBe(true);
    expect(now).toHaveBeenCalledTimes(4);
  });

  test('repeated holds still sample entry but neither requeue nor release early', () => {
    const now = vi.spyOn(performance, 'now')
      .mockReturnValueOnce(100).mockReturnValueOnce(101)
      .mockReturnValueOnce(200) // duplicate hold: entry only, no queue timestamp
      .mockReturnValueOnce(300).mockReturnValueOnce(301);
    const input = new InputManager();
    input.captureLatency = true;
    input.panelDown('A1', 1);
    input.panelDown('A1', 2);
    input.panelUp('A1');
    expect(input.isHeld(1)).toBe(true);
    expect(input.flushButtons()).toStrictEqual([
      { value: 1, at: 1, timing: { source: 'serial', eventAt: 1, receivedAt: 100, queuedAt: 101 } },
    ]);
    input.panelUp('A1');
    expect(input.isHeld(1)).toBe(false);
    input.panelDown('A1', 3);
    expect(input.flushButtons()).toStrictEqual([
      { value: 1, at: 3, timing: { source: 'serial', eventAt: 3, receivedAt: 300, queuedAt: 301 } },
    ]);
    expect(now).toHaveBeenCalledTimes(5);
  });

  test('C1/C2 deduplication and reference-counted holds are unchanged with capture enabled', () => {
    const now = vi.spyOn(performance, 'now')
      .mockReturnValueOnce(600).mockReturnValueOnce(601).mockReturnValueOnce(602);
    const input = new InputManager();
    input.captureLatency = true;
    input.panelDown('C1' as Area, 5);
    input.panelDown('C2' as Area, 6);
    expect(input.flushAreas()).toStrictEqual([
      { value: 'C', at: 5, timing: { source: 'serial', eventAt: 5, receivedAt: 600, queuedAt: 601 } },
    ]);
    expect(input.flushButtons()).toStrictEqual([]);
    input.panelUp('C1' as Area);
    expect(input.isAreaHeld('C2' as Area)).toBe(true);
    input.panelUp('C2' as Area);
    expect(input.isAreaHeld('C')).toBe(false);
    expect(now).toHaveBeenCalledTimes(3);
  });

  test('switching capture never changes pending or already flushed presses or holds', () => {
    const now = vi.spyOn(performance, 'now')
      .mockReturnValueOnce(800).mockReturnValueOnce(801)
      .mockReturnValueOnce(900).mockReturnValueOnce(901);
    const input = new InputManager();
    input.panelDown('A1', -10);
    input.captureLatency = true;
    expect(input.isHeld(1)).toBe(true);
    input.panelDown('A2', 0);
    input.captureLatency = false;
    expect(input.isHeld(2)).toBe(true);
    input.panelDown('A3', 30);
    const buttons = input.flushButtons();
    const areas = input.flushAreas();
    const expectedButtons = [
      { value: 1, at: -10 },
      { value: 2, at: 0, timing: { source: 'serial', eventAt: 0, receivedAt: 800, queuedAt: 801 } },
      { value: 3, at: 30 },
    ];
    expect(buttons).toStrictEqual(expectedButtons);
    expect(areas).toStrictEqual([
      { value: 'A1', at: -10 },
      { value: 'A2', at: 0, timing: { source: 'serial', eventAt: 0, receivedAt: 800, queuedAt: 801 } },
      { value: 'A3', at: 30 },
    ]);
    input.captureLatency = true;
    input.panelDown('B4', 40);
    expect(buttons).toStrictEqual(expectedButtons);
    expect(input.isHeld(1)).toBe(true);
    expect(input.isHeld(2)).toBe(true);
    expect(input.isHeld(3)).toBe(true);
    expect(now).toHaveBeenCalledTimes(4);
  });

  test('panelClear releases holds without clearing or retiming queued presses', () => {
    const now = vi.spyOn(performance, 'now')
      .mockReturnValueOnce(500).mockReturnValueOnce(501)
      .mockReturnValueOnce(510).mockReturnValueOnce(511);
    const input = new InputManager();
    input.captureLatency = true;
    input.panelDown('A5', 7);
    input.panelClear();
    expect(input.isHeld(5)).toBe(false);
    expect(input.isAreaHeld('A5')).toBe(false);
    input.panelDown('A5', 8);
    expect(input.isHeld(5)).toBe(true);
    expect(input.flushAreas()).toStrictEqual([
      { value: 'A5', at: 7, timing: { source: 'serial', eventAt: 7, receivedAt: 500, queuedAt: 501 } },
      { value: 'A5', at: 8, timing: { source: 'serial', eventAt: 8, receivedAt: 510, queuedAt: 511 } },
    ]);
    expect(input.flushButtons()).toStrictEqual([
      { value: 5, at: 7, timing: { source: 'serial', eventAt: 7, receivedAt: 500, queuedAt: 501 } },
      { value: 5, at: 8, timing: { source: 'serial', eventAt: 8, receivedAt: 510, queuedAt: 511 } },
    ]);
    expect(now).toHaveBeenCalledTimes(4);
  });

  test('capture does not enable virtual buttons when panelButtons is disabled', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValueOnce(123).mockReturnValueOnce(124);
    const input = new InputManager();
    input.panelButtons = false;
    input.captureLatency = true;
    input.panelDown('A8', 9);
    expect(input.flushButtons()).toStrictEqual([]);
    expect(input.flushAreas()).toStrictEqual([
      { value: 'A8', at: 9, timing: { source: 'serial', eventAt: 9, receivedAt: 123, queuedAt: 124 } },
    ]);
    expect(input.isHeld(8)).toBe(true);
    expect(now).toHaveBeenCalledTimes(2);
  });

  test('receivedAt precedes hold bookkeeping and queuedAt follows it', () => {
    const input = new InputManager();
    input.captureLatency = true;
    vi.spyOn(performance, 'now')
      .mockImplementationOnce(() => {
        expect(input.isHeld(6)).toBe(false);
        return 100;
      })
      .mockImplementationOnce(() => {
        expect(input.isHeld(6)).toBe(true);
        return 110;
      });
    input.panelDown('A6', 1);
    expect(input.flushButtons()).toStrictEqual([
      { value: 6, at: 1, timing: { source: 'serial', eventAt: 1, receivedAt: 100, queuedAt: 110 } },
    ]);
  });

  test('exported timing types keep Press value/at compatible', () => {
    expectTypeOf<InputSource>().toEqualTypeOf<'keyboard' | 'pointer' | 'serial'>();
    expectTypeOf<PressTiming>().toEqualTypeOf<{ source: InputSource; eventAt: number; receivedAt: number; queuedAt: number }>();
    expectTypeOf<Press<number>>().toEqualTypeOf<{ value: number; at: number; timing?: PressTiming }>();
  });
});
