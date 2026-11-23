import { describe, expect, it } from 'vitest';
import type { EditableLine } from './replacement';
import { baselineGap, dominantColor, guessAlignment, joinParagraph } from './replacement';

function line(x: number, width: number, baseline: number, text = 'tekst'): EditableLine {
  return {
    text,
    bbox: { x, y: baseline - 10, width, height: 12 },
    origin: { x, y: baseline },
    fontName: 'LMRoman10-Regular',
    fontSize: 10.9,
    color: '#000000',
    serif: true,
    monospace: false,
    bold: false,
    italic: false,
    mixed: false,
  };
}

describe('editing existing text', () => {
  it('joins paragraph lines and undoes hyphenation', () => {
    expect(joinParagraph(['Rozwiązania za-', 'pisz czytelnie', ' w miejscu '])).toBe(
      'Rozwiązania zapisz czytelnie w miejscu',
    );
    expect(joinParagraph(['Rok 2020-', '2026'])).toBe('Rok 2020- 2026');
  });

  it('recognises justified paragraphs', () => {
    const justified = {
      lines: [line(60, 400, 100), line(60, 400, 114), line(60, 120, 128)],
      bbox: { x: 60, y: 90, width: 400, height: 40 },
    };
    expect(guessAlignment(justified)).toBe('justify');
    const ragged = {
      lines: [line(60, 300, 100), line(60, 400, 114), line(60, 120, 128)],
      bbox: { x: 60, y: 90, width: 400, height: 40 },
    };
    expect(guessAlignment(ragged)).toBe('left');
    expect(
      guessAlignment({ lines: [line(60, 50, 100)], bbox: { x: 60, y: 90, width: 50, height: 12 } }),
    ).toBe('left');
  });

  it('measures line spacing', () => {
    expect(baselineGap([line(0, 1, 100), line(0, 1, 113.5), line(0, 1, 127)])).toBeCloseTo(13.5);
    expect(baselineGap([line(0, 1, 100)])).toBeNull();
  });

  it('finds the paper colour behind text', () => {
    const paper = Array.from({ length: 20 }, () => [252, 250, 245, 255]);
    const ink = Array.from({ length: 5 }, () => [0, 0, 0, 255]);
    expect(dominantColor([...paper, ...ink])).toBe('#fcfaf5');
    expect(dominantColor([])).toBe('#ffffff');
  });
});
