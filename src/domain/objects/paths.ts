import { item } from '../arrays';
import type { Point } from '../geometry';
import type { DisplayFrame } from './frame';
import type {
  EditObject,
  HexColor,
  InkStroke,
  LineObject,
  LineStyle,
  PolygonObject,
  ShapeObject,
} from './types';

/** Path commands shared by the editing layer (Fabric.js) and the PDF writer (MuPDF). */
export type PathCommand =
  | { readonly op: 'M' | 'L'; readonly p: Point }
  | { readonly op: 'C'; readonly c1: Point; readonly c2: Point; readonly p: Point }
  | { readonly op: 'Z' };

export interface Paint {
  readonly path: readonly PathCommand[];
  readonly fill: HexColor | null;
  readonly stroke: HexColor | null;
  readonly strokeWidth: number;
  /** Dash pattern in points (on, off, …), or null for a solid line. */
  readonly dash: readonly number[] | null;
  readonly lineCap: 'butt' | 'round';
  readonly blend: 'normal' | 'multiply';
  readonly opacity: number;
}

/** Bézier constant for drawing a quarter circle. */
const KAPPA = 0.5522847498;
const DASH_ON = 3;
const DASH_OFF = 2;
const DOT_GAP = 2;
/** Arrowhead length and half-width as multiples of the line width (plus a minimum). */
const ARROW_LENGTH_FACTOR = 4;
const ARROW_MIN_LENGTH = 6;
const ARROW_HALF_WIDTH_RATIO = 0.5;
/** Pen width at zero pressure, as a fraction of the nominal width. */
const MIN_PRESSURE_WIDTH = 0.35;
const CAP_SEGMENTS = 8;
const CHAIKIN_ITERATIONS = 2;
const CHAIKIN_NEAR = 0.25;
const CHAIKIN_FAR = 0.75;

export function dashPattern(style: LineStyle, width: number): readonly number[] | null {
  const w = Math.max(width, 1);
  switch (style) {
    case 'solid':
      return null;
    case 'dashed':
      return [DASH_ON * w, DASH_OFF * w];
    case 'dotted':
      // Zero-length dashes with round caps draw dots.
      return [0, DOT_GAP * w];
  }
}

function lineCapFor(style: LineStyle): 'butt' | 'round' {
  return style === 'dotted' ? 'round' : 'butt';
}

export function rectanglePath(width: number, height: number): PathCommand[] {
  const x = width / 2;
  const y = height / 2;
  return [
    { op: 'M', p: { x: -x, y: -y } },
    { op: 'L', p: { x, y: -y } },
    { op: 'L', p: { x, y } },
    { op: 'L', p: { x: -x, y } },
    { op: 'Z' },
  ];
}

export function ellipsePath(width: number, height: number): PathCommand[] {
  const rx = width / 2;
  const ry = height / 2;
  const kx = rx * KAPPA;
  const ky = ry * KAPPA;
  return [
    { op: 'M', p: { x: rx, y: 0 } },
    { op: 'C', c1: { x: rx, y: ky }, c2: { x: kx, y: ry }, p: { x: 0, y: ry } },
    { op: 'C', c1: { x: -kx, y: ry }, c2: { x: -rx, y: ky }, p: { x: -rx, y: 0 } },
    { op: 'C', c1: { x: -rx, y: -ky }, c2: { x: -kx, y: -ry }, p: { x: 0, y: -ry } },
    { op: 'C', c1: { x: kx, y: -ry }, c2: { x: rx, y: -ky }, p: { x: rx, y: 0 } },
    { op: 'Z' },
  ];
}

function polylinePath(points: readonly Point[], closed: boolean): PathCommand[] {
  const commands: PathCommand[] = points.map((p, i) => ({ op: i === 0 ? 'M' : 'L', p }));
  return closed ? [...commands, { op: 'Z' }] : commands;
}

