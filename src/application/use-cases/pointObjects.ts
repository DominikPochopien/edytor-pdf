import type { PageInfo } from '../../domain/document';
import type { Point } from '../../domain/geometry';
import type { DisplayFrame, EditObject, PointObject } from '../../domain/objects';
import { displayToFrame, frameToDisplay, pointObjectPad } from '../../domain/objects';

export function isPointObject(object: EditObject): object is PointObject {
  return object.kind === 'line' || object.kind === 'polygon' || object.kind === 'ink';
}

export function padOf(object: PointObject): number {
  switch (object.kind) {
    case 'line':
      return pointObjectPad(object.strokeWidth, object.arrowStart || object.arrowEnd);
    case 'polygon':
      return pointObjectPad(object.strokeWidth, false);
    case 'ink':
      return pointObjectPad(object.width, false);
  }
}

function boundsSize(points: readonly Point[]): { width: number; height: number } {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return { width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

/** Recomputes the frame size from the points (after the line width or arrows changed). */
export function refreshPointFrame<T extends PointObject>(object: T): T {
  const { width, height } = boundsSize(object.points);
  const pad = padOf(object);
  return {
    ...object,
    frame: { ...object.frame, width: width + 2 * pad, height: height + 2 * pad },
  };
}

function scalePoints(points: readonly Point[], sx: number, sy: number): Point[] {
  return points.map((p) => ({ x: p.x * sx, y: p.y * sy }));
}

/**
 * Gives an object a new frame from the screen. Rectangles simply take it; point objects (lines,
 * polygons, drawings) scale their points by the change in size, keeping the line width.
 */
export function withDisplayFrame(
  object: EditObject,
  display: DisplayFrame,
  page: PageInfo,
): EditObject {
  if (!isPointObject(object)) {
    return { ...object, frame: displayToFrame(display, page) };
  }
  const before = frameToDisplay(object.frame, page);
  const pad = padOf(object);
  const scale = (after: number, previous: number): number => {
    const inner = previous - 2 * pad;
    return inner > 0 ? Math.max(0, after - 2 * pad) / inner : 1;
  };
  const sx = scale(display.width, before.width);
  const sy = scale(display.height, before.height);
  const frame = displayToFrame(display, page);
  if (object.kind === 'line') {
    const [a, b] = object.points;
    const [start, end] = scalePoints([a, b], sx, sy);
    return refreshPointFrame({ ...object, frame, points: [start ?? a, end ?? b] });
  }
  return refreshPointFrame({ ...object, frame, points: scalePoints(object.points, sx, sy) });
}
