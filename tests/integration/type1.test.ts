import * as mupdf from 'mupdf';
import { expect, it } from 'vitest';
import { parseType1 } from '../../src/domain/pdf-text/type1';
import { samplePdf } from '../fixtures/pdfFactory';

it('reads glyph names of the Type 1 subsets in the pdfTeX sample', () => {
  const doc = new mupdf.PDFDocument(samplePdf());
  const fonts = doc.findPage(0).getInheritable('Resources').get('Font');
  const result: Record<string, string[]> = {};
  fonts.forEach((font, key) => {
    const file = font.resolve().get('FontDescriptor').resolve().get('FontFile');
    const program = parseType1(file.readStream().asUint8Array().slice());
    result[`${key}`] = [...(program?.glyphNames ?? [])].sort();
  });
  expect(result.F43).toEqual(expect.arrayContaining(['five', 'zero', 'six', 'plus', 'equal']));
  expect(result.F49).toEqual(expect.arrayContaining(['radical', 'minus', 'plusminus']));
  expect(result.F46).toEqual(expect.arrayContaining(['B', 'x', 'period']));
  doc.destroy();
});
