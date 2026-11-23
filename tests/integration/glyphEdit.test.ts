import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as mupdf from 'mupdf';
import { describe, expect, it } from 'vitest';
import type { PageState } from '../../src/domain/pdf-text';
import { samplePdf } from '../fixtures/pdfFactory';
import { QPDF_AVAILABLE, qpdfCheck } from './qpdf';
import { apply, findGlyphs, glyphEdit, openPage } from './textEditing';

/** Set SPIKE_OUT=/some/dir to write before/after renders and crop boxes for the report. */
const OUT = process.env.SPIKE_OUT;
const RENDER_SCALE = 4;

function saveWith(original: Uint8Array, stream: Uint8Array): Uint8Array {
  const doc = new mupdf.PDFDocument(original);
  try {
    doc.findPage(0).get('Contents').writeStream(stream);
    return doc.saveToBuffer('incremental').asUint8Array().slice();
  } finally {
    doc.destroy();
  }
}

function render(bytes: Uint8Array): mupdf.Pixmap {
  const doc = new mupdf.PDFDocument(bytes);
  const pixmap = doc
    .loadPage(0)
    .toPixmap(mupdf.Matrix.scale(RENDER_SCALE, RENDER_SCALE), mupdf.ColorSpace.DeviceRGB, false);
  doc.destroy();
  return pixmap;
}

function pageText(bytes: Uint8Array): string {
  const doc = new mupdf.PDFDocument(bytes);
  const text = doc.loadPage(0).toStructuredText('preserve-whitespace').asText();
  doc.destroy();
  return text;
}

/** Number of pixels that differ, and their bounding box in page points (PDF space, y up). */
function difference(a: mupdf.Pixmap, b: mupdf.Pixmap, pageHeight: number) {
  const pa = a.getPixels();
  const pb = b.getPixels();
  const width = a.getWidth();
  const stride = a.getStride();
  const n = a.getNumberOfComponents();
  let count = 0;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let y = 0; y < a.getHeight(); y++) {
    for (let x = 0; x < width; x++) {
      let same = true;
      for (let c = 0; c < n; c++) {
        if (pa[y * stride + x * n + c] !== pb[y * stride + x * n + c]) {
          same = false;
        }
      }
      if (!same) {
        count++;
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
    }
  }
  const box =
    count === 0
      ? null
      : {
          x0: x0 / RENDER_SCALE,
          x1: (x1 + 1) / RENDER_SCALE,
          top: pageHeight - y0 / RENDER_SCALE,
          bottom: pageHeight - (y1 + 1) / RENDER_SCALE,
        };
  return { count, box };
}

const PAGE_HEIGHT = 842;
const original = samplePdf();

interface Case {
  readonly name: string;
  readonly find: (state: PageState) => number;
  readonly length: number;
  readonly replacement: string;
  /** Text that must be in the saved page (spaces removed; MuPDF joins math glyphs). */
  readonly expected: string;
}

const CASES: Case[] = [
  {
    name: '49-to-50',
    find: (t) => findGlyphs(t, '=49') + 1,
    length: 2,
    replacement: '50',
    expected: '=50−24=25',
  },
  {
    name: 'fraction-5-to-6',
    find: (t) => findGlyphs(t, '±5') + 1,
    length: 1,
    replacement: '6',
    expected: '7±6',
  },
  {
    name: 'root-54-to-64',
    find: (t) => findGlyphs(t, '54'),
    length: 2,
    replacement: '64',
    expected: '64',
  },
  {
    name: 'root-54-to-540',
    find: (t) => findGlyphs(t, '54'),
    length: 2,
    replacement: '540',
    expected: '540',
  },
  {
    name: 'B3-to-B4',
    find: (t) =>
      findGlyphs(t, 'B.3', (i) => t.text.glyphs[i]?.font !== t.text.glyphs[i + 2]?.font) + 2,
    length: 1,
    replacement: '4',
    expected: 'B.4',
  },
];

describe('glyph-level editing of the pdfTeX exam sheet', () => {
  it('without changes the content stream and the file stay byte for byte the same', () => {
    const page = openPage(original);
    expect(apply(page, []).bytes).toEqual(page.original);
    page.doc.destroy();
  });

  for (const testCase of CASES) {
    it(`${testCase.name}: changes only the edited glyphs and keeps the formula`, () => {
      const page = openPage(original);
      const start = testCase.find(page.state);
      const glyphs = page.state.text.glyphs.slice(start, start + testCase.length);
      const applied = apply(page, [
        glyphEdit(page.state, start, start + testCase.length, testCase.replacement),
      ]);
      const [result] = applied.results;
      if (!result?.ok) {
        throw new Error(JSON.stringify(result));
      }
      const saved = saveWith(original, result.bytes);
      const after = pageText(saved).replace(/\s+/g, '');
      expect(after).toContain(testCase.expected);

      // Pixels change only around the edited glyphs (and their bars and the moved segment).
      const before = render(original);
      const changed = render(saved);
      const diff = difference(before, changed, PAGE_HEIGHT);
      const x0 = Math.min(...glyphs.flatMap((g) => g.quad.map((p) => p.x)));
      const y0 = Math.min(...glyphs.flatMap((g) => g.quad.map((p) => p.y)));
      const y1 = Math.max(...glyphs.flatMap((g) => g.quad.map((p) => p.y)));
      expect(diff.count).toBeGreaterThan(0);
      expect(diff.box!.x0).toBeGreaterThanOrEqual(x0 - 1);
      expect(diff.box!.bottom).toBeGreaterThanOrEqual(y0 - 2);
      // The root bar above the radicand may change (it is 1 em above the baseline at most).
      expect(diff.box!.top).toBeLessThanOrEqual(y1 + glyphs[0]!.fontSize);
      if (Math.abs(result.widthChange) < 0.01) {
        // Same width: nothing but the edited glyphs moves, no bar is touched.
        expect(result.patches).toHaveLength(1);
        const x1 = Math.max(...glyphs.flatMap((g) => g.quad.map((p) => p.x)));
        expect(diff.box!.x1).toBeLessThanOrEqual(x1 + 1);
      }

      // Only the edited string (plus spacing and bars, when the width changes) is rewritten.
      expect(result.patches.length).toBeGreaterThan(0);
      if (QPDF_AVAILABLE) {
        expect(qpdfCheck(saved).status).toBe(0);
      }
      // Undo = no edits: the original stream comes back exactly.
      expect(apply(page, []).bytes).toEqual(page.original);

      if (OUT !== undefined) {
        mkdirSync(OUT, { recursive: true });
        writeFileSync(join(OUT, `${testCase.name}-before.png`), before.asPNG());
        writeFileSync(join(OUT, `${testCase.name}-after.png`), changed.asPNG());
        writeFileSync(
          join(OUT, `${testCase.name}.json`),
          JSON.stringify({
            glyphs: { x0, y0, y1, x1: Math.max(...glyphs.flatMap((g) => g.quad.map((p) => p.x))) },
            diff,
            widthChange: result.widthChange,
            patches: result.patches.map((p) => ({
              before: String.fromCharCode(...page.original.subarray(p.start, p.end)),
              after: String.fromCharCode(...p.bytes),
            })),
            textAfter: after,
          }),
        );
      }
      page.doc.destroy();
    });
  }
});
