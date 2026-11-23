import type { PageInfo } from '../../domain/document';
import type { Point } from '../../domain/geometry';
import type {
  HexColor,
  InkStroke,
  LineObject,
  ObjectId,
  PolygonObject,
} from '../../domain/objects';
import { displayToFrame, framePoints, pointObjectPad, simplifyStroke } from '../../domain/objects';
import type { Command } from '../commands';
import { AddObjectsCommand, RemoveObjectsCommand } from '../commands';
import type { EditModel } from '../../domain/objects';
import type { IdGenerator, ShapeToolStyle } from './objectEditing';

export interface InkToolStyle {
  readonly color: HexColor;
  readonly width: number;
  readonly opacity: number;
}

export const DEFAULT_PEN_STYLE: InkToolStyle = { color: '#1d4ed8', width: 2, opacity: 1 };
export const DEFAULT_HIGHLIGHTER_STYLE: InkToolStyle = {
  color: '#facc15',
  width: 14,
  opacity: 0.5,
};
/** Freehand lines are simplified to this tolerance (points) before they are stored. */
export const INK_TOLERANCE = 0.3;
/** Shorter lines than this (points) are treated as accidental clicks. */
export const MIN_LINE_LENGTH = 2;
const MIN_POLYGON_POINTS = 3;

export function createLine(
  page: PageInfo,
  [start, end]: readonly [Point, Point],
  style: ShapeToolStyle,
  arrowEnd: boolean,
  newId: IdGenerator,
): Command | null {
  if (Math.hypot(end.x - start.x, end.y - start.y) < MIN_LINE_LENGTH) {
    return null;
  }
  const strokeWidth = style.strokeWidth;
  const { display, local } = framePoints([start, end], pointObjectPad(strokeWidth, arrowEnd));
  const [a, b] = local as [Point, Point];
  const line: LineObject = {
    id: newId(),
    kind: 'line',
    pageIndex: page.index,
    frame: displayToFrame(display, page),
    opacity: style.opacity,
    points: [a, b],
    stroke: style.stroke ?? '#000000',
    strokeWidth,
    lineStyle: style.lineStyle,
    arrowStart: false,
    arrowEnd,
  };
  return new AddObjectsCommand([line]);
}

export function createPolygon(
  page: PageInfo,
  points: readonly Point[],
  style: ShapeToolStyle,
  newId: IdGenerator,
): Command | null {
  if (points.length < MIN_POLYGON_POINTS) {
    return null;
  }
  const { display, local } = framePoints(points, pointObjectPad(style.strokeWidth, false));
  const polygon: PolygonObject = {
    id: newId(),
    kind: 'polygon',
    pageIndex: page.index,
    frame: displayToFrame(display, page),
    opacity: style.opacity,
    points: local,
    stroke: style.stroke,
    fill: style.fill,
    strokeWidth: style.strokeWidth,
    lineStyle: style.lineStyle,
  };
  return new AddObjectsCommand([polygon]);
}

export function createInk(
  page: PageInfo,
  points: readonly Point[],
  pressures: readonly number[] | null,
  style: InkToolStyle,
  highlighter: boolean,
  newId: IdGenerator,
): Command | null {
  if (points.length === 0) {
    return null;
  }
  const simplified = simplifyStroke(points, pressures, INK_TOLERANCE);
  const { display, local } = framePoints(simplified.points, pointObjectPad(style.width, false));
  const ink: InkStroke = {
    id: newId(),
    kind: 'ink',
    pageIndex: page.index,
    frame: displayToFrame(display, page),
    opacity: style.opacity,
    points: local,
    pressures: simplified.pressures,
    color: style.color,
    width: style.width,
    highlighter,
  };
  return new AddObjectsCommand([ink], 'draw');
}

/** The eraser removes whole drawings it touched, as one Undo step. */
export function eraseObjects(model: EditModel, ids: readonly ObjectId[]): Command | null {
  const command = new RemoveObjectsCommand(model, ids, 'erase');
  return command.isEmpty ? null : command;
}
