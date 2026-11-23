import type { FontFamilyId } from '../fonts';
import type { Point } from '../geometry';

export type ObjectId = string;

/** Colour as "#rrggbb". */
export type HexColor = string;

/**
 * Position, size and rotation of an object, stored in PDF space (points, Y axis up), so that
 * objects stay attached to the page content when the page is rotated later.
 * `width` and `height` are measured along the object's own axes; `angle` is counter-clockwise,
 * in degrees, relative to the PDF space axes.
 */
export interface ObjectFrame {
  readonly center: Point;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
}

interface EditObjectBase {
  readonly id: ObjectId;
  readonly pageIndex: number;
  readonly frame: ObjectFrame;
  /** 0 (invisible) … 1 (opaque). */
  readonly opacity: number;
}

export type ShapeKind = 'rectangle' | 'ellipse';
export type LineStyle = 'solid' | 'dashed' | 'dotted';

export interface ShapeObject extends EditObjectBase {
  readonly kind: 'shape';
  readonly shape: ShapeKind;
  readonly stroke: HexColor | null;
  readonly fill: HexColor | null;
  /** Line width in points. */
  readonly strokeWidth: number;
  readonly lineStyle: LineStyle;
}

/**
 * Objects defined by points. Points are in the object's local space: points relative to the
 * frame centre, X right, Y down, before the frame's rotation — so moving, rotating and resizing
 * work through the frame exactly like for rectangles.
 */
export interface LineObject extends EditObjectBase {
  readonly kind: 'line';
  readonly points: readonly [Point, Point];
  readonly stroke: HexColor;
  readonly strokeWidth: number;
  readonly lineStyle: LineStyle;
  readonly arrowStart: boolean;
  readonly arrowEnd: boolean;
}

export interface PolygonObject extends EditObjectBase {
  readonly kind: 'polygon';
  readonly points: readonly Point[];
  readonly stroke: HexColor | null;
  readonly fill: HexColor | null;
  readonly strokeWidth: number;
  readonly lineStyle: LineStyle;
}

/** A freehand drawing (pen or highlighter). */
export interface InkStroke extends EditObjectBase {
  readonly kind: 'ink';
  readonly points: readonly Point[];
  /** Pen pressure 0…1 for each point, or null for a mouse (constant width). */
  readonly pressures: readonly number[] | null;
  readonly color: HexColor;
  /** Nominal line width in points. */
  readonly width: number;
  /** Highlighter: drawn with "multiply", so the text underneath stays readable. */
  readonly highlighter: boolean;
}

export type TextAlign = 'left' | 'center' | 'right' | 'justify';

export interface TextStyle {
  readonly fontFamily: FontFamilyId;
  /** Font size in points. */
  readonly fontSize: number;
  readonly color: HexColor;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly align: TextAlign;
  /** Distance between baselines as a multiple of the font size. */
  readonly lineHeight: number;
}

/**
 * A text box. `frame.width` is the wrapping width; `frame.height` follows from the text
 * (it is recalculated whenever the text, width or style changes).
 */
export interface TextObject extends EditObjectBase {
  readonly kind: 'text';
  readonly text: string;
  readonly style: TextStyle;
}

/** A filled rectangle that covers content. It does not remove anything from the file. */
export interface WhiteoutRect extends EditObjectBase {
  readonly kind: 'whiteout';
  readonly color: HexColor;
}

/**
 * Everything the user added on top of the original document. Images, annotations and
 * redaction marks join this union in later stages.
 */
export type EditObject =
  ShapeObject | TextObject | WhiteoutRect | LineObject | PolygonObject | InkStroke;

/** Objects whose geometry is a list of points in local space. */
export type PointObject = LineObject | PolygonObject | InkStroke;

export type EditObjectKind = EditObject['kind'];
