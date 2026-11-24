import type * as Mupdf from 'mupdf';
import type { Matrix } from '../../domain/geometry';
import type { BaseEncodingName, PdfFontData, PdfFontKind } from '../../domain/pdf-text';
import {
  baseEncoding,
  DEFAULT_FONT_MATRIX,
  glyphNameToUnicode,
  parseToUnicode,
  parseType1,
} from '../../domain/pdf-text';
import type { MupdfModule } from './MupdfEngine';

const FLAG_SERIF = 2;
const FLAG_SYMBOLIC = 4;
const FLAG_ITALIC = 64;
const FLAG_FORCE_BOLD = 262144;
const BOLD_WEIGHT = 600;
const DEFAULT_CID_WIDTH = 1000;
const DEFAULT_VERTICAL_ORIGIN = 880;
const DEFAULT_VERTICAL_ADVANCE = -1000;
const TWO_BYTES = 2;
/** Entries of /W and /W2: "first last w" and "first last w1y vx vy". */
const RANGE_ENTRY = 3;
const VERTICAL_RANGE_ENTRY = 5;
const METRICS_TRIPLE = 3;
const MAX_TWO_BYTE_CODE = 0xffff;
const SIMPLE_CODES = 256;
const THOUSAND = 1000;
const MATRIX_SIZE = 6;
const BBOX_SIZE = 4;
const STANDARD_FONTS =
  /^(Times|Helvetica|Courier|Symbol|ZapfDingbats|Arial|TimesNewRoman|CourierNew)/i;
const BASE_ENCODINGS: readonly BaseEncodingName[] = [
  'StandardEncoding',
  'WinAnsiEncoding',
  'MacRomanEncoding',
  'MacExpertEncoding',
];

function numberArray(object: Mupdf.PDFObject | null): number[] {
  if (!object?.isArray()) {
    return [];
  }
  return Array.from({ length: object.length }, (_, i) => {
    const item = object.get(i);
    return item.isNumber() ? item.asNumber() : 0;
  });
}

function numberOr(object: Mupdf.PDFObject | null, fallback: number): number {
  return object?.isNumber() === true ? object.asNumber() : fallback;
}

function kindOf(subtype: string): PdfFontKind | null {
  switch (subtype) {
    case 'Type1':
    case 'MMType1':
      return 'Type1';
    case 'TrueType':
      return 'TrueType';
    case 'Type3':
      return 'Type3';
    case 'Type0':
      return 'Type0';
    default:
      return null;
  }
}

/** Resolves indirect objects; MuPDF.js cannot resolve a missing (null) entry. */
function resolved(object: Mupdf.PDFObject): Mupdf.PDFObject {
  return object.isIndirect() ? object.resolve() : object;
}

function readStream(object: Mupdf.PDFObject | null): Uint8Array | null {
  // isStream/readStream follow indirect references themselves (resolve() loses the stream).
  return object?.isStream() === true ? object.readStream().asUint8Array().slice() : null;
}

/** /W of a CID font: "c [w1 w2 …]" and "cFirst cLast w" entries. */
function cidWidths(w: Mupdf.PDFObject): Map<number, number> {
  const widths = new Map<number, number>();
  if (!w.isArray()) {
    return widths;
  }
  for (let i = 0; i < w.length;) {
    const first = w.get(i).asNumber();
    const next = w.get(i + 1);
    if (next.isArray()) {
      numberArray(next).forEach((width, k) => widths.set(first + k, width));
      i += 2;
    } else {
      const last = next.asNumber();
      const width = w.get(i + 2).asNumber();
      for (let cid = first; cid <= last; cid++) {
        widths.set(cid, width);
      }
      i += RANGE_ENTRY;
    }
  }
  return widths;
}

/** /W2 of a vertical CID font: "c [w1y vx vy …]" and "cFirst cLast w1y vx vy". */
function cidVerticalMetrics(w2: Mupdf.PDFObject): Map<number, readonly [number, number, number]> {
  const metrics = new Map<number, readonly [number, number, number]>();
  if (!w2.isArray()) {
    return metrics;
  }
  for (let i = 0; i < w2.length;) {
    const first = w2.get(i).asNumber();
    const next = w2.get(i + 1);
    if (next.isArray()) {
      const values = numberArray(next);
      for (let k = 0; k + 2 < values.length; k += METRICS_TRIPLE) {
        metrics.set(first + k / METRICS_TRIPLE, [
          values[k] ?? 0,
          values[k + 1] ?? 0,
          values[k + 2] ?? 0,
        ]);
      }
      i += 2;
    } else {
      const last = next.asNumber();
      const triple = [0, 1, 2].map((k) => numberOr(w2.get(i + 2 + k), 0));
      for (let cid = first; cid <= last; cid++) {
        metrics.set(cid, [triple[0] ?? 0, triple[1] ?? 0, triple[2] ?? 0]);
      }
      i += VERTICAL_RANGE_ENTRY;
    }
  }
  return metrics;
}

