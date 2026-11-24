import type * as Mupdf from 'mupdf';
import type { FallbackFont, FallbackProvider, PdfFontData } from '../../domain/pdf-text';
import { DEFAULT_FONT_MATRIX, texFamily } from '../../domain/pdf-text';
import type { MupdfModule } from './MupdfEngine';

/** Bytes of a bundled font file by key ("latin-modern:italic"), or null when not loaded yet. */
export type FontFileSource = (key: string) => Uint8Array | null;

const THOUSAND = 1000;
const TWO_BYTES = 2;
/** sfnt table tags are 4 ASCII bytes. */
const TAG_LENGTH = 4;
const MAX_GLYPH_ID = 0xffff;
const RESOURCE_PREFIX = 'EdF';
const VERTICAL = '|vertical';
const VERTICAL_ORIGIN = 880;
const VERTICAL_ADVANCE = -1000;
/** Selection box of fallback glyphs (glyph space): typical Latin ascent and descent. */
const FALLBACK_ASCENT = 800;
const FALLBACK_DESCENT = -200;
const TEX_NAME = /^(lm|cm|sf[a-z]{2}\d|latinmodern)/i;

function style(font: PdfFontData): string {
  if (font.bold && font.italic) {
    return 'bold-italic';
  }
  if (font.bold) {
    return 'bold';
  }
  return font.italic ? 'italic' : 'regular';
}

/** Bundled families to try for a font, most similar first (Latin Modern for TeX, Noto otherwise). */
export function fallbackFamilies(font: PdfFontData): string[] {
  const name = font.baseFont.replace(/^[A-Z]{6}\+/, '');
  const tex = texFamily(name) !== null || TEX_NAME.test(name);
  const first = tex ? 'latin-modern' : font.serif ? 'noto-serif' : 'noto-sans';
  return [...new Set([first, font.serif || tex ? 'noto-serif' : 'noto-sans', 'noto-sans'])];
}

/**
 * CFF table of an OpenType font: MuPDF embeds bare CFF more compactly than the whole .otf.
 * Returns the input for TrueType files.
 */
export function compactFontProgram(bytes: Uint8Array): Uint8Array {
  const tag = String.fromCharCode(...bytes.subarray(0, TAG_LENGTH));
  if (tag !== 'OTTO') {
    return bytes;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const TABLE_COUNT_OFFSET = 4;
  const TABLE_DIRECTORY = 12;
  const TABLE_RECORD = 16;
  const OFFSET_FIELD = 8;
  const LENGTH_FIELD = 12;
  const tables = view.getUint16(TABLE_COUNT_OFFSET);
  for (let i = 0; i < tables; i++) {
    const record = TABLE_DIRECTORY + i * TABLE_RECORD;
    if (String.fromCharCode(...bytes.subarray(record, record + TAG_LENGTH)) === 'CFF ') {
      const offset = view.getUint32(record + OFFSET_FIELD);
      return bytes.slice(offset, offset + view.getUint32(record + LENGTH_FIELD));
    }
  }
  return bytes;
}

interface Loaded {
  readonly fallback: FallbackFont;
  readonly font: Mupdf.Font;
  readonly codes: Set<number>;
}

/**
 * Fallback fonts of one page. Resource names are given in the order fonts are first needed, so
 * replaying the same edits gives the same names. Keys whose files are not loaded yet are listed
 * in `requested`: the caller loads them and plans again.
 */
export class BundledFallbacks implements FallbackProvider {
  readonly requested = new Set<string>();
  private readonly loaded = new Map<string, Loaded>();
  private readonly byName = new Map<string, Loaded>();

  constructor(
    private readonly mupdf: MupdfModule,
    private readonly existingNames: ReadonlySet<string>,
    private readonly files: FontFileSource,
  ) {}

  fontFor(original: PdfFontData, char: string): FallbackFont | null {
    const codePoint = char.codePointAt(0) ?? 0;
    for (const family of fallbackFamilies(original)) {
      const key = `${family}:${style(original)}`;
      const entry = this.load(key, original.vertical);
      if (entry === null) {
        continue;
      }
      const gid = entry.font.encodeCharacter(codePoint);
      if (gid > 0) {
        return entry.fallback;
      }
    }
    return null;
  }

  byResource(name: string): FallbackFont | null {
    return this.byName.get(name)?.fallback ?? null;
  }

  /** Fonts that were used, with the glyph IDs written. */
  used(): { resource: string; key: string; program: Uint8Array; codes: number[] }[] {
    // (kept for diagnostics; pageText embeds what the content really uses)
    return [...this.loaded.values()]
      .filter((entry) => entry.codes.size > 0)
      .map((entry) => ({
        resource: entry.fallback.resource,
        key: entry.fallback.key,
        program: compactFontProgram(this.files(entry.fallback.key) ?? new Uint8Array()),
        codes: [...entry.codes],
      }));
  }

  destroy(): void {
    for (const entry of this.loaded.values()) {
      entry.font.destroy();
    }
    this.loaded.clear();
    this.byName.clear();
  }

  private load(key: string, vertical: boolean): Loaded | null {
    const cached = this.loaded.get(vertical ? `${key}${VERTICAL}` : key);
    if (cached !== undefined) {
      return cached;
    }
    const bytes = this.files(key);
    if (bytes === null) {
      this.requested.add(key);
      return null;
    }
    const font = new this.mupdf.Font(key.replace(':', '-'), compactFontProgram(bytes));
    let n = this.loaded.size + 1;
    while (this.existingNames.has(`${RESOURCE_PREFIX}${n}`)) {
      n++;
    }
    const resource = `${RESOURCE_PREFIX}${n}`;
    const codes = new Set<number>();
    const widths = new Map<number, number>();
    const toUnicode = new Map<number, string>();
    const data: PdfFontData = {
      kind: 'Type0',
      baseFont: font.getName(),
      codespace: [{ length: TWO_BYTES, low: 0, high: MAX_GLYPH_ID }],
      widths,
      defaultWidth: 0,
      cids: 'identity',
      // Vertical text gets a vertical (Identity-V) copy of the font, with the default metrics.
      vertical,
      verticalMetrics: {
        defaultVy: VERTICAL_ORIGIN,
        defaultW1: VERTICAL_ADVANCE,
        byCid: new Map(),
      },
      toUnicode,
      encoding: null,
      programGlyphs: null,
      availableCodes: codes,
      fontMatrix: DEFAULT_FONT_MATRIX,
      ascent: FALLBACK_ASCENT,
      descent: FALLBACK_DESCENT,
      embedded: true,
      serif: !key.startsWith('noto-sans'),
      bold: key.includes('bold'),
      italic: key.includes('italic'),
    };
    const fallback: FallbackFont = {
      resource,
      key,
      vertical,
      data,
      encode: (char) => {
        const gid = font.encodeCharacter(char.codePointAt(0) ?? 0);
        if (gid <= 0) {
          return null;
        }
        codes.add(gid);
        widths.set(gid, font.advanceGlyph(gid) * THOUSAND);
        toUnicode.set(gid, char);
        return gid;
      },
    };
    const entry = { fallback, font, codes };
    this.loaded.set(vertical ? `${key}${VERTICAL}` : key, entry);
    this.byName.set(resource, entry);
    return entry;
  }
}
