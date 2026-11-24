import { describe, expect, it } from 'vitest';
import type { PageState, TextTransform } from '../../src/domain/pdf-text';
import { analysePage, applyLineEdits } from '../../src/domain/pdf-text';
import { samplePdf, TABLE, tablePdf } from '../fixtures/pdfFactory';
import { QPDF_AVAILABLE, qpdfCheck } from './qpdf';
import type { Box, Raster } from './rendering';
import { inBox, pageText, render, RENDER_SCALE, saveWith, WHITE_PIXEL } from './rendering';
import { allFonts, openPage } from './textEditing';

/** Margin (points) around the glyph boxes of a line: antialiasing and overhanging ink. */
const INK_MARGIN = 1.5;

function move(state: PageState, lines: readonly number[], dx: number, dy: number): TextTransform {
  const glyphs = lines.flatMap(
    (l) => state.layout.lines[l]?.units.find((u) => u.glyph !== null)?.glyph ?? [],
  );
  return { kind: 'transform', glyphs, matrix: [1, 0, 0, 1, dx, dy] };
}

/** Box of the glyphs of the lines and of the rules drawn with them. */
function inkBox(state: PageState, lines: readonly number[], rules: readonly number[]): Box {
  const points = [
    ...lines.flatMap((l) => state.layout.lines[l]?.units.flatMap((u) => [...u.quad]) ?? []),
    ...rules.flatMap((r) => {
      const rule = state.text.rules[r];
      return rule === undefined ? [] : [rule.from, rule.to];
    }),
  ];
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    x0: Math.min(...xs) - INK_MARGIN,
    y0: Math.min(...ys) - INK_MARGIN,
    x1: Math.max(...xs) + INK_MARGIN,
    y1: Math.max(...ys) + INK_MARGIN,
  };
}

const shifted = (box: Box, dx: number, dy: number): Box => ({
  x0: box.x0 + dx,
  x1: box.x1 + dx,
  y0: box.y0 + dy,
  y1: box.y1 + dy,
});

/** Counts pixels that differ from what `expected` says they should be. */
function compare(
  after: Raster,
  expected: (x: number, y: number) => number,
): { wrong: number; first: string } {
  let wrong = 0;
  let first = '';
  for (let y = 0; y < after.height; y++) {
    for (let x = 0; x < after.width; x++) {
      if (after.at(x, y) !== expected(x, y)) {
        wrong++;
        if (first === '') {
          first = `${(x / RENDER_SCALE).toFixed(1)},${(after.pageHeight - y / RENDER_SCALE).toFixed(1)}`;
        }
      }
    }
  }
  return { wrong, first };
}

function operatorCounts(state: PageState): Map<string, number> {
  const counts = new Map<string, number>();
  for (const op of state.content.operations) {
    counts.set(op.operator, (counts.get(op.operator) ?? 0) + 1);
  }
  return counts;
}

const PAINTING = ['re', 'f', 'F', 'f*', 'S', 's', 'B', 'b', 'Do', 'sh', 'm', 'l', 'c'];

interface MoveCase {
  readonly name: string;
  readonly bytes: () => Uint8Array;
  readonly lines: (state: PageState) => number[];
  readonly dx: number;
  readonly dy: number;
  /** Rules expected to move with the text (fraction and root bars). */
  readonly rules: number;
  /** What the old place shows afterwards: white paper, or this document's rendering there. */
  readonly background?: () => Uint8Array;
}

const lineWith = (text: string) => (state: PageState) => {
  const line = state.layout.lines.find((l) => l.text.startsWith(text));
  if (line === undefined) {
    throw new Error(`no line "${text}"`);
  }
  return [line.index];
};

const CASES: MoveCase[] = [
  {
    name: 'linia arkusza o (50, 30)',
    bytes: samplePdf,
    lines: lineWith('Miejsce na obliczenia'),
    dx: 50,
    dy: 30,
    rules: 0,
  },
  {
    name: 'wzór z pierwiastkami o (50, 30)',
    bytes: samplePdf,
    lines: lineWith('A. 3√52'),
    dx: 50,
    dy: 30,
    rules: 2,
  },
  {
    name: 'wzór z ułamkiem',
    bytes: samplePdf,
    lines: lineWith('∆=b2'),
    dx: 40,
    dy: -12,
    rules: 1,
  },
  {
    name: 'nagłówek tabeli',
    bytes: () => tablePdf(true),
    lines: (state) => TABLE.header.map((h) => lineWith(h)(state)[0] ?? -1),
    dx: 50,
    dy: 30,
    rules: 0,
    background: () => tablePdf(false),
  },
];

