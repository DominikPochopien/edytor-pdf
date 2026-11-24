import * as mupdf from 'mupdf';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PageTextView, TextLineView } from '../../src/application/ports';
import type { DocumentInfo } from '../../src/domain/document';
import type { LineEdit, TextTransform } from '../../src/domain/pdf-text';
import { MupdfEngine } from '../../src/infrastructure/mupdf/MupdfEngine';
import { NO_EXPORT_RESOURCES } from '../../src/application/ports';
import { samplePdf } from '../fixtures/pdfFactory';
import { QPDF_AVAILABLE, qpdfCheck } from './qpdf';
import { bundledFont } from './textEditing';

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

function lineWith(view: PageTextView, start: string): TextLineView {
  const line = view.lines.find((l) => l.text.startsWith(start));
  if (line === undefined) {
    throw new Error(`no line "${start}"`);
  }
  return line;
}

/** Edit replacing the first occurrence of `find` in a line's units with `text`. */
function replaceIn(line: TextLineView, find: string, text: string): LineEdit {
  const joined = line.units.map((u) => u.text).join('');
  const at = joined.indexOf(find);
  expect(at).toBeGreaterThanOrEqual(0);
  // Units are one character each except atomic ones (also one placeholder character).
  return { line: line.index, from: at, to: at + Array.from(find).length, text };
}

function pageTexts(bytes: Uint8Array): string[] {
  const doc = new mupdf.PDFDocument(bytes);
  const texts = Array.from({ length: doc.countPages() }, (_, i) =>
    doc.loadPage(i).toStructuredText('preserve-whitespace').asText(),
  );
  doc.destroy();
  return texts;
}

function fontPrograms(bytes: Uint8Array): Map<string, number> {
  const doc = new mupdf.PDFDocument(bytes);
  const sizes = new Map<string, number>();
  doc
    .findPage(0)
    .getInheritable('Resources')
    .get('Font')
    .forEach((font, key) => {
      const descriptor = font.resolve().get('FontDescriptor');
      if (!descriptor.isNull()) {
        const file = descriptor.resolve().get('FontFile');
        if (file.isStream()) {
          sizes.set(String(key), file.readStream().asUint8Array().length);
        }
      }
    });
  doc.destroy();
  return sizes;
}

describe('editing the page text through the engine', () => {
  it('saves the original bytes when nothing was changed', () => {
    const original = samplePdf();
    const info = open(original);
    unwrap(engine.setPageTextEdits(info.id, 0, []));
    expect(unwrap(engine.exportDocument(info.id, [], NO_EXPORT_RESOURCES, []))).toEqual(original);
  });

  it('gives lines in display space with their units', () => {
    const info = open(samplePdf());
    const view = unwrap(engine.getTextModel(info.id, 0));
    const title = lineWith(view, 'Przykładowy');
    // Display space has its origin at the top left: the title is near the top.
    expect(title.origin.y).toBeLessThan(100);
    expect(title.along.x).toBeCloseTo(1, 6);
    expect(title.up.y).toBeCloseTo(-1, 6);
    expect(lineWith(view, '∆=b²−4ac').units.some((u) => u.script === 'superscript')).toBe(true);
  });

  it('applies an edit to the open document and saves it; undo gives the original file', () => {
    const original = samplePdf();
    const info = open(original);
    const view = unwrap(engine.getTextModel(info.id, 0));
    const edit = replaceIn(lineWith(view, '∆=b²'), '49', '50');
    const applied = unwrap(engine.setPageTextEdits(info.id, 0, [edit]));
    expect(applied.status).toBe('ok');
    if (applied.status !== 'ok') {
      return;
    }
    expect(lineWith(applied.view, '∆=b²').text).toContain('=50−24=25');
    // The open document shows the change (rendering and text extraction use it).
    expect(unwrap(engine.getPageText(info.id, 0)).replace(/\s/g, '')).toContain('=50');

    const saved = unwrap(
      engine.exportDocument(info.id, [], NO_EXPORT_RESOURCES, [{ pageIndex: 0, edit }]),
    );
    const [first, second] = pageTexts(saved);
    expect(first?.replace(/\s/g, '')).toContain('b2−4ac=50−24=25');
    expect(second).toEqual(pageTexts(original)[1]);
    if (QPDF_AVAILABLE) {
      expect(qpdfCheck(saved).status).toBe(0);
    }
    unwrap(engine.setPageTextEdits(info.id, 0, []));
    expect(unwrap(engine.exportDocument(info.id, [], NO_EXPORT_RESOURCES, []))).toEqual(original);
  });

  it('embeds a fallback font for a missing letter without touching the existing fonts', () => {
    const original = samplePdf();
    const info = open(original);
    const view = unwrap(engine.getTextModel(info.id, 0));
    const edit = replaceIn(lineWith(view, '∆=b²'), '49', '4Q9');
    const applied = unwrap(engine.setPageTextEdits(info.id, 0, [edit]));
    expect(applied.status === 'ok' && applied.last?.fallbackText).toBe('Q');
    const saved = unwrap(
      engine.exportDocument(info.id, [], NO_EXPORT_RESOURCES, [{ pageIndex: 0, edit }]),
    );
    expect(pageTexts(saved)[0]?.replace(/\s/g, '')).toContain('=4Q9−24');
    expect(fontPrograms(saved)).toEqual(fontPrograms(original));
    const doc = new mupdf.PDFDocument(saved);
    const added = doc.findPage(0).getInheritable('Resources').get('Font').get('EdF1');
    expect(added.isNull()).toBe(false);
    doc.destroy();
    if (QPDF_AVAILABLE) {
      expect(qpdfCheck(saved).status).toBe(0);
    }
  });

  it('moves a line through the open document; undo gives the original file', () => {
    const original = samplePdf();
    const info = open(original);
    const view = unwrap(engine.getTextModel(info.id, 0));
    const line = lineWith(view, 'Miejsce na obliczenia');
    const move: TextTransform = {
      kind: 'transform',
      glyphs: [line.units[0]?.glyph ?? -1],
      matrix: [1, 0, 0, 1, 50, 30],
    };
    const applied = unwrap(engine.setPageTextEdits(info.id, 0, [move]));
    expect(applied.status === 'ok' && applied.last?.ok).toBe(true);
    if (applied.status !== 'ok') {
      return;
    }
    // Display space: y grows downwards.
    const after = lineWith(applied.view, 'Miejsce na obliczenia');
    expect(after.origin.x).toBeCloseTo(line.origin.x + 50, 2);
    expect(after.origin.y).toBeCloseTo(line.origin.y - 30, 2);
    const saved = unwrap(
      engine.exportDocument(info.id, [], NO_EXPORT_RESOURCES, [{ pageIndex: 0, edit: move }]),
    );
    expect(saved).not.toEqual(original);
    if (QPDF_AVAILABLE) {
      expect(qpdfCheck(saved).status).toBe(0);
    }
    unwrap(engine.setPageTextEdits(info.id, 0, []));
    expect(unwrap(engine.exportDocument(info.id, [], NO_EXPORT_RESOURCES, []))).toEqual(original);
  });
});
