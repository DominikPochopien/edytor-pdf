import { describe, expect, it } from 'vitest';
import type { PageState, TextTransform } from '../../src/domain/pdf-text';
import { applyLineEdits } from '../../src/domain/pdf-text';
import { PARAGRAPH_LINES, paragraphPdf } from '../fixtures/pdfFactory';
import { openPage } from './textEditing';

const LINE_SPACING_EM = 1.2;

function lineWith(state: PageState, text: string) {
  const line = state.layout.lines.find((l) => l.text.startsWith(text));
  if (line === undefined) {
    throw new Error(`no line "${text}"`);
  }
  return line;
}

function glyphsOfLine(state: PageState, text: string): number[] {
  return lineWith(state, text).units.flatMap((u) => (u.glyph === null ? [] : [u.glyph]));
}

describe('bloki tekstu PDF zostają takie, jak przy otwarciu', () => {
  it('linia przesunięta tuż pod akapit nie dołącza do niego', () => {
    const page = openPage(paragraphPdf());
    const before = page.state.layout.blocks.length;
    const lonely = lineWith(page.state, 'Osobna linia');
    const last = lineWith(page.state, PARAGRAPH_LINES[2]);
    // Exactly one line spacing below the paragraph's last line, at its left edge.
    const move: TextTransform = {
      kind: 'transform',
      glyphs: glyphsOfLine(page.state, 'Osobna linia').slice(0, 1),
      matrix: [1, 0, 0, 1, last.origin.x - lonely.origin.x, last.origin.y - 18 - lonely.origin.y],
    };
    const applied = applyLineEdits(page.original, [move], page.fonts, page.fallbacks);
    expect(applied.results[0]?.ok).toBe(true);
    const after = applied.state;
    expect(after.layout.blocks.length).toBe(before);
    expect(lineWith(after, 'Osobna linia').block).not.toBe(
      lineWith(after, PARAGRAPH_LINES[0]).block,
    );
  });

  it('linia przesunięta na tę samą wysokość co inna nie łączy się z nią w jedną linię', () => {
    const page = openPage(paragraphPdf());
    const lonely = lineWith(page.state, 'Osobna linia');
    const first = lineWith(page.state, PARAGRAPH_LINES[0]);
    const move: TextTransform = {
      kind: 'transform',
      glyphs: glyphsOfLine(page.state, 'Osobna linia').slice(0, 1),
      matrix: [1, 0, 0, 1, 0, first.origin.y - lonely.origin.y],
    };
    const applied = applyLineEdits(page.original, [move], page.fonts, page.fallbacks);
    expect(applied.results[0]?.ok).toBe(true);
    expect(applied.state.layout.lines.length).toBe(page.state.layout.lines.length);
  });

  it('linia rozdzielona Enterem daleko od akapitu zostaje w jego bloku, także po pisaniu', () => {
    const page = openPage(paragraphPdf());
    const line = lineWith(page.state, PARAGRAPH_LINES[2]);
    const tail = line.units.slice(6).flatMap((u) => (u.glyph === null ? [] : [u.glyph]));
    const gap = 4 * LINE_SPACING_EM * line.em;
    const applied = applyLineEdits(
      page.original,
      [{ kind: 'break', moves: [{ glyphs: tail, by: { x: 0, y: -gap } }] }],
      page.fonts,
      page.fallbacks,
    );
    expect(applied.results[0]?.ok).toBe(true);
    const state = applied.state;
    const head = state.layout.lines.find((l) => l.units[0]?.glyph === line.units[0]?.glyph);
    const moved = state.layout.lines.find((l) => l.units.some((u) => u.glyph === tail[0]));
    expect(head).toBeDefined();
    expect(moved).toBeDefined();
    expect(moved?.index).not.toBe(head?.index);
    expect(moved?.block).toBe(head?.block);
    expect(moved?.block).toBe(lineWith(state, PARAGRAPH_LINES[0]).block);
    // Typing at the start of the paragraph (all glyph indices shift) keeps the grouping.
    const firstLine = lineWith(state, PARAGRAPH_LINES[0]);
    const typed = applyLineEdits(
      applied.bytes,
      [{ line: firstLine.index, from: 0, to: 0, text: 'Nowe ' }],
      page.fonts,
      page.fallbacks,
      { bytes: applied.bytes, state, done: 0, fallbacks: [] },
    );
    expect(typed.results[0]?.ok).toBe(true);
    const blocks = new Set(
      typed.state.layout.lines.filter((l) => !l.text.startsWith('Osobna')).map((l) => l.block),
    );
    expect(blocks.size).toBe(1);
  });
});
