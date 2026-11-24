import type { PageTextView, Quad, TextLineView } from '../../../application/ports';
import type { Point } from '../../../domain/geometry';

/** Caret from this far below to this far above the baseline (ems). */
const CARET_BELOW_EM = 0.25;
const CARET_ABOVE_EM = 0.85;
/** A click this close (points) to a line still hits it. */
const HIT_TOLERANCE = 2;

export function inQuad(p: Point, quad: Quad, tolerance: number): boolean {
  // The quad is convex: the point is inside when it is on the same side of every edge.
  let sign = 0;
  for (let i = 0; i < quad.length; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % quad.length];
    if (a === undefined || b === undefined) {
      return false;
    }
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const cross = ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / length;
    if (Math.abs(cross) <= tolerance) {
      continue;
    }
    const side = Math.sign(cross);
    if (sign !== 0 && side !== sign) {
      return false;
    }
    sign = side;
  }
  return true;
}

export function boundary(line: TextLineView, unit: number): number {
  const units = line.units;
  if (unit < units.length) {
    return units[unit]?.start ?? 0;
  }
  return units[units.length - 1]?.end ?? 0;
}

/** Tangent of the slant of a line's glyphs (0 for upright text). */
export function slant(line: TextLineView): number {
  const across = line.side.x * line.up.x + line.side.y * line.up.y;
  return across === 0 ? 0 : (line.side.x * line.along.x + line.side.y * line.along.y) / across;
}

/** The unit boundary of a line nearest to a point (display space). */
export function caretAt(line: TextLineView, p: Point): number {
  const dx = p.x - line.origin.x;
  const dy = p.y - line.origin.y;
  // On slanted text, the point is moved along the slant down to the baseline first.
  const height = dx * line.up.x + dy * line.up.y;
  const along = dx * line.along.x + dy * line.along.y - height * slant(line);
  let best = 0;
  let distance = Infinity;
  for (let unit = 0; unit <= line.units.length; unit++) {
    const d = Math.abs(boundary(line, unit) - along);
    if (d < distance) {
      best = unit;
      distance = d;
    }
  }
  return best;
}

/** Middle of the x-height above the baseline (ems): where a click on a line usually lands. */
const LINE_CENTER_EM = 0.3;

/** A point inside the start of a line (view coordinates; used to click it in tests). */
export function anchorOf(line: TextLineView, zoom: number): string {
  const across = line.side.x * line.up.x + line.side.y * line.up.y || 1;
  const height = (LINE_CENTER_EM * line.em) / across;
  const x = line.origin.x + line.side.x * height;
  const y = line.origin.y + line.side.y * height;
  return `${x * zoom},${y * zoom}`;
}

/** The line under a point; overlapping boxes (tall radicals) go to the nearest baseline. */
export function lineAt(
  view: PageTextView,
  p: Point,
  lines?: readonly number[],
): TextLineView | undefined {
  const candidates = (lines === undefined ? view.lines : lines.map((i) => view.lines[i])).filter(
    (l): l is TextLineView => l !== undefined && inQuad(p, l.quad, HIT_TOLERANCE),
  );
  let best: TextLineView | undefined;
  let distance = Infinity;
  for (const line of candidates) {
    const offset = (p.x - line.origin.x) * line.up.x + (p.y - line.origin.y) * line.up.y;
    const d = Math.abs(offset - LINE_CENTER_EM * line.em);
    if (d < distance) {
      best = line;
      distance = d;
    }
  }
  return best;
}

export function points(quad: Quad, zoom: number): string {
  return quad.map((p) => `${p.x * zoom},${p.y * zoom}`).join(' ');
}

export function caretPoints(line: TextLineView, unit: number): [Point, Point] {
  const a = boundary(line, unit);
  const base = { x: line.origin.x + line.along.x * a, y: line.origin.y + line.along.y * a };
  return [
    {
      x: base.x - line.up.x * CARET_BELOW_EM * line.em,
      y: base.y - line.up.y * CARET_BELOW_EM * line.em,
    },
    {
      x: base.x + line.up.x * CARET_ABOVE_EM * line.em,
      y: base.y + line.up.y * CARET_ABOVE_EM * line.em,
    },
  ];
}
