import type * as Mupdf from 'mupdf';
import type { Rect } from '../../domain/geometry';
import type { EditableBlock, EditableLine, HexColor } from '../../domain/objects';
import { cleanFontName } from '../../domain/fonts';

const HORIZONTAL_TOLERANCE = 0.01;
const QUAD_CORNERS = 4;
/** Sizes or baselines differing by more than this fraction of the font size count as mixed. */
const MIXED_TOLERANCE = 0.1;
const CHANNEL_MAX = 255;
const HEX_RADIX = 16;
const HEX_DIGITS = 2;
const GRAY = 1;
const RGB = 3;
const SIZE_PRECISION = 10;
const MONOSPACE_NAME = /mono|courier|typewriter|consol|cmtt|lmmono/i;
const SERIF_FALLBACK_NAME = /serif|roman|times|lmr|cmr/i;

function toHex(components: readonly number[]): HexColor {
  const rgb =
    components.length === GRAY
      ? [components[0] ?? 0, components[0] ?? 0, components[0] ?? 0]
      : components;
  if (rgb.length > RGB) {
    // CMYK → RGB (naive conversion, good enough for text colours).
    const [c = 0, m = 0, y = 0, k = 0] = rgb;
    return toHex([(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)]);
  }
  return `#${rgb
    .slice(0, RGB)
    .map((v) =>
      Math.round(Math.min(1, Math.max(0, v)) * CHANNEL_MAX)
        .toString(HEX_RADIX)
        .padStart(HEX_DIGITS, '0'),
    )
    .join('')}`;
}

