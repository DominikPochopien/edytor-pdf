import { item } from '../arrays';
import type { Point } from '../geometry';
import type { PathCommand } from './paths';

const CURVE_STEPS = 16;
/** Weight of the inner control points in a cubic Bézier curve. */
const BEZIER_WEIGHT = 3;
/** Dots are drawn as very short dashes with round caps. */
const DOT_LENGTH = 0.01;

export interface Polyline {
  readonly points: readonly Point[];
  readonly closed: boolean;
}

function cubic(a: Point, b: Point, c: Point, d: Point, t: number): Point {
  const u = 1 - t;
  return {
    x:
      u * u * u * a.x +
      BEZIER_WEIGHT * u * u * t * b.x +
      BEZIER_WEIGHT * u * t * t * c.x +
      t * t * t * d.x,
    y:
      u * u * u * a.y +
      BEZIER_WEIGHT * u * u * t * b.y +
      BEZIER_WEIGHT * u * t * t * c.y +
      t * t * t * d.y,
  };
}

/** Turns path commands into polylines (curves become short straight pieces). */
export function flattenPath(commands: readonly PathCommand[]): Polyline[] {
  const result: Polyline[] = [];
  let current: Point[] = [];
  const finish = (closed: boolean): void => {
    if (current.length > 1) {
      result.push({ points: current, closed });
    }
    current = [];
  };
  for (const c of commands) {
    switch (c.op) {
      case 'M':
        finish(false);
        current = [c.p];
        break;
      case 'L':
        current.push(c.p);
        break;
      case 'C': {
        const start = current.at(-1) ?? c.p;
        for (let i = 1; i <= CURVE_STEPS; i++) {
          current.push(cubic(start, c.c1, c.c2, c.p, i / CURVE_STEPS));
        }
        break;
      }
      case 'Z':
        finish(true);
        break;
    }
  }
  finish(false);
  return result;
}

/**
 * Splits polylines into dashes. MuPDF's JavaScript API ignores dash patterns, so dashed lines
 * are written to the PDF as separate short segments with the same look.
 */
export function applyDashes(lines: readonly Polyline[], pattern: readonly number[]): Point[][] {
  const total = pattern.reduce((sum, v) => sum + v, 0);
  if (total <= 0) {
    return lines.map((l) => [...l.points]);
  }
  const dashes: Point[][] = [];
  for (const line of lines) {
    const points = line.closed ? [...line.points, item(line.points, 0)] : line.points;
    let index = 0;
    let remaining = Math.max(pattern[0] ?? 0, DOT_LENGTH);
    let on = true;
    let dash: Point[] = [item(points, 0)];
    for (let i = 0; i < points.length - 1; i++) {
      let a = item(points, i);
      const b = item(points, i + 1);
      let segment = Math.hypot(b.x - a.x, b.y - a.y);
      while (segment > remaining) {
        const t = remaining / segment;
        const cut = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
        if (on) {
          dash.push(cut);
          dashes.push(dash);
        }
        dash = [cut];
        segment -= remaining;
        a = cut;
        on = !on;
        index = (index + 1) % pattern.length;
        remaining = on ? Math.max(pattern[index] ?? 0, DOT_LENGTH) : (pattern[index] ?? 0);
      }
      remaining -= segment;
      if (on) {
        dash.push(b);
      }
    }
    if (on && dash.length > 1) {
      dashes.push(dash);
    }
  }
  return dashes;
}
