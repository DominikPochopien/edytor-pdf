import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as mupdf from 'mupdf';
import { beforeAll, describe, expect, it } from 'vitest';
import type {
  ExportResources,
  FontCheck,
  PdfTextEditing,
  TextLayoutEngine,
  TextLayoutResult,
} from '../../src/application/ports';
import type { ReplacementFont } from '../../src/application/use-cases';
import {
  buildReplacement,
  chooseReplacementFont,
  displayRectToPdf,
} from '../../src/application/use-cases';
import type { DocumentInfo, PageInfo } from '../../src/domain/document';
import type { FontFamilyInfo, FontKey } from '../../src/domain/fonts';
import { matchFont } from '../../src/domain/fonts';
import type { EditableBlock, EditableLine, TextObject, TextStyle } from '../../src/domain/objects';
import { REQUIRED_CHARACTERS, textBlockHeight } from '../../src/domain/objects';
import { MupdfEngine } from '../../src/infrastructure/mupdf/MupdfEngine';
import {
  annotatedPdf,
  fullFontPdf,
  OCR_TEXT,
  ocrPdf,
  PARAGRAPH_LINES,
  paragraphPdf,
  polishPdf,
  POLISH_SENTENCE,
  samplePdf,
} from '../fixtures/pdfFactory';
import { QPDF_AVAILABLE, qpdfCheck } from './qpdf';

const FONT_FILES: Partial<Record<FontKey, string>> = {
  'noto-sans:regular': 'noto-sans/NotoSans-regular.ttf',
  'latin-modern:regular': 'latin-modern/LatinModernRoman-regular.otf',
  'latin-modern:bold': 'latin-modern/LatinModernRoman-bold.otf',
};

function fontBytes(key: FontKey): Uint8Array {
  const file = FONT_FILES[key];
  if (file === undefined) {
    throw new Error(`No test font for ${key}`);
  }
  return new Uint8Array(
    readFileSync(fileURLToPath(new URL(`../../public/fonts/${file}`, import.meta.url))),
  );
}

function keyOf(style: TextStyle): FontKey {
  return `${style.fontFamily}:${style.bold ? 'bold' : 'regular'}`;
}

