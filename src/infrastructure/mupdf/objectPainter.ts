import type * as Mupdf from 'mupdf';
import type { ExportResources, TextExportInfo } from '../../application/ports';
import type { Rect } from '../../domain/geometry';
import type { EditObject, HexColor, Paint, PathCommand, TextObject } from '../../domain/objects';
import {
  applyDashes,
  COVER_PADDING,
  padRect,
  baselineOffset,
  flattenPath,
  hexToRgb,
  objectPaint,
  lineStart,
  UNDERLINE_OFFSET,
  UNDERLINE_THICKNESS,
} from '../../domain/objects';
import type { MupdfModule } from './MupdfEngine';

const MITER_LIMIT = 10;
const SPACE = ' ';

/** Loads each font file once per export. */
export class FontCache {
  private readonly fonts = new Map<string, Mupdf.Font>();

  constructor(
    private readonly mupdf: MupdfModule,
    private readonly files: ExportResources['fonts'],
  ) {}

  get(key: keyof ExportResources['fonts']): Mupdf.Font {
    const cached = this.fonts.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const bytes = this.files[key];
    if (bytes === undefined) {
      throw new Error(`Font ${key} was not provided`);
    }
    const font = new this.mupdf.Font(key.replace(':', '-'), bytes);
    this.fonts.set(key, font);
    return font;
  }

  destroy(): void {
    for (const font of this.fonts.values()) {
      font.destroy();
    }
    this.fonts.clear();
  }
}

export interface PaintContext {
  readonly mupdf: MupdfModule;
  readonly device: Mupdf.Device;
  readonly fonts: FontCache;
  readonly resources: ExportResources;
}

/**
 * Matrix from an object's local space (origin at its centre, X right, Y down — the same
 * convention as the editing layer) to PDF space.
 */
export function localToPdf(mupdf: MupdfModule, object: EditObject): Mupdf.Matrix {
  const { center, angle } = object.frame;
  const { Matrix } = mupdf;
  return Matrix.concat(
    Matrix.concat(Matrix.scale(1, -1), Matrix.rotate(angle)),
    Matrix.translate(center.x, center.y),
  );
}

function toMupdfPath(mupdf: MupdfModule, commands: readonly PathCommand[]): Mupdf.Path {
  const path = new mupdf.Path();
  for (const c of commands) {
    switch (c.op) {
      case 'M':
        path.moveTo(c.p.x, c.p.y);
        break;
      case 'L':
        path.lineTo(c.p.x, c.p.y);
        break;
      case 'C':
        path.curveTo(c.c1.x, c.c1.y, c.c2.x, c.c2.y, c.p.x, c.p.y);
        break;
      case 'Z':
        path.closePath();
        break;
    }
  }
  return path;
}

/** Dashes as separate segments (the API ignores StrokeState dash patterns). */
function dashedPath(mupdf: MupdfModule, paint: Paint): Mupdf.Path {
  const path = new mupdf.Path();
  for (const dash of applyDashes(flattenPath(paint.path), paint.dash ?? [])) {
    dash.forEach((p, i) => {
      if (i === 0) {
        path.moveTo(p.x, p.y);
      } else {
        path.lineTo(p.x, p.y);
      }
    });
  }
  return path;
}

/** Draws a shared path description (the same one the editing layer shows). */
function paintPath({ mupdf, device }: PaintContext, paint: Paint, ctm: Mupdf.Matrix): void {
  const path = toMupdfPath(mupdf, paint.path);
  const rgb = mupdf.ColorSpace.DeviceRGB;
  const multiply = paint.blend === 'multiply';
  // A highlighter is drawn in a transparency group with the "Multiply" blend mode.
  const alpha = multiply ? 1 : paint.opacity;
  try {
    if (multiply) {
      const thin = new mupdf.StrokeState({
        lineCap: 'Butt',
        lineJoin: 'Miter',
        lineWidth: 0,
        miterLimit: MITER_LIMIT,
      });
      const area = mupdf.Rect.transform(path.getBounds(thin, mupdf.Matrix.identity), ctm);
      thin.destroy();
      device.beginGroup(area, rgb, false, false, 'Multiply', paint.opacity);
    }
    if (paint.fill !== null) {
      device.fillPath(path, false, ctm, rgb, hexToRgb(paint.fill), alpha);
    }
    if (paint.stroke !== null && paint.strokeWidth > 0) {
      const cap = paint.lineCap === 'round' ? 'Round' : 'Butt';
      const stroke = new mupdf.StrokeState({
        lineCap: cap,
        lineJoin: paint.lineCap === 'round' ? 'Round' : 'Miter',
        lineWidth: paint.strokeWidth,
        miterLimit: MITER_LIMIT,
      });
      const outline = paint.dash === null ? path : dashedPath(mupdf, paint);
      device.strokePath(outline, stroke, ctm, rgb, hexToRgb(paint.stroke), alpha);
      if (outline !== path) {
        outline.destroy();
      }
      stroke.destroy();
    }
    if (multiply) {
      device.endGroup();
    }
  } finally {
    path.destroy();
  }
}