/** The effective encoding of a simple font (base encoding + Differences). */
function simpleEncoding(
  font: Mupdf.PDFObject,
  builtin: ReadonlyMap<number, string> | null | undefined,
  symbolic: boolean,
  kind: PdfFontKind,
): Map<number, string> {
  const encoding = resolved(font.get('Encoding'));
  let baseName: BaseEncodingName | null = null;
  if (encoding.isName()) {
    const name = encoding.asName();
    baseName = BASE_ENCODINGS.find((e) => e === name) ?? null;
  } else if (encoding.isDictionary()) {
    const base = encoding.get('BaseEncoding');
    if (base.isName()) {
      baseName = BASE_ENCODINGS.find((e) => e === base.asName()) ?? null;
    }
  }
  const map = new Map<number, string>();
  if (baseName !== null) {
    baseEncoding(baseName).forEach((name, code) => {
      if (name !== null) {
        map.set(code, name);
      }
    });
  } else if (builtin !== undefined && builtin !== null) {
    // An embedded Type 1 program without /Encoding uses its own built-in encoding.
    for (const [code, name] of builtin) {
      map.set(code, name);
    }
  } else if (!symbolic || kind === 'TrueType') {
    baseEncoding(kind === 'TrueType' ? 'WinAnsiEncoding' : 'StandardEncoding').forEach(
      (name, code) => {
        if (name !== null) {
          map.set(code, name);
        }
      },
    );
  }
  const differences = encoding.isDictionary() ? encoding.get('Differences') : null;
  if (differences?.isArray() === true) {
    let code = 0;
    for (let i = 0; i < differences.length; i++) {
      const item = differences.get(i);
      if (item.isNumber()) {
        code = item.asNumber();
      } else if (item.isName()) {
        map.set(code, item.asName());
        code++;
      }
    }
  }
  return map;
}

/**
 * Glyphs of a TrueType or CFF program, checked with MuPDF through the Unicode value of each
 * code's glyph name (FreeType builds a Unicode map from the font's own tables).
 */
function availableByEngine(
  mupdf: MupdfModule,
  program: Uint8Array,
  encoding: ReadonlyMap<number, string>,
): Set<number> | null {
  let font: Mupdf.Font;
  try {
    font = new mupdf.Font('inspected', program);
  } catch {
    return null;
  }
  const available = new Set<number>();
  try {
    for (const [code, name] of encoding) {
      const text = glyphNameToUnicode(name);
      const codePoint = text?.codePointAt(0);
      if (text !== null && codePoint !== undefined && font.encodeCharacter(codePoint) > 0) {
        available.add(code);
      }
    }
  } finally {
    font.destroy();
  }
  return available;
}

/** Widths of a standard (not embedded) font from MuPDF's built-in metrics. */
function standardWidths(
  mupdf: MupdfModule,
  baseFont: string,
  encoding: ReadonlyMap<number, string>,
): Map<number, number> {
  const widths = new Map<number, number>();
  let font: Mupdf.Font;
  try {
    font = new mupdf.Font(baseFont);
  } catch {
    return widths;
  }
  try {
    for (const [code, name] of encoding) {
      const codePoint = glyphNameToUnicode(name)?.codePointAt(0);
      if (codePoint !== undefined) {
        widths.set(code, font.advanceGlyph(font.encodeCharacter(codePoint)) * THOUSAND);
      }
    }
  } finally {
    font.destroy();
  }
  return widths;
}

