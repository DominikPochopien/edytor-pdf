import type { Matrix } from '../geometry';
import type { CodespaceRange } from './cmap';
import {
  glyphNameToUnicode,
  glyphNamesFor,
  texCodeToUnicode,
  texFamily,
  texLetterOverride,
} from './glyphNames';

export type PdfFontKind = 'Type1' | 'TrueType' | 'Type3' | 'Type0';

/**
 * What the text model needs to know about a font of the page, read from the PDF by the
 * infrastructure layer (plain data: the domain does not touch PDF objects).
 */
export interface PdfFontData {
  readonly kind: PdfFontKind;
  /** BaseFont without the subset prefix is in `name`; this is the raw value. */
  readonly baseFont: string;
  /** How codes are read from strings: simple fonts 1 byte; Type 0 per codespace (Identity: 2). */
  readonly codespace: readonly CodespaceRange[];
  /** Advance widths in glyph space (1000 = 1 em, Type 3: font matrix units) by code or CID. */
  readonly widths: ReadonlyMap<number, number>;
  readonly defaultWidth: number;
  /** Type 0: CID of a code ('identity' for Identity-H/V). Simple fonts: unused. */
  readonly cids: 'identity' | ReadonlyMap<number, number>;
  /** Writing mode 1 (vertical) of Type 0 fonts. */
  readonly vertical: boolean;
  /** Vertical metrics of CID fonts: default [vy, w1y] and per CID [w1y, vx, vy] (glyph space). */
  readonly verticalMetrics: {
    readonly defaultVy: number;
    readonly defaultW1: number;
    readonly byCid: ReadonlyMap<number, readonly [number, number, number]>;
  };
  readonly toUnicode: ReadonlyMap<number, string> | null;
  /** Effective encoding of a simple font: code → glyph name. */
  readonly encoding: ReadonlyMap<number, string> | null;
  /** Glyph names in the embedded program (Type 1), or null when unknown. */
  readonly programGlyphs: ReadonlySet<string> | null;
  /** Codes whose glyph exists in the embedded program (TrueType/CFF via the engine), or null. */
  readonly availableCodes: ReadonlySet<number> | null;
  /** Glyph space → text space ([0.001 0 0 0.001 0 0] except for Type 3). */
  readonly fontMatrix: Matrix;
  /** Glyph box used for selection and hit testing (glyph space). */
  readonly ascent: number;
  readonly descent: number;
  readonly embedded: boolean;
  readonly serif: boolean;
  readonly bold: boolean;
  readonly italic: boolean;
}

/** Glyph space units per text space unit for all fonts except Type 3. */
const GLYPH_UNIT = 0.001;
export const DEFAULT_FONT_MATRIX: Matrix = [GLYPH_UNIT, 0, 0, GLYPH_UNIT, 0, 0];
/** Single-byte code of the space character (word spacing applies only to it). */
export const SPACE_CODE = 0x20;
const BYTE_RADIX = 256;
const NUL = String.fromCharCode(0);
const REPLACEMENT = '\ufffd';

/** Reads the next code from string bytes at `offset`: [code, length in bytes]. */
export function readCode(
  font: PdfFontData,
  bytes: Uint8Array,
  offset: number,
): readonly [number, number] {
  if (font.codespace.length === 0) {
    return [bytes[offset] ?? 0, 1];
  }
  const maxLength = Math.max(...font.codespace.map((r) => r.length));
  let code = 0;
  for (let length = 1; length <= maxLength && offset + length <= bytes.length; length++) {
    code = code * BYTE_RADIX + (bytes[offset + length - 1] ?? 0);
    if (font.codespace.some((r) => r.length === length && code >= r.low && code <= r.high)) {
      return [code, length];
    }
  }
  // Not in any range: readers take one byte (or the shortest length) and continue.
  const shortest = Math.min(...font.codespace.map((r) => r.length));
  let fallback = 0;
  for (let i = 0; i < shortest && offset + i < bytes.length; i++) {
    fallback = fallback * BYTE_RADIX + (bytes[offset + i] ?? 0);
  }
  return [fallback, Math.max(1, Math.min(shortest, bytes.length - offset))];
}