describe('przesuwanie tekstu PDF (zmiana pozycjonowania glifów)', () => {
  describe.each(CASES)('$name', (c) => {
    const page = openPage(c.bytes());
    const lines = c.lines(page.state);
    const applied = applyLineEdits(
      page.original,
      [move(page.state, lines, c.dx, c.dy)],
      page.fonts,
      page.fallbacks,
    );
    const result = applied.results[0];
    const after = analysePage(applied.bytes, allFonts(page));
    const saved = saveWith(c.bytes(), applied.bytes);

    it('przesuwa glify linii, inne zostają na miejscu', () => {
      expect(result?.ok, result?.ok === false ? result.detail : '').toBe(true);
      const moved = new Set(
        lines.flatMap((l) => page.state.layout.lines[l]?.units.map((u) => u.glyph) ?? []),
      );
      expect(after.text.glyphs.length).toBe(page.state.text.glyphs.length);
      page.state.text.glyphs.forEach((glyph, i) => {
        const now = after.text.glyphs[i];
        const [dx, dy] = moved.has(i) ? [c.dx, c.dy] : [0, 0];
        expect(now?.unicode).toBe(glyph.unicode);
        expect(now?.origin.x).toBeCloseTo(glyph.origin.x + dx, 2);
        expect(now?.origin.y).toBeCloseTo(glyph.origin.y + dy, 2);
      });
    });

    it('kreski ułamka i pierwiastka jadą z tekstem, inne linie nie', () => {
      const movedRules = page.state.text.rules.filter((rule, i) => {
        const now = after.text.rules[i];
        return (
          now !== undefined &&
          Math.abs(now.from.x - rule.from.x - c.dx) < 0.01 &&
          Math.abs(now.from.y - rule.from.y - c.dy) < 0.01
        );
      });
      const still = page.state.text.rules.filter((rule, i) => {
        const now = after.text.rules[i];
        return (
          now !== undefined &&
          Math.abs(now.from.x - rule.from.x) < 0.01 &&
          Math.abs(now.from.y - rule.from.y) < 0.01 &&
          Math.abs(now.to.x - rule.to.x) < 0.01
        );
      });
      expect(after.text.rules.length).toBe(page.state.text.rules.length);
      expect(movedRules.length).toBe(c.rules);
      expect(still.length).toBe(page.state.text.rules.length - c.rules);
    });

    it('nie dodaje prostokątów ani innego rysowania (stare miejsce nie jest zakrywane)', () => {
      const before = operatorCounts(page.state);
      const now = operatorCounts(after);
      for (const operator of PAINTING) {
        expect(now.get(operator) ?? 0, operator).toBe(before.get(operator) ?? 0);
      }
    });

    it('stare miejsce puste, nowe = przesunięty oryginał, reszta strony bez zmian', () => {
      const ruleIndices = page.state.text.rules
        .map((_r, i) => i)
        .filter((i) => {
          const now = after.text.rules[i];
          const rule = page.state.text.rules[i];
          return (
            rule !== undefined &&
            now !== undefined &&
            Math.abs(now.from.x - rule.from.x - c.dx) < 0.01
          );
        });
      const oldBox = inkBox(page.state, lines, ruleIndices);
      const newBox = shifted(oldBox, c.dx, c.dy);
      const original = render(c.bytes());
      const moved = render(saved);
      const background = c.background === undefined ? null : render(c.background());
      const sx = c.dx * RENDER_SCALE;
      const sy = -c.dy * RENDER_SCALE;
      const outside = compare(moved, (x, y) => {
        if (inBox(newBox, moved, x, y)) {
          return moved.at(x, y);
        }
        if (inBox(oldBox, moved, x, y)) {
          return background === null ? WHITE_PIXEL : background.at(x, y);
        }
        return original.at(x, y);
      });
      expect(outside.wrong, `first wrong pixel at ${outside.first}`).toBe(0);
      if (background !== null) {
        // The moved text was drawn on the gray header; now it is on white paper, so its
        // antialiased pixels differ. Its glyph positions are checked above.
        return;
      }
      // The new place shows exactly the shifted original where the page was blank there.
      const inside = compare(moved, (x, y) =>
        inBox(newBox, moved, x, y) &&
        inBox(oldBox, moved, x - sx, y - sy) &&
        original.at(x, y) === WHITE_PIXEL
          ? original.at(x - sx, y - sy)
          : moved.at(x, y),
      );
      expect(inside.wrong, `first wrong pixel at ${inside.first}`).toBe(0);
    });

    it('tekst da się wyodrębnić, qpdf bez błędów', () => {
      const sorted = (bytes: Uint8Array): string =>
        Array.from(pageText(bytes).replace(/\s/g, '')).sort().join('');
      // Same characters on the page, and the start of each moved line reads as before.
      expect(sorted(saved)).toBe(sorted(c.bytes()));
      const text = pageText(saved).replace(/\s/g, '');
      for (const l of lines) {
        const units = page.state.layout.lines[l]?.units ?? [];
        const end = units.findIndex((u) => u.script !== 'baseline' || u.fraction !== null);
        const plain = units
          .slice(0, end < 0 ? units.length : end)
          .map((u) => u.text)
          .join('')
          .replace(/\s/g, '');
        expect(text).toContain(plain);
      }
      if (QPDF_AVAILABLE) {
        expect(qpdfCheck(saved).status).toBe(0);
      }
    });

    it('cofnięcie (brak operacji) daje identyczny plik', () => {
      const undone = applyLineEdits(page.original, [], page.fonts, page.fallbacks);
      expect(Buffer.from(undone.bytes).equals(Buffer.from(page.original))).toBe(true);
    });
  });
});