export function arrowLength(width: number): number {
  return Math.max(ARROW_MIN_LENGTH, ARROW_LENGTH_FACTOR * width);
}

/** Triangle pointing at `tip`, coming from `from`. */
export function arrowHead(tip: Point, from: Point, width: number): [Point, Point, Point] {
  const dx = tip.x - from.x;
  const dy = tip.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  const ux = dx / length;
  const uy = dy / length;
  const size = arrowLength(width);
  const half = size * ARROW_HALF_WIDTH_RATIO;
  const base = { x: tip.x - ux * size, y: tip.y - uy * size };
  return [
    tip,
    { x: base.x - uy * half, y: base.y + ux * half },
    { x: base.x + uy * half, y: base.y - ux * half },
  ];
}

function linePath(line: LineObject): PathCommand[] {
  const [a, b] = line.points;
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const shorten = (from: Point, to: Point): Point => {
    // The line stops inside the arrowhead, so it never pokes out of the tip.
    const t = Math.min(arrowLength(line.strokeWidth) / 2 / length, 1 / 2);
    return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
  };
  const start = line.arrowStart ? shorten(a, b) : a;
  const end = line.arrowEnd ? shorten(b, a) : b;
  const commands: PathCommand[] = [
    { op: 'M', p: start },
    { op: 'L', p: end },
  ];
  if (line.arrowEnd) {
    commands.push(...polylinePath(arrowHead(b, a, line.strokeWidth), true));
  }
  if (line.arrowStart) {
    commands.push(...polylinePath(arrowHead(a, b, line.strokeWidth), true));
  }
  return commands;
}

/** Chaikin corner cutting: rounds a polyline while keeping its end points. */
export interface WeightedPoint {
  readonly x: number;
  readonly y: number;
  /** Line width at this point. */
  readonly w: number;
}

export function smoothPolyline(
  points: readonly WeightedPoint[],
  iterations = CHAIKIN_ITERATIONS,
): { x: number; y: number; w: number }[] {
  let current: { x: number; y: number; w: number }[] = points.map((p) => ({
    x: p.x,
    y: p.y,
    w: p.w,
  }));
  for (let n = 0; n < iterations && current.length > 2; n++) {
    const next: { x: number; y: number; w: number }[] = [item(current, 0)];
    for (let i = 0; i < current.length - 1; i++) {
      const p = item(current, i);
      const q = item(current, i + 1);
      next.push(
        {
          x: p.x * CHAIKIN_FAR + q.x * CHAIKIN_NEAR,
          y: p.y * CHAIKIN_FAR + q.y * CHAIKIN_NEAR,
          w: p.w * CHAIKIN_FAR + q.w * CHAIKIN_NEAR,
        },
        {
          x: p.x * CHAIKIN_NEAR + q.x * CHAIKIN_FAR,
          y: p.y * CHAIKIN_NEAR + q.y * CHAIKIN_FAR,
          w: p.w * CHAIKIN_NEAR + q.w * CHAIKIN_FAR,
        },
      );
    }
    next.push(item(current, -1));
    current = next;
  }
  return current;
}

function capPoints(center: Point, radius: number, fromAngle: number): Point[] {
  return Array.from({ length: CAP_SEGMENTS + 1 }, (_, i) => {
    const angle = fromAngle + (Math.PI * i) / CAP_SEGMENTS;
    return { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius };
  });
}

/** Width of the pen line at a point, from the pen pressure. */
export function pressureWidth(width: number, pressure: number | undefined): number {
  if (pressure === undefined) {
    return width;
  }
  const clamped = Math.min(1, Math.max(0, pressure));
  return width * (MIN_PRESSURE_WIDTH + (1 - MIN_PRESSURE_WIDTH) * clamped);
}

/**
 * Outline of a freehand stroke as one closed polygon (left side, round end cap, right side,
 * round start cap). Drawing it as a fill gives variable width and is identical on screen and in
 * the PDF.
 */
