import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as mupdf from 'mupdf';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PageTextView, TextLineView } from '../../src/application/ports';
import { NO_EXPORT_RESOURCES } from '../../src/application/ports';
import type { DocumentInfo } from '../../src/domain/document';
import { unitsToText } from '../../src/domain/pdf-text';
import { MupdfEngine } from '../../src/infrastructure/mupdf/MupdfEngine';
import {
  directionsPdf,
  polishPdf,
  rotatedPagePdf,
  samplePdf,
  trueTypePdf,
  type3Pdf,
  verticalPdf,
} from '../fixtures/pdfFactory';
import { QPDF_AVAILABLE, qpdfCheck } from './qpdf';
import { bundledFont } from './textEditing';

const LATEX_DIRECTIONS = fileURLToPath(new URL('../fixtures/latex/kierunki.pdf', import.meta.url));
const RENDER_SCALE = 2;

/** A page with the standard (not embedded) Type 1 font Helvetica. */
function helveticaPdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font('Helvetica'), 'Latin');
  const page = doc.addPage(
    [0, 0, 595, 842],
    0,
    doc.addObject({ Font: { H: font } }),
    'BT /H 16 Tf 72 700 Td (Standard Helvetica 49 tekst) Tj ET',
  );
  doc.insertPage(-1, page);
  const bytes = doc.saveToBuffer('compress').asUint8Array().slice();
  doc.destroy();
  return bytes;
}

const FILES: Record<string, () => Uint8Array> = {
  'arkusz (pdfTeX, Type 1)': samplePdf,
  'LaTeX: obroty, skos, odbicie, /Rotate 90': () => new Uint8Array(readFileSync(LATEX_DIRECTIONS)),
  'kierunki przez macierz tekstu (CID)': directionsPdf,
  '/Rotate 90': rotatedPagePdf,
  'pismo pionowe (WMode 1)': verticalPdf,
  'Type 3': type3Pdf,
  TrueType: trueTypePdf,
  'Type 1 standardowy (Helvetica)': helveticaPdf,
  'CID z polskimi literami': polishPdf,
};

let engine: MupdfEngine;

beforeAll(() => {
  engine = new MupdfEngine(mupdf, bundledFont);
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

function render(bytes: Uint8Array, pageIndex: number) {
  const doc = new mupdf.PDFDocument(bytes);
  const pixmap = doc
    .loadPage(pageIndex)
    .toPixmap(mupdf.Matrix.scale(RENDER_SCALE, RENDER_SCALE), mupdf.ColorSpace.DeviceRGB, false);
  const result = {
    pixels: pixmap.getPixels().slice(),
    width: pixmap.getWidth(),
    height: pixmap.getHeight(),
    stride: pixmap.getStride(),
  };
  pixmap.destroy();
  doc.destroy();
  return result;
}

/** Bounding box (display points) of the pixels that differ, or null. */
function differenceBox(a: ReturnType<typeof render>, b: ReturnType<typeof render>) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width * 3; x++) {
      if (a.pixels[y * a.stride + x] !== b.pixels[y * b.stride + x]) {
        const px = Math.floor(x / 3);
        x0 = Math.min(x0, px);
        x1 = Math.max(x1, px + 1);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y + 1);
      }
    }
  }
  return x0 === Infinity
    ? null
    : {
        x0: x0 / RENDER_SCALE,
        y0: y0 / RENDER_SCALE,
        x1: x1 / RENDER_SCALE,
        y1: y1 / RENDER_SCALE,
      };
}