/** Bytes of a code for this font (big-endian, length taken from the codespace). */
export function codeBytes(font: PdfFontData, code: number): Uint8Array {
  const range = font.codespace.find((r) => code >= r.low && code <= r.high);
  const length = range?.length ?? 1;
  const bytes = new Uint8Array(length);
  let value = code;
  for (let i = length - 1; i >= 0; i--) {
    bytes[i] = value % BYTE_RADIX;
    value = Math.floor(value / BYTE_RADIX);
  }
  return bytes;
}

function cidOf(font: PdfFontData, code: number): number {
  if (font.kind !== 'Type0') {
    return code;
  }
  return font.cids === 'identity' ? code : (font.cids.get(code) ?? 0);
}

/** Advance width of a code in glyph space. */
export function glyphWidth(font: PdfFontData, code: number): number {
  return font.widths.get(cidOf(font, code)) ?? font.defaultWidth;
}

/** Whether the code has an explicit width (codes outside /Widths are not usable for new text). */
export function hasWidth(font: PdfFontData, code: number): boolean {
  return font.widths.has(cidOf(font, code)) || font.kind === 'Type0';
}

/** Vertical advance (w1y) and position vector (vx, vy) of a code in WMode 1. */
export function verticalMetrics(
  font: PdfFontData,
  code: number,
): readonly [number, number, number] {
  const cid = cidOf(font, code);
  const explicit = font.verticalMetrics.byCid.get(cid);
  if (explicit !== undefined) {
    return explicit;
  }
  return [
    font.verticalMetrics.defaultW1,
    glyphWidth(font, code) / 2,
    font.verticalMetrics.defaultVy,
  ];
}

/**
 * Unicode text of a code, in this order: ToUnicode; glyph name of the encoding (Adobe Glyph List
 * and TeX names); the standard encoding of a TeX font. Null means "no known meaning": the glyph
 * is an atomic token (kept as it is, never guessed).
 */
export function unicodeOf(font: PdfFontData, code: number): string | null {
  const family = texFamily(font.baseFont);
  const mapped = font.toUnicode?.get(code);
  if (mapped !== undefined && mapped.replaceAll(NUL, '').replaceAll(REPLACEMENT, '') !== '') {
    return texLetterOverride(family, mapped) ?? mapped;
  }
  const name = font.encoding?.get(code);
  const named = name === undefined ? null : glyphNameToUnicode(name);
  if (named !== null) {
    return texLetterOverride(family, named) ?? named;
  }
  return family === null ? null : texCodeToUnicode(family, code);
}

/** Whether the embedded program has a glyph for this code (true when it cannot be checked). */
export function hasGlyph(font: PdfFontData, code: number): boolean {
  if (font.availableCodes !== null) {
    return font.availableCodes.has(code);
  }
  if (font.programGlyphs !== null) {
    const name = font.encoding?.get(code);
    return name !== undefined && font.programGlyphs.has(name);
  }
  // Not embedded (standard fonts): the viewer supplies every glyph of the encoding.
  return !font.embedded;
}

/**
 * A code of this font that shows `char` with a real glyph, or null. Codes already used in the
 * document are preferred (they are certainly mapped the same way by every reader).
 */
export function codeFor(
  font: PdfFontData,
  char: string,
  usedCodes: ReadonlySet<number> = new Set(),
): number | null {
  const candidates: number[] = [];
  for (const [code, text] of font.toUnicode ?? []) {
    if (text === char) {
      candidates.push(code);
    }
  }
  if (font.encoding !== null) {
    const names = new Set(glyphNamesFor(char));
    for (const [code, name] of font.encoding) {
      if (names.has(name) && !candidates.includes(code)) {
        candidates.push(code);
      }
    }
  }
  // A code already drawn in the document certainly has its glyph.
  const usable = candidates.filter(
    (code) =>
      unicodeOf(font, code) === char &&
      (usedCodes.has(code) || hasGlyph(font, code)) &&
      hasWidth(font, code),
  );
  return usable.find((code) => usedCodes.has(code)) ?? usable[0] ?? null;
}