export function strokeOutline(points: readonly Point[], widths: readonly number[]): Point[] {
  const samples = smoothPolyline(
    points.map((p, i) => ({ x: p.x, y: p.y, w: widths[i] ?? widths[0] ?? 1 })),
  );
  const first = samples[0];
  if (first === undefined) {
    return [];
  }
  if (samples.length === 1) {
    return capPoints(first, first.w / 2, 0).concat(capPoints(first, first.w / 2, Math.PI));
  }
  const left: Point[] = [];
  const right: Point[] = [];
  samples.forEach((p, i) => {
    const prev = item(samples, Math.max(0, i - 1));
    const next = item(samples, Math.min(samples.length - 1, i + 1));
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const length = Math.hypot(dx, dy) || 1;
    const nx = -dy / length;
    const ny = dx / length;
    const half = p.w / 2;
    left.push({ x: p.x + nx * half, y: p.y + ny * half });
    right.push({ x: p.x - nx * half, y: p.y - ny * half });
  });
  const last = item(samples, -1);
  const beforeLast = item(samples, samples.length - 2);
  const endDirection = Math.atan2(last.y - beforeLast.y, last.x - beforeLast.x);
  const startDirection = Math.atan2(item(samples, 1).y - first.y, item(samples, 1).x - first.x);
  const endCap = capPoints(last, last.w / 2, endDirection - Math.PI / 2);
  const startCap = capPoints(first, first.w / 2, startDirection + Math.PI / 2);
  return [...left, ...endCap, ...right.reverse(), ...startCap];
}

function inkPath(ink: InkStroke): PathCommand[] {
  const widths = ink.points.map((_, i) => pressureWidth(ink.width, ink.pressures?.[i]));
  return polylinePath(strokeOutline(ink.points, widths), true);
}

function shapePaint(shape: ShapeObject): Paint {
  const { width, height } = shape.frame;
  return {
    path: shape.shape === 'ellipse' ? ellipsePath(width, height) : rectanglePath(width, height),
    fill: shape.fill,
    stroke: shape.stroke,
    strokeWidth: shape.strokeWidth,
    dash: dashPattern(shape.lineStyle, shape.strokeWidth),
    lineCap: lineCapFor(shape.lineStyle),
    blend: 'normal',
    opacity: shape.opacity,
  };
}

function polygonPaint(polygon: PolygonObject): Paint {
  return {
    path: polylinePath(polygon.points, true),
    fill: polygon.fill,
    stroke: polygon.stroke,
    strokeWidth: polygon.strokeWidth,
    dash: dashPattern(polygon.lineStyle, polygon.strokeWidth),
    lineCap: lineCapFor(polygon.lineStyle),
    blend: 'normal',
    opacity: polygon.opacity,
  };
}

/**
 * How to draw an object (except text): one path with its fill and stroke, in the object's local
 * space. Both the editing layer and the PDF writer use this, so they draw the same thing.
 */
export function objectPaint(object: Exclude<EditObject, { kind: 'text' }>): Paint {
  switch (object.kind) {
    case 'shape':
      return shapePaint(object);
    case 'whiteout':
      return {
        path: rectanglePath(object.frame.width, object.frame.height),
        fill: object.color,
        stroke: null,
        strokeWidth: 0,
        dash: null,
        lineCap: 'butt',
        blend: 'normal',
        opacity: object.opacity,
      };
    case 'line':
      return {
        // Arrowheads are closed sub-paths: filling them gives solid heads, the open line is not filled.
        path: linePath(object),
        fill: object.arrowStart || object.arrowEnd ? object.stroke : null,
        stroke: object.stroke,
        strokeWidth: object.strokeWidth,
        dash: dashPattern(object.lineStyle, object.strokeWidth),
        lineCap: lineCapFor(object.lineStyle),
        blend: 'normal',
        opacity: object.opacity,
      };
    case 'polygon':
      return polygonPaint(object);
    case 'ink':
      return {
        path: inkPath(object),
        fill: object.color,
        stroke: null,
        strokeWidth: 0,
        dash: null,
        lineCap: 'round',
        blend: object.highlighter ? 'multiply' : 'normal',
        opacity: object.opacity,
      };
  }
}

