import { describe, expect, it } from 'vitest';
import type { PageState, TextBreak } from '../../src/domain/pdf-text';
import { analysePage, applyLineEdits } from '../../src/domain/pdf-text';
import { paragraphPdf, samplePdf } from '../fixtures/pdfFactory';
import { openPage } from './textEditing';

const LINE_SPACING_EM = 1.2;
const TOLERANCE = 0.01;
const MIN_UNITS = 8;

/** Enter in the middle of a line: its end goes to a new line, later lines of the block go down. */
function breakAt(state: PageState, lineIndex: number, unit: number): TextBreak {
  const line = state.layout.lines[lineIndex];
  if (line === undefined) {
    throw new Error('no line');
  }
  const down = { x: -line.up.x, y: -line.up.y };
  const gap = LINE_SPACING_EM * line.em;
  const first = line.units.findIndex(
    (u, i) => i >= unit && u.glyph !== null && u.text.trim() !== '',
  );
  const firstUnit = line.units[first];
  if (firstUnit === undefined) {
    throw new Error('nothing after the caret');
  }
  const along = Math.min(...line.units.map((u) => u.start)) - firstUnit.start;
  const below = state.layout.lines.filter(
    (l) => l.block === line.block && l.index !== line.index && l.origin.y < line.origin.y,
  );
  const glyphsOf = (units: typeof line.units): number[] =>
    units.flatMap((u) => (u.glyph === null ? [] : [u.glyph]));
  return {
    kind: 'break',
    moves: [
      {
        glyphs: glyphsOf(line.units.slice(first)),
        by: { x: line.along.x * along + down.x * gap, y: line.along.y * along + down.y * gap },
      },
      { glyphs: below.flatMap((l) => glyphsOf(l.units)), by: { x: down.x * gap, y: down.y * gap } },
    ],
  };
}

const CASES = [
  { name: 'linia arkusza (TeX)', bytes: samplePdf, startsWith: 'Miejsce na obliczenia' },
  { name: 'pierwsza linia akapitu (jeden Tj)', bytes: paragraphPdf, startsWith: 'Pierwsza' },
];

describe('Enter dzieli linię tekstu PDF', () => {
  it.each(CASES)('$name', ({ bytes, startsWith }) => {
    const page = openPage(bytes());
    const line = page.state.layout.lines.find(
      (l) => l.text.startsWith(startsWith) && l.units.length > MIN_UNITS,
    );
    expect(line).toBeDefined();
    if (line === undefined) {
      return;
    }
    const op = breakAt(page.state, line.index, Math.floor(line.units.length / 2));
    const applied = applyLineEdits(page.original, [op], page.fonts, page.fallbacks);
    expect(applied.results[0]?.ok).toBe(true);

    // Every glyph is exactly where it should be: moved ones by their vector, others unchanged.
    const after = analysePage(applied.bytes, page.fonts);
    const moved = new Map(op.moves.flatMap((m) => m.glyphs.map((g) => [g, m.by] as const)));
    for (const glyph of page.state.text.glyphs) {
      const by = moved.get(glyph.index) ?? { x: 0, y: 0 };
      const now = after.text.glyphs[glyph.index];
      expect(now).toBeDefined();
      expect(Math.abs((now?.origin.x ?? 0) - glyph.origin.x - by.x)).toBeLessThan(TOLERANCE);
      expect(Math.abs((now?.origin.y ?? 0) - glyph.origin.y - by.y)).toBeLessThan(TOLERANCE);
    }

    // The end of the line is a line of its own, and it can be edited further.
    const firstMoved = op.moves[0]?.glyphs[0];
    const newLine = after.layout.lines.find((l) => l.units[0]?.glyph === firstMoved);
    expect(newLine).toBeDefined();
    const typed = applyLineEdits(
      applied.bytes,
      [{ line: newLine?.index ?? -1, from: 0, to: 0, text: 'X' }],
      page.fonts,
      page.fallbacks,
    );
    expect(typed.results[0]?.ok).toBe(true);
  });
});