function box(line: TextLineView) {
  const xs = line.quad.map((p) => p.x);
  const ys = line.quad.map((p) => p.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** A character of the line (other than the one at `index`) to put at `index`. */
function replacementFor(line: TextLineView, index: number): string | null {
  const current = line.units[index]?.text;
  const candidates = line.units.filter(
    (u) => u.kind === 'glyph' && !u.atomic && u.text !== current && /^[\p{L}\p{N}]$/u.test(u.text),
  );
  return candidates[0]?.text ?? null;
}

async function pdfjsText(bytes: Uint8Array, pageIndex: number): Promise<string> {
  const task = getDocument({ data: bytes.slice(), useSystemFonts: false });
  const pdf = await task.promise;
  const page = await pdf.getPage(pageIndex + 1);
  const content = await page.getTextContent();
  await task.destroy();
  return content.items.map((item) => ('str' in item ? item.str : '')).join('');
}

describe('editing text in every direction and font type', () => {
  for (const [name, make] of Object.entries(FILES)) {
    it(`${name}: no change = same file; one changed character per line stays local, undo = same file`, () => {
      const original = make();
      const info = open(original);
      let edited = 0;
      for (const page of info.pages) {
        const view: PageTextView = unwrap(engine.getTextModel(info.id, page.index));
        expect(view.lines.length).toBeGreaterThan(0);
        const before = render(original, page.index);
        for (const line of view.lines) {
          // Entering and leaving (a no-op edit) changes nothing.
          const same = line.units.map((u) => u.text).join('');
          unwrap(
            engine.setPageTextEdits(info.id, page.index, [
              { line: line.index, from: 0, to: line.units.length, text: same },
            ]),
          );
          expect(
            unwrap(
              engine.exportDocument(info.id, [], NO_EXPORT_RESOURCES, [
                {
                  pageIndex: page.index,
                  edit: { line: line.index, from: 0, to: line.units.length, text: same },
                },
              ]),
            ),
          ).toEqual(original);

          const index = line.units.findIndex(
            (u) => u.kind === 'glyph' && !u.atomic && /^[\p{L}\p{N}]$/u.test(u.text),
          );
          const replacement = index < 0 ? null : replacementFor(line, index);
          if (replacement === null) {
            continue;
          }
          const edit = { line: line.index, from: index, to: index + 1, text: replacement };
          const applied = unwrap(engine.setPageTextEdits(info.id, page.index, [edit]));
          expect(applied.status).toBe('ok');
          if (applied.status !== 'ok') {
            continue;
          }
          expect(applied.last?.ok).toBe(true);
          const expected = [...line.units.map((u) => u.text)];
          expected[index] = replacement;
          const changedLine = applied.view.lines.find(
            (l) => l.units.map((u) => u.text).join('') === expected.join(''),
          );
          expect(changedLine, `${name} p${page.index}: ${unitsToText(line.units)}`).toBeDefined();

          const saved = unwrap(
            engine.exportDocument(info.id, [], NO_EXPORT_RESOURCES, [
              { pageIndex: page.index, edit },
            ]),
          );
          if (QPDF_AVAILABLE) {
            expect(qpdfCheck(saved).status).toBe(0);
          }
          // Only the edited line changes on the page (its box, one em around it).
          const diff = differenceBox(before, render(saved, page.index));
          expect(diff).not.toBeNull();
          const area = box(line);
          const margin = line.em;
          expect(diff!.x0).toBeGreaterThanOrEqual(area.x0 - margin);
          expect(diff!.x1).toBeLessThanOrEqual(area.x1 + margin);
          expect(diff!.y0).toBeGreaterThanOrEqual(area.y0 - margin);
          expect(diff!.y1).toBeLessThanOrEqual(area.y1 + margin);

          // Undo: no edits, the original file.
          unwrap(engine.setPageTextEdits(info.id, page.index, []));
          expect(unwrap(engine.exportDocument(info.id, [], NO_EXPORT_RESOURCES, []))).toEqual(
            original,
          );
          edited++;
        }
      }
      expect(edited).toBeGreaterThan(0);
      engine.close(info.id);
    });
  }

  it('a longer number in rotated text moves the rest of the line along its direction', () => {
    const info = open(new Uint8Array(readFileSync(LATEX_DIRECTIONS)));
    const view = unwrap(engine.getTextModel(info.id, 0));
    const line = view.lines.find((l) => l.text.startsWith('Ukos 45'))!;
    expect(line.along.x).toBeCloseTo(Math.SQRT1_2, 3);
    const units = line.units.map((u) => u.text).join('');
    const at = units.indexOf('49');
    const before = line.units[at + 3]!;
    const applied = unwrap(
      engine.setPageTextEdits(info.id, 0, [
        { line: line.index, from: at, to: at + 2, text: '4950' },
      ]),
    );
    expect(applied.status).toBe('ok');
    if (applied.status !== 'ok') {
      return;
    }
    const after = applied.view.lines.find((l) => l.text.startsWith('Ukos 45'))!;
    expect(after.text).toContain('liczba 4950 i');
    const moved = after.units[at + 5]!;
    // "i" after the number moved by the width of "50" along the 45° line (both axes).
    const dx = moved.quad[0].x - before.quad[0].x;
    const dy = moved.quad[0].y - before.quad[0].y;
    expect(dx).toBeGreaterThan(5);
    expect(Math.abs(dx + dy)).toBeLessThan(0.05);
    engine.close(info.id);
  });

  it('a letter missing from a vertical font is written vertically with a fallback font', () => {
    const info = open(verticalPdf());
    const view = unwrap(engine.getTextModel(info.id, 0));
    const [line] = view.lines;
    const applied = unwrap(
      engine.setPageTextEdits(info.id, 0, [{ line: 0, from: 1, to: 1, text: 'Ą' }]),
    );
    expect(applied.status === 'ok' && applied.last?.fallbackText).toBe('Ą');
    if (applied.status !== 'ok' || line === undefined) {
      return;
    }
    expect(applied.view.lines).toHaveLength(1);
    expect(applied.view.lines[0]?.text.startsWith('PĄIONOWO')).toBe(true);
    expect(applied.view.lines[0]?.along.y).toBeCloseTo(line.along.y, 6);
    engine.close(info.id);
  });

  it('the saved change is read by another engine (pdf.js) as well', async () => {
    const original = samplePdf();
    const info = open(original);
    const view = unwrap(engine.getTextModel(info.id, 0));
    const line = view.lines.find((l) => l.text.startsWith('∆=b²'))!;
    const at = line.units
      .map((u) => u.text)
      .join('')
      .indexOf('49');
    const edit = { line: line.index, from: at, to: at + 2, text: '50' };
    unwrap(engine.setPageTextEdits(info.id, 0, [edit]));
    const saved = unwrap(
      engine.exportDocument(info.id, [], NO_EXPORT_RESOURCES, [{ pageIndex: 0, edit }]),
    );
    const after = (await pdfjsText(saved, 0)).replace(/\s/g, '');
    const before = (await pdfjsText(original, 0)).replace(/\s/g, '');
    expect(after).toContain('50');
    expect(after).toBe(before.replace('=49', '=50'));
    expect(await pdfjsText(saved, 1)).toBe(await pdfjsText(original, 1));
  });
});
