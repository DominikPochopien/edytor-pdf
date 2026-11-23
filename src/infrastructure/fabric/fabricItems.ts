import type { FabricObject } from 'fabric';
import { Path, Point, Textbox } from 'fabric';
import type { LayerFonts, LayerObject } from '../../application/ports';
import type { EditObject, Paint } from '../../domain/objects';
import { objectPaint, toSvgPath } from '../../domain/objects';
import { textboxOptions } from './textboxOptions';

export const SELECTION_COLOR = '#2f5fd0';
export const HANDLE_SIZE = 10;
const TEXT_SELECTION_COLOR = 'rgba(47, 95, 208, 0.25)';
const NO_PAINT = '';

/** Text boxes are resized by width only (left/right handles); the font size is set in the panel. */
const TEXT_CONTROLS = { tl: false, tr: false, bl: false, br: false, mt: false, mb: false } as const;

export const COMMON_ITEM_OPTIONS = {
  originX: 'center',
  originY: 'center',
  objectCaching: false,
  borderColor: SELECTION_COLOR,
  cornerColor: SELECTION_COLOR,
  cornerStrokeColor: '#ffffff',
  cornerSize: HANDLE_SIZE,
  cornerStyle: 'circle',
  transparentCorners: false,
  padding: 0,
} as const;

export const TEXT_ITEM_OPTIONS = {
  lockScalingY: true,
  lockScalingFlip: true,
  editable: true,
  selectionColor: TEXT_SELECTION_COLOR,
  cursorColor: SELECTION_COLOR,
} as const;

export function newTextbox(text: string): Textbox {
  const box = new Textbox(text, { ...COMMON_ITEM_OPTIONS, ...TEXT_ITEM_OPTIONS });
  box.setControlsVisibility(TEXT_CONTROLS);
  return box;
}

/** Fabric path drawn exactly like the PDF writer draws the object (same Paint description). */
export function paintToPath(paint: Paint, width: number, height: number): Path {
  const path = new Path(toSvgPath(paint.path), {
    ...COMMON_ITEM_OPTIONS,
    fill: paint.fill ?? NO_PAINT,
    stroke: paint.stroke ?? NO_PAINT,
    strokeWidth: paint.stroke === null ? 0 : paint.strokeWidth,
    strokeDashArray: paint.dash === null ? null : [...paint.dash],
    strokeLineCap: paint.lineCap,
    strokeLineJoin: paint.lineCap === 'round' ? 'round' : 'miter',
    strokeUniform: true,
    globalCompositeOperation: paint.blend === 'multiply' ? 'multiply' : 'source-over',
  });
  // Path points are already relative to the object's centre.
  path.set({ pathOffset: new Point(0, 0), width, height });
  return path;
}

/** Changes in this key require a new Fabric object (the drawn geometry or style changed). */
export function geometryKey(object: EditObject): string {
  if (object.kind === 'text') {
    return 'text';
  }
  return JSON.stringify([objectPaint(object), object.frame.width, object.frame.height]);
}

export function createItem({ object, display }: LayerObject): FabricObject {
  if (object.kind === 'text') {
    return newTextbox(object.text);
  }
  return paintToPath(objectPaint(object), display.width, display.height);
}

/** Puts the item where the model says (position, rotation, opacity; for text: style and text). */
export function updateItem(
  item: FabricObject,
  { object, display }: LayerObject,
  fonts: LayerFonts,
): void {
  const position = {
    left: display.center.x,
    top: display.center.y,
    angle: display.angle,
    scaleX: 1,
    scaleY: 1,
    opacity: object.opacity,
  };
  if (object.kind === 'text' && item instanceof Textbox) {
    if (!item.isEditing) {
      item.set({ text: object.text });
    }
    item.set({ ...textboxOptions(object.style, display.width, fonts), ...position });
    item.initDimensions();
  } else {
    item.set({ ...position, width: display.width, height: display.height });
  }
  item.setCoords();
}
