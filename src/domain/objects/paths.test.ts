import { describe, expect, it } from 'vitest';
import { applyDashes, flattenPath } from './dashes';
import {
  arrowHead,
  dashPattern,
  distanceToPolyline,
  ellipsePath,
  framePoints,
  localToDisplay,
  pressureWidth,
  rectanglePath,
  simplifyStroke,
  smoothPolyline,
  strokeOutline,
  toSvgPath,
} from './paths';

describe('paths', () => {
  it('builds rectangles and ellipses centred on the origin', () => {
    expect(toSvgPath(rectanglePath(20, 10))).toBe('M -10 -5 L 10 -5 L 10 5 L -10 5 Z');
    const ellipse = ellipsePath(20, 10);
    expect(ellipse[0]).toEqual({ op: 'M', p: { x: 10, y: 0 } });
    expect(ellipse.filter((c) => c.op === 'C')).toHaveLength(4);
  });

  it('dash patterns scale with the line width', () => {
    expect(dashPattern('solid', 2)).toBeNull();
    expect(dashPattern('dashed', 2)).toEqual([6, 4]);
    expect(dashPattern('dotted', 3)).toEqual([0, 6]);
  });

  it('arrowheads point at the tip', () => {
    const [tip, left, right] = arrowHead({ x: 10, y: 0 }, { x: 0, y: 0 }, 2);
    expect(tip).toEqual({ x: 10, y: 0 });
    expect(left.x).toBeCloseTo(2);
    expect(right.x).toBeCloseTo(2);
    expect(left.y).toBeCloseTo(-right.y);
  });

  it('pressure changes the pen width within limits', () => {
    expect(pressureWidth(10, undefined)).toBe(10);
    expect(pressureWidth(10, 1)).toBe(10);
    expect(pressureWidth(10, 0)).toBeCloseTo(3.5);
    expect(pressureWidth(10, 5)).toBe(10);
  });

  it('smooths a polyline but keeps its ends', () => {
    const smooth = smoothPolyline([
      { x: 0, y: 0, w: 1 },
      { x: 10, y: 10, w: 1 },
      { x: 20, y: 0, w: 1 },
    ]);
    expect(smooth[0]).toEqual({ x: 0, y: 0, w: 1 });
    expect(smooth.at(-1)).toEqual({ x: 20, y: 0, w: 1 });
    expect(smooth.length).toBeGreaterThan(3);
    expect(Math.max(...smooth.map((p) => p.y))).toBeLessThan(10);
  });

  it('outlines a stroke: the polygon is as wide as the pen', () => {
    const outline = strokeOutline(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      [4, 4],
    );
    const ys = outline.map((p) => p.y);
    expect(Math.max(...ys)).toBeCloseTo(2);
    expect(Math.min(...ys)).toBeCloseTo(-2);
    expect(strokeOutline([{ x: 5, y: 5 }], [2]).length).toBeGreaterThan(4);
  });

  it('frames drawn points and converts them back to the screen', () => {
    const { display, local } = framePoints(
      [
        { x: 10, y: 20 },
        { x: 30, y: 60 },
      ],
      2,
    );
    expect(display).toEqual({ center: { x: 20, y: 40 }, width: 24, height: 44, angle: 0 });
    expect(local).toEqual([
      { x: -10, y: -20 },
      { x: 10, y: 20 },
    ]);
    const rotated = localToDisplay([{ x: 10, y: 0 }], { ...display, angle: 90 });
    expect(rotated[0]!.x).toBeCloseTo(20);
    expect(rotated[0]!.y).toBeCloseTo(50);
  });

  it('measures distance to a polyline and simplifies strokes', () => {
    expect(
      distanceToPolyline({ x: 5, y: 3 }, [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
      ]),
    ).toBeCloseTo(3);
    expect(
      distanceToPolyline({ x: 13, y: 4 }, [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
      ]),
    ).toBeCloseTo(5);
    const straight = Array.from({ length: 50 }, (_, i) => ({ x: i, y: 0 }));
    const simplified = simplifyStroke(
      straight,
      straight.map(() => 0.5),
      0.3,
    );
    expect(simplified.points).toEqual([
      { x: 0, y: 0 },
      { x: 49, y: 0 },
    ]);
    expect(simplified.pressures).toEqual([0.5, 0.5]);
  });

  it('splits lines into dashes', () => {
    const lines = flattenPath([
      { op: 'M', p: { x: 0, y: 0 } },
      { op: 'L', p: { x: 20, y: 0 } },
    ]);
    const dashes = applyDashes(lines, [4, 2]);
    expect(dashes.length).toBe(4);
    expect(dashes[0]).toEqual([
      { x: 0, y: 0 },
      { x: 4, y: 0 },
    ]);
    expect(dashes[1]![0]!.x).toBeCloseTo(6);
    const curves = flattenPath(ellipsePath(10, 10));
    expect(curves[0]!.closed).toBe(true);
  });
});