/** Greedy line breaking with MuPDF's glyph widths (the app uses Fabric for the same job). */
const testLayout: TextLayoutEngine = {
  layout(text: string, style: TextStyle, width: number): TextLayoutResult {
    const font = new mupdf.Font('layout', fontBytes(keyOf(style)));
    const measure = (s: string): number =>
      Array.from(s).reduce(
        (sum, c) => sum + font.advanceGlyph(font.encodeCharacter(c.codePointAt(0) ?? 0)),
        0,
      ) * style.fontSize;
    const lines: string[] = [];
    let current = '';
    for (const word of text.split(' ')) {
      const candidate = current === '' ? word : `${current} ${word}`;
      if (current !== '' && measure(candidate) > width) {
        lines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    lines.push(current);
    font.destroy();
    return {
      lines: lines.map((line, i) => ({
        text: line,
        width: measure(line),
        endsParagraph: i === lines.length - 1,
      })),
      height: textBlockHeight(style.fontSize, style.lineHeight, lines.length),
    };
  },
};

let engine: MupdfEngine;
let counter = 0;
const newId = (): string => `replacement-${++counter}`;

beforeAll(() => {
  engine = new MupdfEngine(mupdf);
});

function unwrap<T>(result: { ok: true; value: T } | { ok: false; detail?: string }): T {
  if (!result.ok) {
    throw new Error(result.detail ?? 'engine error');
  }
  return result.value;
}

function open(bytes: Uint8Array): DocumentInfo {
  const result = unwrap(engine.open(bytes));
  if (result.status !== 'opened') {
    throw new Error(result.status);
  }
  return result.document;
}

function lineOf(blocks: readonly EditableBlock[], start: string): EditableLine {
  const line = blocks.flatMap((b) => b.lines).find((l) => l.text.startsWith(start));
  if (line === undefined) {
    throw new Error(
      `No line "${start}" in ${JSON.stringify(blocks.map((b) => b.lines.map((l) => l.text)))}`,
    );
  }
  return line;
}

function pageText(bytes: Uint8Array, pageIndex = 0): string {
  const doc = new mupdf.PDFDocument(bytes);
  try {
    return doc.loadPage(pageIndex).toStructuredText('preserve-whitespace').asText();
  } finally {
    doc.destroy();
  }
}

/** Baseline (fitz space, Y down) of the first character of `text` on the page. */
function baselineOf(bytes: Uint8Array, text: string): { x: number; y: number } {
  const doc = new mupdf.PDFDocument(bytes);
  const chars: { c: string; x: number; y: number }[] = [];
  doc
    .loadPage(0)
    .toStructuredText('preserve-whitespace')
    .walk({
      onChar: (c, origin) => {
        chars.push({ c, x: origin[0], y: origin[1] });
      },
    });
  doc.destroy();
  const at = chars
    .map((c) => c.c)
    .join('')
    .indexOf(text);
  const first = chars[at];
  if (at < 0 || first === undefined) {
    throw new Error(`"${text}" not found`);
  }
  return first;
}

/** Ports of the engine as the application sees them (results unwrapped). */
function ports(): PdfTextEditing & {
  inspectFont(bytes: Uint8Array, required?: string): Promise<FontCheck>;
} {
  return {
    getEditableText: (id, pageIndex) =>
      Promise.resolve(unwrap(engine.getEditableText(id, pageIndex))),
    canRemoveText: (id, pageIndex, rects) =>
      Promise.resolve(unwrap(engine.canRemoveText(id, pageIndex, rects))),
    getEmbeddedFont: (id, pageIndex, name) =>
      Promise.resolve(unwrap(engine.getEmbeddedFont(id, pageIndex, name))),
    inspectFont: (bytes, required) => Promise.resolve(unwrap(engine.inspectFont(bytes, required))),
  };
}

/** Font provider that only records added families (the browser part is not needed here). */
function fakeFonts() {
  const added: { info: FontFamilyInfo; bytes: Uint8Array }[] = [];
  return {
    added,
    provider: {
      families: () => added.map((a) => a.info),
      family: (id: string) => added.find((a) => a.info.id === id)?.info,
      cssFamily: (id: string) => id,
      ensureLoaded: () => Promise.resolve(),
      getBytes: () => Promise.reject(new Error('not used')),
      addFamily: (name: string, faces: readonly { bytes: Uint8Array }[]) => {
        const info: FontFamilyInfo = {
          id: `embedded-${added.length + 1}`,
          name,
          category: 'embedded',
          styles: ['regular'],
        };
        added.push({ info, bytes: faces[0]!.bytes });
        return Promise.resolve(info);
      },
      subscribe: () => () => undefined,
    },
  };
}

function substituteFont(line: EditableLine): ReplacementFont {
  const substitute = matchFont({ name: line.fontName, ...line });
  return { ...substitute, status: 'unusable', missing: '', substitute };
}

function exportWith(
  info: DocumentInfo,
  objects: TextObject[],
  extraFonts: Partial<Record<FontKey, Uint8Array>> = {},
): Uint8Array {
  const resources: ExportResources = { fonts: { ...extraFonts }, texts: {} };
  for (const object of objects) {
    const key = keyOf(object.style);
    const fonts = resources.fonts as Partial<Record<FontKey, Uint8Array>>;
    fonts[key] ??= fontBytes(key);
    (resources.texts as Record<string, unknown>)[object.id] = {
      layout: testLayout.layout(object.text, object.style, object.frame.width),
      font: key,
    };
  }
  return unwrap(engine.exportDocument(info.id, objects, resources));
}

function replaceLines(
  page: PageInfo,
  lines: EditableLine[],
  removal: 'remove' | 'cover',
  text?: string,
): TextObject {
  const object = buildReplacement(
    { page, lines, removal, background: '#ffffff', font: substituteFont(lines[0]!) },
    testLayout,
    newId,
  );
  if (object === null) {
    throw new Error('no replacement');
  }
  return text === undefined ? object : { ...object, text };
}

describe('reading editable text', () => {
  it('finds lines with their position, size, colour and font', () => {
    const info = open(polishPdf());
    const blocks = unwrap(engine.getEditableText(info.id, 0));
    const title = lineOf(blocks, 'Arkusz testowy');
    expect(title.fontSize).toBeCloseTo(20, 1);
    expect(title.color).toBe('#000000');
    expect(title.fontName).toBe('NotoSans');
    // Display space: baseline 780 pt from the bottom of an 842 pt page.
    expect(title.origin.x).toBeCloseTo(72, 0);
    expect(title.origin.y).toBeCloseTo(842 - 780, 0);
    expect(lineOf(blocks, 'Zażółć').text).toBe(POLISH_SENTENCE);
  });

  it('groups the lines of a paragraph and reads their spacing', () => {
    const info = open(paragraphPdf());
    const blocks = unwrap(engine.getEditableText(info.id, 0));
    const paragraph = blocks.find((b) => b.lines[0]?.text === PARAGRAPH_LINES[0]);
    expect(paragraph?.lines.map((l) => l.text)).toEqual([...PARAGRAPH_LINES]);
    expect(lineOf(blocks, 'Osobna').text).toBe('Osobna linia pod akapitem');
  });

  it('reads the LaTeX sample and picks Latin Modern as the substitute font', async () => {
    const info = open(samplePdf());
    const blocks = unwrap(engine.getEditableText(info.id, 0));
    const line = lineOf(blocks, 'Rozwiąż');
    // The line contains a formula: italic variables, superscripts.
    expect(line.mixed).toBe(true);
    expect(lineOf(unwrap(engine.getEditableText(open(polishPdf()).id, 0)), 'Arkusz').mixed).toBe(
      false,
    );
    const fonts = fakeFonts();
    const choice = await chooseReplacementFont(info.id, 0, line, {
      ...{ engine: ports(), inspector: ports() },
      fonts: fonts.provider,
    });
    // LaTeX embeds Type 1 subsets, which cannot be reused for new text.
    expect(choice.status).not.toBe('embedded');
    expect(choice.family).toBe('latin-modern');
    expect(fonts.added).toHaveLength(0);
  });
});

describe('choosing the font of the new text', () => {
  it('reuses a complete embedded font', async () => {
    const info = open(fullFontPdf());
    const line = lineOf(unwrap(engine.getEditableText(info.id, 0)), 'Pełny');
    const fonts = fakeFonts();
    const choice = await chooseReplacementFont(info.id, 0, line, {
      engine: ports(),
      inspector: ports(),
      fonts: fonts.provider,
    });
    expect(choice.status).toBe('embedded');
    expect(fonts.added).toHaveLength(1);
    expect(choice.family).toBe(fonts.added[0]!.info.id);
    expect(choice.embeddedCharacters).toContain('ż');
  });

  it('substitutes a subset that lacks letters and says which ones', async () => {
    const info = open(polishPdf());
    const line = lineOf(unwrap(engine.getEditableText(info.id, 0)), 'Arkusz');
    const bytes = unwrap(engine.getEmbeddedFont(info.id, 0, line.fontName));
    expect(bytes).not.toBeNull();
    const check = unwrap(engine.inspectFont(bytes!, REQUIRED_CHARACTERS));
    expect(check.valid).toBe(true);
    expect(check.missing).toContain('Q');
    const choice = await chooseReplacementFont(info.id, 0, line, {
      engine: ports(),
      inspector: ports(),
      fonts: fakeFonts().provider,
    });
    expect(choice.status).toBe('missing-glyphs');
    expect(choice.family).toBe('noto-sans');
    expect(choice.missing).toContain('Q');
  });
});

describe('checking whether text can be removed', () => {
  it('allows removing real text', () => {
    const info = open(polishPdf());
    const page = info.pages[0]!;
    const line = lineOf(unwrap(engine.getEditableText(info.id, 0)), 'Druga linia');
    expect(unwrap(engine.canRemoveText(info.id, 0, [displayRectToPdf(line.bbox, page)]))).toBe(
      true,
    );
  });

  it('refuses an area without text', () => {
    const info = open(polishPdf());
    expect(
      unwrap(engine.canRemoveText(info.id, 0, [{ x: 300, y: 100, width: 50, height: 20 }])),
    ).toBe(false);
  });

  it('refuses an invisible OCR layer (the letters are a picture)', () => {
    const info = open(ocrPdf());
    const page = info.pages[0]!;
    const line = lineOf(unwrap(engine.getEditableText(info.id, 0)), OCR_TEXT);
    expect(unwrap(engine.canRemoveText(info.id, 0, [displayRectToPdf(line.bbox, page)]))).toBe(
      false,
    );
  });
});

describe('saving replaced text', () => {
  it('removes the original line, keeps its neighbours and writes the new text on its baseline', () => {
    const info = open(polishPdf());
    const page = info.pages[0]!;
    const line = lineOf(unwrap(engine.getEditableText(info.id, 0)), 'Druga linia');
    const replacement = replaceLines(page, [line], 'remove', 'Poprawiona linia: źdźbło ŻÓŁĆ');
    const saved = exportWith(info, [replacement]);
    const text = pageText(saved);
    expect(text).not.toContain('Druga linia');
    expect(text).toContain('Poprawiona linia: źdźbło ŻÓŁĆ');
    expect(text).toContain('Arkusz testowy');
    expect(text).toContain(POLISH_SENTENCE);
    const baseline = baselineOf(saved, 'Poprawiona');
    expect(baseline.x).toBeCloseTo(line.origin.x, 0);
    expect(baseline.y).toBeCloseTo(line.origin.y, 0);
    if (QPDF_AVAILABLE) {
      expect(qpdfCheck(saved).status).toBe(0);
    }
  });

  it('replaces a whole paragraph, wrapping it again in the same width', () => {
    const info = open(paragraphPdf());
    const page = info.pages[0]!;
    const blocks = unwrap(engine.getEditableText(info.id, 0));
    const paragraph = blocks.find((b) => b.lines[0]?.text === PARAGRAPH_LINES[0])!;
    const replacement = replaceLines(page, [...paragraph.lines], 'remove');
    expect(replacement.text).toBe(PARAGRAPH_LINES.join(' '));
    expect(replacement.style.align).toBe('left');
    const saved = exportWith(info, [{ ...replacement, text: `${replacement.text} Dopisek ąę.` }]);
    const text = pageText(saved);
    expect(text).toContain('Dopisek ąę.');
    expect(text).toContain('Osobna linia pod akapitem');
    expect(baselineOf(saved, 'Pierwsza').y).toBeCloseTo(842 - 700, 0);
  });

  it('keeps annotations that lie on the edited line', () => {
    const info = open(annotatedPdf());
    const page = info.pages[0]!;
    const line = lineOf(unwrap(engine.getEditableText(info.id, 0)), 'Strona z notatką');
    const saved = exportWith(info, [replaceLines(page, [line], 'remove', 'Nowa treść')]);
    const doc = new mupdf.PDFDocument(saved);
    expect(
      doc
        .loadPage(0)
        .getAnnotations()
        .map((a) => a.getType()),
    ).toContain('Text');
    doc.destroy();
  });

  it('covers text that cannot be removed with the background colour', () => {
    const info = open(ocrPdf());
    const page = info.pages[0]!;
    const line = lineOf(unwrap(engine.getEditableText(info.id, 0)), OCR_TEXT);
    const replacement = replaceLines(page, [line], 'cover', 'Nowy');
    const saved = exportWith(info, [replacement]);
    const doc = new mupdf.PDFDocument(saved);
    const pixmap = doc
      .loadPage(0)
      .toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray, false, false);
    // Where the dark bar of the "scan" was (right part, after the short new word): now white.
    const x = 150;
    const y = Math.round(842 - 703);
    expect(pixmap.getPixels()[y * pixmap.getStride() + x]).toBe(255);
    doc.destroy();
    expect(pageText(saved)).toContain('Nowy');
  });

  it('removes text from the LaTeX sample without touching the neighbouring lines', () => {
    const info = open(samplePdf());
    const page = info.pages[0]!;
    const blocks = unwrap(engine.getEditableText(info.id, 0));
    const line = lineOf(blocks, 'Rozwiąż');
    const before = pageText(samplePdf());
    const others = blocks
      .flatMap((b) => b.lines)
      .filter((l) => l !== line && Math.abs(l.origin.y - line.origin.y) > line.fontSize)
      .map((l) => l.text)
      .filter((t) => before.includes(t));
    expect(unwrap(engine.canRemoveText(info.id, 0, [displayRectToPdf(line.bbox, page)]))).toBe(
      true,
    );
    const replacement = replaceLines(page, [line], 'remove', 'Rozwiąż równanie (zmienione).');
    const saved = exportWith(info, [replacement]);
    const text = pageText(saved);
    expect(text).not.toContain(line.text);
    expect(text).toContain('Rozwiąż równanie (zmienione).');
    for (const other of others) {
      expect(text).toContain(other);
    }
    if (QPDF_AVAILABLE) {
      expect(qpdfCheck(saved).status).toBe(0);
    }
  });
});
