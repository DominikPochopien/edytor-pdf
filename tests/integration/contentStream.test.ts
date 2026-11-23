import * as mupdf from 'mupdf';
import { describe, expect, it } from 'vitest';
import { applyPatches, isWhitespace, parseContent, tokenize } from '../../src/domain/pdf-content';
import * as fixtures from '../fixtures/pdfFactory';

/** Decoded content streams of every page (and of every form XObject they use). */
function contentStreams(bytes: Uint8Array): Uint8Array[] {
  const doc = new mupdf.PDFDocument(bytes);
  const streams: Uint8Array[] = [];
  const seen = new Set<string>();
  const addForms = (resources: mupdf.PDFObject): void => {
    resources.get('XObject').forEach((xobject) => {
      const key = xobject.isIndirect() ? String(xobject.asIndirect()) : '';
      const form = xobject.resolve();
      if (key === '' || seen.has(key) || form.get('Subtype').asName() !== 'Form') {
        return;
      }
      seen.add(key);
      streams.push(form.readStream().asUint8Array().slice());
      addForms(form.get('Resources'));
    });
  };
  try {
    for (let i = 0; i < doc.countPages(); i++) {
      const page = doc.findPage(i);
      const contents = page.get('Contents');
      const parts = contents.isArray()
        ? Array.from({ length: contents.length }, (_, k) => contents.get(k))
        : [contents];
      for (const part of parts) {
        if (part.isStream()) {
          streams.push(part.readStream().asUint8Array().slice());
        }
      }
      addForms(page.getInheritable('Resources'));
    }
  } finally {
    doc.destroy();
  }
  return streams;
}

const FILES: Record<string, () => Uint8Array> = {
  'arkusz (pdfTeX)': fixtures.samplePdf,
  polish: fixtures.polishPdf,
  rotated: fixtures.rotatedPdf,
  paragraph: fixtures.paragraphPdf,
  ocr: fixtures.ocrPdf,
  annotated: fixtures.annotatedPdf,
  'full font': fixtures.fullFontPdf,
};

describe('content stream round trip on test files', () => {
  for (const [name, make] of Object.entries(FILES)) {
    it(`${name}: parse → serialize gives identical bytes and loses nothing`, () => {
      const streams = contentStreams(make());
      expect(streams.length).toBeGreaterThan(0);
      for (const stream of streams) {
        const parsed = parseContent(stream);
        expect(applyPatches(stream, [])).toEqual(stream);
        // Every byte is either part of an operation, a comment or white space.
        const covered = new Uint8Array(stream.length);
        for (const operation of parsed.operations) {
          covered.fill(1, operation.start, operation.end);
        }
        for (const token of tokenize(stream)) {
          if (token.kind === 'comment') {
            covered.fill(1, token.start, token.end);
          }
        }
        const lost = Array.from(stream).filter((b, i) => covered[i] === 0 && !isWhitespace(b));
        expect(lost).toEqual([]);
        expect(parsed.operations.length).toBeGreaterThan(0);
      }
    });
  }
});
