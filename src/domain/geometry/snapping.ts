import type { Rect } from './types';

/** Shift-constrained lines go every 45°: four directions per half turn. */
const DIRECTIONS_PER_HALF_TURN = 4;

export interface SnapGuide {
  readonly orientation: 'vertical' | 'horizontal';
  /** X of a vertical guide or Y of a horizontal guide. */
  readonly position: number;
}

export interface SnapResult {
  readonly dx: number;
  readonly dy: number;
  readonly guides: readonly SnapGuide[];
}

function edges(start: number, size: number): number[] {
  return [start, start + size / 2, start + size];
}

function bestOffset(
  moving: number[],
  targets: readonly number[],
  threshold: number,
): { offset: number; at: number } | null {
  let best: { offset: number; at: number } | null = null;
  for (const m of moving) {
    for (const t of targets) {
      const offset = t - m;
      if (
        Math.abs(offset) <= threshold &&
        (best === null || Math.abs(offset) < Math.abs(best.offset))
      ) {
        best = { offset, at: t };
      }
    }
  }
  return best;
}

/**
 * Alignment while dragging: when an edge or the centre of the moving box comes within
 * `threshold` of an edge or centre of the page or another object, it snaps to it and a guide is
 * shown. Works per axis.
 */
export function computeSnap(moving: Rect, others: readonly Rect[], threshold: number): SnapResult {
  const xs = others.flatMap((r) => edges(r.x, r.width));
  const ys = others.flatMap((r) => edges(r.y, r.height));
  const snapX = bestOffset(edges(moving.x, moving.width), xs, threshold);
  const snapY = bestOffset(edges(moving.y, moving.height), ys, threshold);
  const guides: SnapGuide[] = [];
  if (snapX !== null) {
    guides.push({ orientation: 'vertical', position: snapX.at });
  }
  if (snapY !== null) {
    guides.push({ orientation: 'horizontal', position: snapY.at });
  }
  return { dx: snapX?.offset ?? 0, dy: snapY?.offset ?? 0, guides };
}

/** Snaps a direction to the nearest multiple of 45° (Shift while drawing a line). */
export function snapAngle45(
  from: { x: number; y: number },
  to: { x: number; y: number },
): { x: number; y: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  const step = Math.PI / DIRECTIONS_PER_HALF_TURN;
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;
  return { x: from.x + Math.cos(angle) * length, y: from.y + Math.sin(angle) * length };
}
