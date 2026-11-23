import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as mupdf from 'mupdf';
import type { FontLookup, LineEdit, PageState, ScriptChoice } from '../../src/domain/pdf-text';
import { analysePage, applyLineEdits } from '../../src/domain/pdf-text';
import { BundledFallbacks } from '../../src/infrastructure/mupdf/fallbackFonts';
import { fontLookup } from '../../src/infrastructure/mupdf/fontData';

const FONT_FILES: Record<string, string> = {
  'latin-modern': 'latin-modern/LatinModernRoman',
  'noto-sans': 'noto-sans/NotoSans',
  'noto-serif': 'noto-serif/NotoSerif',
};

/** Bundled font files read from public/fonts (the worker fetches the same files). */
export function bundledFont(key: string): Uint8Array | null {
  const [family = '', style = 'regular'] = key.split(':');
  const file = FONT_FILES[family];
  if (file === undefined) {
    return null;
  }
  const extension = family === 'latin-modern' ? 'otf' : 'ttf';
  return new Uint8Array(
    readFileSync(
      fileURLToPath(new URL(`../../public/fonts/${file}-${style}.${extension}`, import.meta.url)),
    ),
  );
}

export interface TestPage {
  readonly doc: mupdf.PDFDocument;
  readonly original: Uint8Array;
  readonly fonts: FontLookup;
  readonly fallbacks: BundledFallbacks;
  readonly state: PageState;
}

export function openPage(bytes: Uint8Array, pageIndex = 0): TestPage {
  const doc = new mupdf.PDFDocument(bytes);
  const page = doc.findPage(pageIndex);
  const resources = page.getInheritable('Resources');
  const names = new Set<string>();
  resources.get('Font').forEach((_v, key) => names.add(String(key)));
  const fonts = fontLookup(mupdf, resources);
  const fallbacks = new BundledFallbacks(mupdf, names, bundledFont);
  const original = page.get('Contents').readStream().asUint8Array().slice();
  return { doc, original, fonts, fallbacks, state: analysePage(original, fonts) };
}

/** A line edit replacing the units of glyphs [start, end) (glyph indices) with text. */
export function glyphEdit(
  state: PageState,
  start: number,
  end: number,
  text: string,
  script: ScriptChoice = 'auto',
): LineEdit {
  const line = state.layout.lines.find((l) => l.units.some((u) => u.glyph === start));
  if (line === undefined) {
    throw new Error(`glyph ${start} is in no line`);
  }
  const from = line.units.findIndex((u) => u.glyph === start);
  const last = end > start ? line.units.findIndex((u) => u.glyph === end - 1) : from - 1;
  return { line: line.index, from, to: last + 1, text, script };
}

export function apply(page: TestPage, edits: readonly LineEdit[]) {
  return applyLineEdits(page.original, edits, page.fonts, page.fallbacks);
}

/** Page fonts plus the fallback fonts chosen so far. */
export function allFonts(page: TestPage): FontLookup {
  return (name) => page.fonts(name) ?? page.fallbacks.byResource(name)?.data ?? null;
}

/** Index of the first glyph of `sequence` (stream order) accepted by `accept`. */
export function findGlyphs(
  state: PageState,
  sequence: string,
  accept: (index: number) => boolean = () => true,
): number {
  const chars = Array.from(sequence);
  const glyphs = state.text.glyphs;
  for (let i = 0; i + chars.length <= glyphs.length; i++) {
    if (chars.every((c, k) => glyphs[i + k]?.unicode === c) && accept(i)) {
      return i;
    }
  }
  throw new Error(`"${sequence}" not found`);
}
