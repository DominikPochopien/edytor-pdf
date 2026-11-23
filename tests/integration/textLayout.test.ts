import * as mupdf from 'mupdf';
import { describe, expect, it } from 'vitest';
import { parseContent } from '../../src/domain/pdf-content';
import { interpretText, layoutText, unitsToText } from '../../src/domain/pdf-text';
import { fontLookup } from '../../src/infrastructure/mupdf/fontData';
import { samplePdf } from '../fixtures/pdfFactory';

function sheetLines(): string[] {
  const doc = new mupdf.PDFDocument(samplePdf());
  const page = doc.findPage(0);
  const content = parseContent(page.get('Contents').readStream().asUint8Array().slice());
  const text = interpretText(content, fontLookup(mupdf, page.getInheritable('Resources')));
  const lines = layoutText(text).lines.map((line) => unitsToText(line.units));
  doc.destroy();
  return lines;
}

describe('text lines of the pdfTeX exam sheet', () => {
  const lines = sheetLines();

  it('keeps formulas on their line and copies scripts as Unicode', () => {
    expect(lines).toContain('Liczba ∛54− ∛2 jest równa');
    expect(lines.some((l) => l.startsWith('∆=b²−4ac=49−24=25, x₁,₂ ='))).toBe(true);
    expect(lines.some((l) => l.includes('2x²−7x+3≥0'))).toBe(true);
    expect(lines.some((l) => l.includes('x∈ℝ\\{−2}'))).toBe(true);
    expect(lines.some((l) => l.includes('∫¹₀f(x)dx'))).toBe(true);
  });

  it('infers spaces between words (pdfTeX writes them as gaps)', () => {
    expect(lines).toContain('Zadanie 2. (0–2)');
    expect(lines).toContain(
      'czytelnie w miejscu na to przeznaczonym. Pamiętaj: zażółć gęślą jaźń – ZAŻÓŁĆ GĘŚLĄ JAŹŃ.',
    );
  });
});
