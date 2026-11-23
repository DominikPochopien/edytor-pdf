import type { FontFamilyId, FontMatch } from '../fonts';
import type { Point, Rect } from '../geometry';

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

/** How the new text replaces text that was already in the PDF. */
export interface TextReplacement {
  /** Areas of the original text, in PDF space. */
  readonly rects: readonly Rect[];
  readonly originalText: string;
  /** Name of the original font (without the subset prefix "ABCDEF+"). */
  readonly originalFont: string;
  /**
   * "cover": the visible letters are a picture (a scan with an invisible OCR layer), so they are
   * hidden under a rectangle of `background` colour. (Real text is edited in place instead.)
   */
  readonly removal: 'cover';
  /** Page colour behind the original text (used for the cover and on screen). */
  readonly background: HexColor;
  /**
   * "embedded": the PDF's own font is used; "missing-glyphs": it lacks needed letters (e.g. Polish),
   * so a similar bundled font is used; "unusable": it cannot be used for new text at all.
   */
  readonly font: 'embedded' | 'missing-glyphs' | 'unusable';
  /** Characters that made the PDF's font unusable here (shown to the user). */
  readonly missing: string;
  /** Characters the embedded font has (only for "embedded"); others switch to `substitute`. */
  readonly embeddedCharacters?: string;
  /** Bundled font most similar to the original one. */
  readonly substitute: FontMatch;
  /** The original mixed fonts, sizes or baselines (e.g. formulas); the new text has one style. */
  readonly mixed: boolean;
}

/**
 * A text box. `frame.width` is the wrapping width; `frame.height` follows from the text
 * (it is recalculated whenever the text, width or style changes).
 */
export interface TextObject extends EditObjectBase {
  readonly kind: 'text';
  readonly text: string;
  readonly style: TextStyle;
  /** Set when the box replaces text of the original document (editing existing text). */
  readonly replaces?: TextReplacement;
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
