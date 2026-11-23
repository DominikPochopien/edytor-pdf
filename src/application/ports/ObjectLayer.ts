import type { FontFamilyId, FontFamilyInfo } from '../../domain/fonts';
import type { DisplayFrame, EditObject, ObjectId, TextStyle } from '../../domain/objects';
import type { Point } from '../../domain/geometry';

/** Tools that draw a box (drag from corner to corner). */
export type DrawingTool = 'rectangle' | 'ellipse' | 'whiteout';
/** Tools that draw by points: two for lines, several for polygons, many for freehand. */
export type PathTool = 'line' | 'arrow' | 'polygon' | 'pen' | 'highlighter';
/** 'edit-text': click a line or paragraph of the PDF to replace it with editable text. */
export type EditorTool =
  'select' | 'text' | 'edit-text' | 'eyedropper' | 'eraser' | DrawingTool | PathTool;

/** Styles used for the live preview while drawing. */
export interface ToolStyles {
  readonly pen: { readonly color: string; readonly width: number; readonly opacity: number };
  readonly highlighter: {
    readonly color: string;
    readonly width: number;
    readonly opacity: number;
  };
  readonly shape: { readonly stroke: string | null; readonly strokeWidth: number };
}

/** An object prepared for the editing layer: its frame is already in display space. */
export interface LayerObject {
  readonly object: EditObject;
  readonly display: DisplayFrame;
}

export interface ObjectLayerCallbacks {
  /** The user selected objects (or clicked away: empty list). */
  readonly onSelect: (ids: readonly ObjectId[]) => void;
  /** The user finished moving, resizing or rotating an object. Frame in display space. */
  readonly onTransform: (id: ObjectId, display: DisplayFrame, kind: 'move' | 'transform') => void;
  /** The user drew a new rectangle-like object. Frame in display space. */
  readonly onDraw: (tool: DrawingTool, display: DisplayFrame) => void;
  /** The user drew points (display space); `pressures` only for a pen tablet. */
  readonly onPath: (
    tool: PathTool,
    points: readonly Point[],
    pressures: readonly number[] | null,
  ) => void;
  /** The eraser touched these drawings. */
  readonly onErase: (ids: readonly ObjectId[]) => void;
  /** The user typed a new text box with the text tool (not called when nothing was typed). */
  readonly onTextCreated: (display: DisplayFrame, text: string) => void;
  /** The user finished editing an existing text box. */
  readonly onTextEdited: (id: ObjectId, text: string, display: DisplayFrame) => void;
  /** The user clicked with the eyedropper; point in display space. */
  readonly onPick: (point: Point) => void;
}

/** What the layer needs to know about fonts to show text. */
export interface LayerFonts {
  cssFamily(id: FontFamilyId): string;
  family(id: FontFamilyId): FontFamilyInfo | undefined;
}

/**
 * Interactive layer over one rendered page: shows the objects with selection handles and turns
 * mouse/pen gestures into callbacks. Implemented with Fabric.js; the rest of the app only sees
 * this interface, so the library can be replaced.
 */
export interface ObjectLayer {
  /** Page size in display points and the current zoom. */
  setSize(width: number, height: number, zoom: number): void;
  setObjects(objects: readonly LayerObject[]): void;
  setSelection(ids: readonly ObjectId[]): void;
  /** Selects a text object and puts the cursor in it (as soon as the object is shown). */
  startEditing(id: ObjectId): void;
  setTool(tool: EditorTool): void;
  /** Style and width of text boxes created with the text tool. */
  setTextDefaults(style: TextStyle, width: number): void;
  setToolStyles(styles: ToolStyles): void;
  /** True when the pointer (client coordinates) is over an object or a selection handle. */
  hitTest(clientX: number, clientY: number): boolean;
  dispose(): void;
}

export interface ObjectLayerFactory {
  create(host: HTMLElement, callbacks: ObjectLayerCallbacks, fonts: LayerFonts): ObjectLayer;
}
