import { describe, expect, it } from 'vitest';
import { computeSnap, snapAngle45 } from './snapping';

describe('snapping', () => {
  const page = { x: 0, y: 0, width: 600, height: 800 };

  it('snaps the centre of a box to the page centre', () => {
    const result = computeSnap({ x: 248, y: 100, width: 100, height: 50 }, [page], 5);
    expect(result.dx).toBe(2);
    expect(result.guides).toContainEqual({ orientation: 'vertical', position: 300 });
  });

  it('snaps edges to other objects on both axes', () => {
    const other = { x: 100, y: 200, width: 50, height: 50 };
    const result = computeSnap({ x: 153, y: 197, width: 20, height: 20 }, [other], 5);
    expect(result.dx).toBe(-3);
    expect(result.dy).toBe(3);
    expect(result.guides).toHaveLength(2);
  });

  it('does nothing when nothing is close', () => {
    expect(computeSnap({ x: 37, y: 61, width: 10, height: 10 }, [page], 2)).toEqual({
      dx: 0,
      dy: 0,
      guides: [],
    });
  });

  it('snaps line directions to multiples of 45°', () => {
    const p = snapAngle45({ x: 0, y: 0 }, { x: 10, y: 1 });
    expect(p.x).toBeCloseTo(Math.hypot(10, 1));
    expect(p.y).toBeCloseTo(0);
    const d = snapAngle45({ x: 0, y: 0 }, { x: 10, y: 9 });
    expect(d.x).toBeCloseTo(d.y);
  });
});
