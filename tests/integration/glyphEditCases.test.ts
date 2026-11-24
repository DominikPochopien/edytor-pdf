import { describe, expect, it } from 'vitest';
import type { LineEdit, PageState } from '../../src/domain/pdf-text';
import { analysePage, unitsToText } from '../../src/domain/pdf-text';
import { samplePdf } from '../fixtures/pdfFactory';
import { allFonts, apply, findGlyphs, glyphEdit, openPage } from './textEditing';

function lineTexts(state: PageState): string[] {
  return state.layout.lines.map((l) => unitsToText(l.units));
}

function edited(edits: (state: PageState) => LineEdit[]) {
  const page = openPage(samplePdf());
  const result = apply(page, edits(page.state));
  const failed = result.results.find((r) => !r.ok);
  if (failed !== undefined) {
    throw new Error(JSON.stringify(failed));
  }
  return { page, result, lines: lineTexts(analysePage(result.bytes, allFonts(page))) };
}

describe('editing text of the exam sheet in place', () => {
  it('keeps a changed exponent in the exponent (b² → b³)', () => {
    const { lines, result } = edited((s) => {
      const i = findGlyphs(s, 'b2');
      return [glyphEdit(s, i + 1, i + 2, '3')];
    });
    expect(lines.some((l) => l.startsWith('∆=b³−4ac=49−24=25'))).toBe(true);
    expect(result.results[0]).toMatchObject({ ok: true, fallbackText: '' });
  });

  it('writes a letter missing from the embedded subset with Latin Modern, only that letter', () => {
    const { lines, result } = edited((s) => {
      const i = findGlyphs(s, '49');
      // "Q" is not in the LMRoman10 subset of the sheet.
      return [glyphEdit(s, i, i + 2, '4Q9')];
    });
    expect(result.results[0]).toMatchObject({ ok: true, fallbackText: 'Q' });
    expect(result.fallbacks).toHaveLength(1);
    expect(lines.some((l) => l.includes('=4Q9−24=25'))).toBe(true);
  });

  it('inserts and deletes text across words, inferring TeX spaces as gaps', () => {
    const { lines } = edited((s) => {
      const i = findGlyphs(s, 'jestrówna');
      return [glyphEdit(s, i, i + 4, 'była')];
    });
    expect(lines).toContain('Liczba ∛54− ∛2 była równa');
  });

  it('types a space in a TeX font (no space glyph) as a gap', () => {
    const { lines } = edited((s) => {
      const i = findGlyphs(s, 'Liczba');
      // The caret right after "Liczba" (before the inferred space).
      const edit = glyphEdit(s, i + 6, i + 6, ' x');
      return [{ ...edit, from: edit.from - 1, to: edit.from - 1 }];
    });
    expect(lines.some((l) => l.startsWith('Liczba x ∛54'))).toBe(true);
  });

  it('deletes a glyph together with the gap after it', () => {
    const { lines } = edited((s) => {
      const line = s.layout.lines.find((l) => unitsToText(l.units).startsWith('Zadanie 2.'))!;
      // "Zadanie " (glyphs and the inferred space).
      return [{ line: line.index, from: 0, to: 8, text: '' }];
    });
    expect(lines).toContain('2. (0–2)');
  });

  it('widens a fraction when its numerator grows and keeps the bar over both parts', () => {
    const { lines, result } = edited((s) => {
      const i = findGlyphs(s, '±5');
      return [glyphEdit(s, i + 1, i + 2, '15')];
    });
    expect(result.results[0]).toMatchObject({ ok: true });
    expect(lines.some((l) => l.includes('x₁,₂ = (7±15)/4'))).toBe(true);
  });

  it('applies many edits one after another and comes back to the original when all are undone', () => {
    const page = openPage(samplePdf());
    const edits: LineEdit[] = [];
    let state = page.state;
    const i = findGlyphs(state, '=49') + 1;
    for (const char of ['5', '0', '1']) {
      const edit = glyphEdit(state, i, i + 1, char);
      edits.push(edit);
      state = apply(page, edits).state;
    }
    expect(lineTexts(state).some((l) => l.includes('=19−24'))).toBe(true);
    expect(apply(page, []).bytes).toEqual(page.original);
  });

  it('forces superscript and subscript for inserted text (x² / x₂ buttons)', () => {
    const { lines } = edited((s) => {
      const i = findGlyphs(s, '4ac');
      return [glyphEdit(s, i + 3, i + 3, '2', 'superscript')];
    });
    expect(lines.some((l) => l.includes('−4ac²=49'))).toBe(true);
  });

  it('types Polish letters into the original font when its subset has them', () => {
    const { result, lines } = edited((s) => {
      const i = findGlyphs(s, 'równa');
      return [glyphEdit(s, i, i + 5, 'żółć')];
    });
    expect(result.results[0]).toMatchObject({
      ok: true,
      fallbackText: '',
    });
    expect(lines.some((l) => l.endsWith('jest żółć'))).toBe(true);
  });
});
