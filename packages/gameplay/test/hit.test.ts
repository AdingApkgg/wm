import { describe, expect, test } from 'bun:test';
import { type Area, areaAt } from '../src/areas';
import { InputManager } from '../src/input';
import type { Layout } from '../src/slide';

const L: Layout = { cx: 0, cy: 0, radius: 100 };

/** The first point on a circle of radius `r` that falls in a gap between pads, if any. */
function gapAt(r: number): { x: number; y: number } | null {
  for (let i = 0; i < 2000; i++) {
    const a = (i / 2000) * Math.PI * 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (areaAt(x, y, L) === null) return { x, y };
  }
  return null;
}

const input = () => new InputManager().setLayout(() => L);

describe('pointer hit test', () => {
  test('a fine pointer still falls in the gaps, like the cabinet', () => {
    const p = gapAt(80);
    expect(p).not.toBeNull();
    expect(input().areaFor(p!.x, p!.y)).toBeNull();
  });

  test('a finger in the inner band snaps to a B pad or an E diamond', () => {
    const i = input();
    i.coarsePointer = true;
    const p = gapAt(65)!;
    expect(['B', 'E']).toContain(i.areaFor(p.x, p.y)![0] as string);
  });

  test('a finger on the rim snaps to an outer pad, not to nothing', () => {
    const i = input();
    i.coarsePointer = true;
    const p = gapAt(108) ?? { x: 108, y: 0 };
    expect(['A', 'D']).toContain(i.areaFor(p.x, p.y)![0] as string);
  });

  test('a gap that belongs to no band still resolves to a sensor', () => {
    const i = input();
    i.coarsePointer = true;
    const p = gapAt(80)!;
    expect(i.areaFor(p.x, p.y)).not.toBeNull();
  });

  test('the centre stays the centre', () => {
    const i = input();
    i.coarsePointer = true;
    expect(i.areaFor(3, 2)).toBe<Area>('C');
  });

  test('a point well outside the panel is still nothing, even for a finger', () => {
    const i = input();
    i.coarsePointer = true;
    expect(i.areaFor(200, 0)).toBeNull();
  });
});