/** Reads one font dictionary of the page resources into plain data for the text model. */
export function readFontData(mupdf: MupdfModule, reference: Mupdf.PDFObject): PdfFontData | null {
  const font = resolved(reference);
  const kind = kindOf(font.get('Subtype').asName());
  if (kind === null) {
    return null;
  }
  const baseFont = font.get('BaseFont').isName() ? font.get('BaseFont').asName() : '';
  const toUnicodeBytes = readStream(font.get('ToUnicode'));
  const toUnicode = toUnicodeBytes === null ? null : parseToUnicode(toUnicodeBytes).map;
  const descendant =
    kind === 'Type0' ? resolved(resolved(font.get('DescendantFonts')).get(0)) : font;
  const descriptorObject = resolved(descendant.get('FontDescriptor'));
  // Type 3 and standard fonts may have no descriptor: missing entries read as null.
  const descriptor = {
    get: (key: string): Mupdf.PDFObject | null =>
      descriptorObject.isDictionary() ? descriptorObject.get(key) : null,
  };
  const flags = numberOr(descriptor.get('Flags'), 0);
  const symbolic = (flags & FLAG_SYMBOLIC) !== 0;
  const fontFile = readStream(descriptor.get('FontFile'));
  const fontFile2 = readStream(descriptor.get('FontFile2'));
  const fontFile3 = readStream(descriptor.get('FontFile3'));
  const program = fontFile ?? fontFile2 ?? fontFile3;
  const type1 = fontFile === null ? null : parseType1(fontFile);
  const bbox = numberArray(descriptor.get('FontBBox'));
  const bboxTop = bbox.length === BBOX_SIZE ? (bbox[3] ?? 0) : 0;
  const bboxBottom = bbox.length === BBOX_SIZE ? (bbox[1] ?? 0) : 0;
  const common = {
    kind,
    baseFont,
    toUnicode,
    embedded: program !== null,
    serif: (flags & FLAG_SERIF) !== 0,
    bold:
      (flags & FLAG_FORCE_BOLD) !== 0 ||
      numberOr(descriptor.get('FontWeight'), 0) >= BOLD_WEIGHT ||
      /bold|black|heavy/i.test(baseFont),
    italic: (flags & FLAG_ITALIC) !== 0 || /italic|oblique/i.test(baseFont),
    ascent: numberOr(descriptor.get('Ascent'), 0) || bboxTop,
    descent: numberOr(descriptor.get('Descent'), 0) || bboxBottom,
    verticalMetrics: { defaultVy: 0, defaultW1: 0, byCid: new Map() },
  };

  if (kind === 'Type0') {
    const encoding = font.get('Encoding');
    const encodingName = encoding.isName() ? encoding.asName() : '';
    const vertical = encodingName.endsWith('-V');
    const dw2 = numberArray(descendant.get('DW2'));
    return {
      ...common,
      codespace: [{ length: TWO_BYTES, low: 0, high: MAX_TWO_BYTE_CODE }],
      widths: cidWidths(descendant.get('W')),
      defaultWidth: numberOr(descendant.get('DW'), DEFAULT_CID_WIDTH),
      cids: 'identity',
      vertical,
      verticalMetrics: {
        defaultVy: dw2[0] ?? DEFAULT_VERTICAL_ORIGIN,
        defaultW1: dw2[1] ?? DEFAULT_VERTICAL_ADVANCE,
        byCid: cidVerticalMetrics(descendant.get('W2')),
      },
      encoding: null,
      programGlyphs: null,
      availableCodes: null,
      fontMatrix: DEFAULT_FONT_MATRIX,
    };
  }

  const encoding = simpleEncoding(font, type1?.builtinEncoding, symbolic, kind);
  const firstChar = numberOr(font.get('FirstChar'), 0);
  const widths = new Map<number, number>();
  numberArray(font.get('Widths')).forEach((width, i) => widths.set(firstChar + i, width));
  if (widths.size === 0 && program === null && STANDARD_FONTS.test(baseFont)) {
    for (const [code, width] of standardWidths(mupdf, baseFont, encoding)) {
      widths.set(code, width);
    }
  }
  let fontMatrix: Matrix = DEFAULT_FONT_MATRIX;
  let programGlyphs: ReadonlySet<string> | null = type1?.glyphNames ?? null;
  let ascent = common.ascent;
  let descent = common.descent;
  if (kind === 'Type3') {
    const matrix = numberArray(font.get('FontMatrix'));
    if (matrix.length === MATRIX_SIZE) {
      fontMatrix = matrix as unknown as Matrix;
    }
    const names = new Set<string>();
    font.get('CharProcs').forEach((_value, key) => names.add(String(key)));
    programGlyphs = names;
    const type3Box = numberArray(font.get('FontBBox'));
    // Glyph boxes are given in glyph space; the model uses thousandths of an em for them.
    const scaleY = Math.abs(fontMatrix[3]) * THOUSAND;
    ascent = (type3Box[3] ?? 0) * scaleY || ascent;
    descent = (type3Box[1] ?? 0) * scaleY || descent;
  }
  const availableCodes =
    fontFile === null && program !== null && kind !== 'Type3'
      ? availableByEngine(mupdf, program, encoding)
      : null;
  return {
    ...common,
    ascent,
    descent,
    codespace: [{ length: 1, low: 0, high: SIMPLE_CODES - 1 }],
    widths,
    defaultWidth: numberOr(descriptor.get('MissingWidth'), 0),
    cids: 'identity',
    vertical: false,
    encoding,
    programGlyphs,
    availableCodes,
    fontMatrix,
  };
}

/** Fonts of a resource dictionary, read on first use. */
export function fontLookup(
  mupdf: MupdfModule,
  resources: Mupdf.PDFObject,
): (name: string) => PdfFontData | null {
  const cache = new Map<string, PdfFontData | null>();
  const fonts = resources.get('Font');
  return (name) => {
    if (!cache.has(name)) {
      const reference = fonts.isDictionary() ? fonts.get(name) : null;
      let data: PdfFontData | null;
      try {
        data = reference === null || reference.isNull() ? null : readFontData(mupdf, reference);
      } catch {
        // A damaged font dictionary: its text stays out of the editable model.
        data = null;
      }
      cache.set(name, data);
    }
    return cache.get(name) ?? null;
  };
}
