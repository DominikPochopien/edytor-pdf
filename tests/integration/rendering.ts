import * as mupdf from 'mupdf';

/** Renders scale: 4 px per point, so shifts by whole points are whole pixels. */
export const RENDER_SCALE = 4;
const WHITE = 255;

/** The document with the content stream of the first page replaced (incremental save). */
export function saveWith(original: Uint8Array, stream: Uint8Array): Uint8Array {
  const doc = new mupdf.PDFDocument(original);
  try {
    doc.findPage(0).get('Contents').writeStream(stream);
    return doc.saveToBuffer('incremental').asUint8Array().slice();
  } finally {
    doc.destroy();
  }
}

export interface Raster {
  readonly width: number;
  readonly height: number;
  readonly pageHeight: number;
  /** RGB pixel at device coordinates, as one number. */
  at(x: number, y: number): number;
}

export function render(bytes: Uint8Array, pageIndex = 0): Raster {
  const doc = new mupdf.PDFDocument(bytes);
  const page = doc.loadPage(pageIndex);
  const pageHeight = page.getBounds()[3];
  const pixmap = page.toPixmap(
    mupdf.Matrix.scale(RENDER_SCALE, RENDER_SCALE),
    mupdf.ColorSpace.DeviceRGB,
    false,
  );
  const pixels = pixmap.getPixels().slice();
  const width = pixmap.getWidth();
  const height = pixmap.getHeight();
  const stride = pixmap.getStride();
  const n = pixmap.getNumberOfComponents();
  doc.destroy();
  return {
    width,
    height,
    pageHeight,
    at(x, y) {
      if (x < 0 || y < 0 || x >= width || y >= height) {
        return WHITE * (1 + WHITE + WHITE * WHITE) + 1;
      }
      const i = y * stride + x * n;
      return ((pixels[i] ?? 0) << 16) | ((pixels[i + 1] ?? 0) << 8) | (pixels[i + 2] ?? 0);
    },
  };
}

export const WHITE_PIXEL = (WHITE << 16) | (WHITE << 8) | WHITE;

/** A box in page points (PDF space, y up). */
export interface Box {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/** Device pixel range of a box. */
export function pixelsOf(box: Box, raster: Raster) {
  return {
    left: Math.floor(box.x0 * RENDER_SCALE),
    right: Math.ceil(box.x1 * RENDER_SCALE),
    top: Math.floor((raster.pageHeight - box.y1) * RENDER_SCALE),
    bottom: Math.ceil((raster.pageHeight - box.y0) * RENDER_SCALE),
  };
}

export function inBox(box: Box, raster: Raster, x: number, y: number): boolean {
  const p = pixelsOf(box, raster);
  return x >= p.left && x < p.right && y >= p.top && y < p.bottom;
}

export function pageText(bytes: Uint8Array, pageIndex = 0): string {
  const doc = new mupdf.PDFDocument(bytes);
  const text = doc.loadPage(pageIndex).toStructuredText('preserve-whitespace').asText();
  doc.destroy();
  return text;
}