/** Width of `text` set in `font` at `size`, without kerning (as MuPDF places the glyphs). */
function measure(font: Mupdf.Font, text: string, size: number): number {
  let width = 0;
  for (const char of text) {
    width += font.advanceGlyph(font.encodeCharacter(char.codePointAt(0) ?? 0)) * size;
  }
  return width;
}

function paintText(
  context: PaintContext,
  text: TextObject,
  ctm: Mupdf.Matrix,
  info: TextExportInfo,
): void {
  const { mupdf, device } = context;
  const { style, frame } = text;
  const font = context.fonts.get(info.font);
  const color = hexToRgb(style.color);
  const rgb = mupdf.ColorSpace.DeviceRGB;
  const left = -frame.width / 2;
  const top = -frame.height / 2;
  const glyphs = new mupdf.Text();
  const underline = new mupdf.Path();
  try {
    info.layout.lines.forEach((line, index) => {
      const baseline = top + baselineOffset(style.fontSize, style.lineHeight, index);
      const content = line.text.replace(/\s+$/u, '');
      const naturalWidth = measure(font, content, style.fontSize);
      const justify = style.align === 'justify' && !line.endsParagraph;
      const startX = left + lineStart(style.align, frame.width, justify ? frame.width : line.width);
      const words = content.split(SPACE);
      const gaps = words.length - 1;
      const extra = justify && gaps > 0 ? (frame.width - naturalWidth) / gaps : 0;
      let x = startX;
      words.forEach((word, i) => {
        // Glyph space has Y up; the local space has Y down, hence −fontSize.
        const advanced = glyphs.showString(
          font,
          [style.fontSize, 0, 0, -style.fontSize, x, baseline],
          word,
        );
        x = advanced[4];
        if (i < gaps) {
          x += measure(font, SPACE, style.fontSize) + extra;
        }
      });
      if (style.underline && content !== '') {
        const y = baseline + UNDERLINE_OFFSET * style.fontSize;
        const thickness = UNDERLINE_THICKNESS * style.fontSize;
        underline.rect(startX, y, x, y + thickness);
      }
    });
    device.fillText(glyphs, ctm, rgb, color, text.opacity);
    if (style.underline) {
      device.fillPath(underline, false, ctm, rgb, color, text.opacity);
    }
  } finally {
    glyphs.destroy();
    underline.destroy();
  }
}

/** Rectangles in the background colour over original text that could not be deleted. */
function paintCovers(
  { mupdf, device }: PaintContext,
  rects: readonly Rect[],
  background: HexColor,
  pdfToDevice: Mupdf.Matrix,
): void {
  const path = new mupdf.Path();
  try {
    for (const rect of rects) {
      const padded = padRect(rect, COVER_PADDING);
      path.rect(padded.x, padded.y, padded.x + padded.width, padded.y + padded.height);
    }
    device.fillPath(path, false, pdfToDevice, mupdf.ColorSpace.DeviceRGB, hexToRgb(background), 1);
  } finally {
    path.destroy();
  }
}

/** Draws one object onto a MuPDF device. `pdfToDevice` maps PDF space to the device space. */
export function paintObject(
  context: PaintContext,
  object: EditObject,
  pdfToDevice: Mupdf.Matrix,
): void {
  const ctm = context.mupdf.Matrix.concat(localToPdf(context.mupdf, object), pdfToDevice);
  switch (object.kind) {
    case 'shape':
    case 'whiteout':
    case 'line':
    case 'polygon':
    case 'ink':
      paintPath(context, objectPaint(object), ctm);
      break;
    case 'text': {
      const info = context.resources.texts[object.id];
      if (info === undefined) {
        throw new Error(`Missing layout for text ${object.id}`);
      }
      if (object.replaces?.removal === 'cover') {
        paintCovers(context, object.replaces.rects, object.replaces.background, pdfToDevice);
      }
      paintText(context, object, ctm, info);
      break;
    }
  }
}