function mostCommon<T>(values: readonly T[]): T | undefined {
  const counts = new Map<T, number>();
  let best: T | undefined;
  let bestCount = 0;
  for (const value of values) {
    const count = (counts.get(value) ?? 0) + 1;
    counts.set(value, count);
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

function rectOf([x0, y0, x1, y1]: readonly number[], origin: Rect): Rect {
  const left = (x0 ?? 0) - origin.x;
  const top = (y0 ?? 0) - origin.y;
  return { x: left, y: top, width: (x1 ?? 0) - (x0 ?? 0), height: (y1 ?? 0) - (y0 ?? 0) };
}

interface CharSample {
  readonly c: string;
  readonly origin: { x: number; y: number };
  readonly font: Mupdf.Font;
  readonly size: number;
  readonly color: string;
}

function lineFromChars(chars: readonly CharSample[], bbox: Rect): EditableLine | null {
  const text = chars
    .map((c) => c.c)
    .join('')
    .trim();
  const firstInk = chars.find((c) => c.c.trim() !== '');
  if (text === '' || firstInk === undefined) {
    return null;
  }
  const ink = chars.filter((c) => c.c.trim() !== '');
  const fontName = mostCommon(ink.map((c) => c.font.getName())) ?? firstInk.font.getName();
  const font = ink.find((c) => c.font.getName() === fontName)?.font ?? firstInk.font;
  const name = cleanFontName(fontName);
  const sizes = ink.map((c) => Math.round(c.size * SIZE_PRECISION) / SIZE_PRECISION);
  const fontSize = mostCommon(sizes) ?? firstInk.size;
  const mixed =
    new Set(ink.map((c) => c.font.getName())).size > 1 ||
    sizes.some((s) => Math.abs(s - fontSize) > fontSize * MIXED_TOLERANCE) ||
    ink.some((c) => Math.abs(c.origin.y - firstInk.origin.y) > fontSize * MIXED_TOLERANCE);
  return {
    text,
    bbox,
    origin: firstInk.origin,
    fontName: name,
    fontSize,
    color: mostCommon(ink.map((c) => c.color)) ?? '#000000',
    serif: font.isSerif() || SERIF_FALLBACK_NAME.test(name),
    monospace: font.isMono() || MONOSPACE_NAME.test(name),
    bold: font.isBold(),
    italic: font.isItalic(),
    mixed,
  };
}

/** Horizontal lines of text on a page, grouped in paragraphs (display space). */
export function editableBlocks(page: Mupdf.PDFPage): EditableBlock[] {
  const origin = rectOf(page.getBounds(), { x: 0, y: 0, width: 0, height: 0 });
  const stext = page.toStructuredText('preserve-whitespace');
  const blocks: EditableBlock[] = [];
  let lines: EditableLine[] = [];
  let chars: CharSample[] = [];
  let lineBox: Rect | null = null;
  let horizontal = true;
  try {
    stext.walk({
      beginTextBlock: () => {
        lines = [];
      },
      beginLine: (bbox, wmode, direction) => {
        chars = [];
        lineBox = rectOf(bbox, origin);
        horizontal =
          wmode === 0 && Math.abs(direction[1]) <= HORIZONTAL_TOLERANCE && direction[0] > 0;
      },
      onChar: (c, charOrigin, font, size, _quad, color) => {
        chars.push({
          c,
          origin: { x: charOrigin[0] - origin.x, y: charOrigin[1] - origin.y },
          font,
          size,
          color: toHex(color),
        });
      },
      endLine: () => {
        const line = lineBox === null || !horizontal ? null : lineFromChars(chars, lineBox);
        if (line !== null) {
          lines.push(line);
        }
      },
      endTextBlock: () => {
        if (lines.length === 0) {
          return;
        }
        const x0 = Math.min(...lines.map((l) => l.bbox.x));
        const y0 = Math.min(...lines.map((l) => l.bbox.y));
        const x1 = Math.max(...lines.map((l) => l.bbox.x + l.bbox.width));
        const y1 = Math.max(...lines.map((l) => l.bbox.y + l.bbox.height));
        blocks.push({ lines, bbox: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } });
      },
    });
  } finally {
    stext.destroy();
  }
  return blocks;
}

/** Characters (not spaces) whose centre lies inside one of the rectangles (fitz space). */
export function charactersInside(page: Mupdf.PDFPage, rects: readonly Mupdf.Rect[]): string {
  const stext = page.toStructuredText('preserve-whitespace');
  let found = '';
  try {
    stext.walk({
      onChar: (c, _origin, _font, _size, quad) => {
        if (c.trim() === '') {
          return;
        }
        const cx = (quad[0] + quad[2] + quad[4] + quad[6]) / QUAD_CORNERS;
        const cy = (quad[1] + quad[3] + quad[5] + quad[7]) / QUAD_CORNERS;
        if (rects.some(([x0, y0, x1, y1]) => cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1)) {
          found += c;
        }
      },
    });
  } finally {
    stext.destroy();
  }
  return found;
}

/** The font file (TrueType or OpenType) embedded for `fontName` on this page, if there is one. */
export function embeddedFontFile(page: Mupdf.PDFPage, fontName: string): Uint8Array | null {
  const pending: Mupdf.PDFObject[] = [page.getObject().getInheritable('Resources')];
  const seen = new Set<string>();
  for (let resources = pending.pop(); resources !== undefined; resources = pending.pop()) {
    if (resources.isNull()) {
      continue;
    }
    const found: { bytes: Uint8Array | null } = { bytes: null };
    resources.get('Font').forEach((font) => {
      const dict = font.resolve();
      if (found.bytes === null && namesOf(dict).includes(cleanFontName(fontName))) {
        found.bytes = fontFileOf(dict);
      }
    });
    if (found.bytes !== null) {
      return found.bytes;
    }
    resources.get('XObject').forEach((xobject) => {
      const key = xobject.isIndirect() ? String(xobject.asIndirect()) : '';
      if (key !== '' && !seen.has(key)) {
        seen.add(key);
        pending.push(xobject.resolve().get('Resources'));
      }
    });
  }
  return null;
}

/** The font itself (for Type 0 fonts: its descendant, which has the font file). */
function fontProgramOwner(font: Mupdf.PDFObject): Mupdf.PDFObject {
  const descendant = font.get('DescendantFonts');
  return descendant.isArray() && descendant.length > 0 ? descendant.get(0).resolve() : font;
}

/** Names under which a font may be reported: BaseFont of the font and its descendant, FontName. */
function namesOf(font: Mupdf.PDFObject): string[] {
  const owner = fontProgramOwner(font);
  return [
    font.get('BaseFont'),
    owner.get('BaseFont'),
    owner.get('FontDescriptor').resolve().get('FontName'),
  ]
    .filter((name) => name.isName())
    .map((name) => cleanFontName(name.asName()));
}

function fontFileOf(font: Mupdf.PDFObject): Uint8Array | null {
  const target = fontProgramOwner(font);
  const descriptor = target.get('FontDescriptor').resolve();
  const trueType = descriptor.get('FontFile2');
  if (trueType.isStream()) {
    return trueType.readStream().asUint8Array().slice();
  }
  const other = descriptor.get('FontFile3');
  if (other.isStream() && other.get('Subtype').asName() === 'OpenType') {
    return other.readStream().asUint8Array().slice();
  }
  return null;
}