/** SVG path data for a list of commands (used by the editing layer). */
export function toSvgPath(commands: readonly PathCommand[]): string {
  return commands
    .map((c) => {
      switch (c.op) {
        case 'M':
        case 'L':
          return `${c.op} ${c.p.x} ${c.p.y}`;
        case 'C':
          return `C ${c.c1.x} ${c.c1.y} ${c.c2.x} ${c.c2.y} ${c.p.x} ${c.p.y}`;
        case 'Z':
          return 'Z';
      }
    })
    .join(' ');
}

/**
 * Builds the frame and local points for points drawn on screen (display space). The frame is
 * the bounding box enlarged by `pad` on every side (so thin and straight lines stay clickable).
 */
export function framePoints(
  points: readonly Point[],
  pad: number,
): { display: DisplayFrame; local: Point[] } {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  return {
    display: { center, width: maxX - minX + 2 * pad, height: maxY - minY + 2 * pad, angle: 0 },
    local: points.map((p) => ({ x: p.x - center.x, y: p.y - center.y })),
  };
}

/** Space added around point objects so they are easy to grab, in points. */
export function pointObjectPad(lineWidth: number, arrows: boolean): number {
  return Math.max(lineWidth / 2, arrows ? arrowLength(lineWidth) / 2 : 0) + 2;
}

/** Points of an object in display space (local points rotated and moved by the frame). */
export function localToDisplay(points: readonly Point[], display: DisplayFrame): Point[] {
  const radians = (display.angle * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return points.map((p) => ({
    x: display.center.x + p.x * cos - p.y * sin,
    y: display.center.y + p.x * sin + p.y * cos,
  }));
}

/** Distance from point `p` to the polyline (for the eraser). */
export function distanceToPolyline(p: Point, polyline: readonly Point[]): number {
  if (polyline.length === 1) {
    const only = item(polyline, 0);
    return Math.hypot(p.x - only.x, p.y - only.y);
  }
  let best = Infinity;
  for (let i = 0; i < polyline.length - 1; i++) {
    const a = item(polyline, i);
    const b = item(polyline, i + 1);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSquared = dx * dx + dy * dy;
    const t =
      lengthSquared === 0
        ? 0
        : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared));
    best = Math.min(best, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
  }
  return best;
}

/** Simplifies a freehand line (Ramer–Douglas–Peucker), keeping pressures with their points. */
export function simplifyStroke(
  points: readonly Point[],
  pressures: readonly number[] | null,
  tolerance: number,
): { points: Point[]; pressures: number[] | null } {
  if (points.length <= 2) {
    return { points: [...points], pressures: pressures === null ? null : [...pressures] };
  }
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = true;
  keep[points.length - 1] = true;
  const stack: [number, number][] = [[0, points.length - 1]];
  for (let range = stack.pop(); range !== undefined; range = stack.pop()) {
    const [start, end] = range;
    let worst = -1;
    let worstDistance = 0;
    for (let i = start + 1; i < end; i++) {
      const distance = distanceToPolyline(item(points, i), [
        item(points, start),
        item(points, end),
      ]);
      if (distance > worstDistance) {
        worstDistance = distance;
        worst = i;
      }
    }
    if (worst !== -1 && worstDistance > tolerance) {
      keep[worst] = true;
      stack.push([start, worst], [worst, end]);
    }
  }
  const indices = keep.flatMap((k, i) => (k ? [i] : []));
  return {
    points: indices.map((i) => item(points, i)),
    pressures: pressures === null ? null : indices.map((i) => pressures[i] ?? 1),
  };
}
