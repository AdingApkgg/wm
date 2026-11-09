import { describe, expect, test } from 'bun:test';
import type { Chart as MceChart, Note as MceNote } from '@wmai/chart-engine/types';
import { type Area, padOf } from '../src/areas';
import { HANDSHAKE, PANEL_SENSORS, PanelParser, decodeFrame } from '../src/panel';
import { InputManager } from '../src/input';
import { JudgeSession } from '../src/session';
import { buildPlayables, chartTiming } from '../src/play';
import type { Layout } from '../src/slide';

const LAYOUT: Layout = { cx: 500, cy: 500, radius: 400 };

/** A nine-byte panel frame with exactly the given sensor slots touched. */
function frame(slots: number[]): number[] {
  const body = new Array(7).fill(0);
  for (const slot of slots) body[Math.floor(slot / 5)]! |= 1 << slot % 5;
  return [0x28, ...body, 0x29];
}

describe('panel frame decoding', () => {
  test('sensor slots follow the controller order: A1-8, B1-8, C1-2, D1-8, E1-8', () => {
    expect(PANEL_SENSORS[0]).toBe('A1');
    expect(PANEL_SENSORS[7]).toBe('A8');
    expect(PANEL_SENSORS[8]).toBe('B1');
    expect(PANEL_SENSORS[16]).toBe('C1');
    expect(PANEL_SENSORS[17]).toBe('C2');
    expect(PANEL_SENSORS[18]).toBe('D1');
    expect(PANEL_SENSORS[26]).toBe('E1');
    expect(PANEL_SENSORS[33]).toBe('E8');
    expect(PANEL_SENSORS).toHaveLength(35);
    expect(PANEL_SENSORS[34]).toBeNull();          // the spare flag
  });

  test('bits run low to high inside each body byte', () => {
    expect(decodeFrame(frame([0]))).toEqual([0]);
    expect(decodeFrame(frame([4]))).toEqual([4]);
    expect(decodeFrame(frame([5]))).toEqual([5]);   // second body byte, first bit
    expect(decodeFrame(frame([0, 34]))).toEqual([0, 34]);
  });

  test('a frame with nothing touched decodes to nothing', () => {
    expect(decodeFrame(frame([]))).toEqual([]);
  });
});

describe('stream parsing', () => {
  test('frames split across reads are reassembled', () => {
    const p = new PanelParser();
    const bytes = frame([3]);
    expect(p.push(bytes.slice(0, 4))).toEqual([]);
    expect(p.push(bytes.slice(4))).toEqual([[3]]);
  });

  test('noise before a frame is counted and dropped', () => {
    const p = new PanelParser();
    const frames = p.push([0x00, 0xff, 0x28, ...frame([9]).slice(1)]);
    expect(frames).toEqual([[9]]);
    expect(p.junk).toBe(2);
  });

  test('a `(` without `)` eight bytes later resyncs one byte on', () => {
    const p = new PanelParser();
    const broken = frame([1]);
    broken[8] = 0x41;                       // truncated: close delimiter missing
    const frames = p.push([...broken, ...frame([2])]);
    expect(frames).toEqual([[2]]);
    expect(p.junk).toBe(9);
  });

  test('back to back frames all come out', () => {
    const p = new PanelParser();
    expect(p.push([...frame([0]), ...frame([0, 33])])).toEqual([[0], [0, 33]]);
  });
});

describe('handshake', () => {
  test('resets, halts, writes one sensitivity per sensor, then asks for status', () => {
    expect(HANDSHAKE.slice(0, 2)).toEqual(['{RSET}', '{HALT}']);
    expect(HANDSHAKE).toHaveLength(37);
    expect(HANDSHAKE[2]).toBe('{1Ar2}');
    expect(HANDSHAKE.at(-2)).toBe('{1br2}');   // 0x62
    expect(HANDSHAKE.at(-1)).toBe('{STAT}');
  });
});

describe('console input', () => {
  test('the centre is one pad however the chart spells it', () => {
    expect(padOf('C1' as Area)).toBe('C' as Area);
    expect(padOf('C2' as Area)).toBe('C' as Area);
    expect(padOf('B5' as Area)).toBe('B5' as Area);
  });

  test('a sensor is queued once and stays held until released', () => {
    const input = new InputManager();
    input.panelDown('B3' as Area, 10);
    input.panelDown('B3' as Area, 20);              // two frames, still one pad
    expect(input.flushAreas()).toEqual([{ value: 'B3' as Area, at: 10 }]);
    expect(input.isAreaHeld('B3' as Area)).toBe(true);
    input.panelUp('B3' as Area);
    input.panelUp('B3' as Area);
    expect(input.isAreaHeld('B3' as Area)).toBe(false);
  });

  test('centre sensors report as a hold on the centre pad', () => {
    const input = new InputManager();
    input.panelDown('C1' as Area, 5);
    expect(input.isAreaHeld('C' as Area)).toBe(true);
    expect(input.flushAreas()).toEqual([{ value: 'C' as Area, at: 5 }]);
  });

  test('A sensors double as the eight buttons, B sensors do not', () => {
    const input = new InputManager();
    input.panelDown('A4' as Area, 1);
    expect(input.flushButtons()).toEqual([{ value: 4, at: 1 }]);
    expect(input.isHeld(4)).toBe(true);
    input.panelDown('B7' as Area, 2);
    expect(input.flushButtons()).toEqual([]);
  });

  test('a pulled cable releases everything', () => {
    const input = new InputManager();
    input.panelDown('A2' as Area, 1);
    input.panelClear();
    expect(input.isHeld(2)).toBe(false);
    expect(input.isAreaHeld('A2' as Area)).toBe(false);
  });
});

describe('centre notes', () => {
  const chart = (notes: Partial<MceNote>[]) =>
    ({ bpm: 120, firstMs: 0, notes, timingEvents: [] }) as unknown as MceChart;
  const touch = (beat: number, position: string): Partial<MceNote> => ({
    type: 'touch', timingMs: beat * 500, timing: beat, position,
  } as Partial<MceNote>);

  test('a C1 touch note is judged by the centre pad', () => {
    const c = chart([touch(8, 'C1')]);
    const s = new JudgeSession(
      buildPlayables(c, chartTiming(c)),
      { layout: () => LAYOUT, input: { isHeld: () => false, isAreaHeld: () => false } },
      2,
    );
    s.advance(0, 0.016);
    s.pressArea('C' as Area, s.noteAt(0)!.time);
    expect(s.counts.critical).toBe(1);
    expect(s.counts.miss).toBe(0);
  });
});
