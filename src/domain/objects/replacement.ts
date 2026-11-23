import type { Rect } from '../geometry';
import type { HexColor, TextAlign } from './types';

/** A line of text found in the PDF that the user can edit (display space). */
export interface EditableLine {
  readonly text: string;
  readonly bbox: Rect;
  /** X where the first character starts and Y of the baseline. */
  readonly origin: { readonly x: number; readonly y: number };
  readonly fontName: string;
  readonly fontSize: number;
  readonly color: HexColor;
  readonly serif: boolean;
  readonly monospace: boolean;
  readonly bold: boolean;
  readonly italic: boolean;
  /**
   * The line mixes fonts, sizes or baselines (e.g. a formula with indices). The new text has a
   * single style, so the user is told that such details may need fixing.
   */
  readonly mixed: boolean;
}

export interface EditableBlock {
  readonly lines: readonly EditableLine[];
  readonly bbox: Rect;
}

const HYPHENS = /[-­]$/;
const LOWERCASE_START = /^\p{Ll}/u;

/** Joins the lines of a paragraph, undoing hyphenation ("przy-" + "kład" → "przykład"). */
export function joinParagraph(lines: readonly string[]): string {
  return lines
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .reduce((text, line) => {
      if (text === '') {
        return line;
      }
      if (HYPHENS.test(text) && LOWERCASE_START.test(line)) {
        return text.replace(HYPHENS, '') + line;
      }
      return `${text} ${line}`;
    }, '');
}

/** Lines ending this close (in points) to the block's right edge count as justified. */
const JUSTIFY_TOLERANCE = 2;
const MIN_LINES_FOR_JUSTIFY = 2;

/** Guesses the alignment of a paragraph from where its lines start and end. */
export function guessAlignment(block: EditableBlock): TextAlign {
  const { lines, bbox } = block;
  const right = bbox.x + bbox.width;
  if (lines.length < MIN_LINES_FOR_JUSTIFY) {
    return 'left';
  }
  const fullLines = lines.slice(0, -1);
  const justified = fullLines.every((l) => right - (l.bbox.x + l.bbox.width) <= JUSTIFY_TOLERANCE);
  return justified ? 'justify' : 'left';
}

/** Median distance between consecutive baselines (or null for a single line). */
export function baselineGap(lines: readonly EditableLine[]): number | null {
  const gaps = lines
    .slice(1)
    .map((line, i) => line.origin.y - (lines[i]?.origin.y ?? line.origin.y));
  if (gaps.length === 0) {
    return null;
  }
  const sorted = [...gaps].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? null;
}

const CHANNELS = 3;
const QUANTUM = 8;
const HEX_RADIX = 16;
const HEX_DIGITS = 2;
const CHANNEL_MAX = 255;

/** Most common colour among RGB(A) samples, e.g. the paper behind a line of text. */
export function dominantColor(samples: readonly (readonly number[])[]): HexColor {
  // Similar colours are counted together; the result is their average.
  const buckets = new Map<string, { count: number; sums: number[] }>();
  for (const sample of samples) {
    const rgb = sample.slice(0, CHANNELS);
    const key = rgb.map((c) => Math.round(c / QUANTUM)).join(',');
    const bucket = buckets.get(key) ?? { count: 0, sums: [0, 0, 0] };
    bucket.count += 1;
    bucket.sums = bucket.sums.map((sum, i) => sum + (rgb[i] ?? 0));
    buckets.set(key, bucket);
  }
  let best: { count: number; sums: number[] } = {
    count: 1,
    sums: [CHANNEL_MAX, CHANNEL_MAX, CHANNEL_MAX],
  };
  let bestCount = 0;
  for (const bucket of buckets.values()) {
    if (bucket.count > bestCount) {
      best = bucket;
      bestCount = bucket.count;
    }
  }
  const average = best.sums.map((sum) => Math.min(CHANNEL_MAX, Math.round(sum / best.count)));
  return `#${average.map((c) => c.toString(HEX_RADIX).padStart(HEX_DIGITS, '0')).join('')}`;
}

/** Characters a reused PDF font must contain: printable ASCII and Polish letters. */
export const REQUIRED_CHARACTERS =
  ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~ąćęłńóśźżĄĆĘŁŃÓŚŹŻ';

/**
 * Removal areas are shrunk vertically by this fraction of the line height on each side, so that
 * accents and descenders of neighbouring lines are not touched.
 */
export const REMOVAL_INSET = 0.15;

/** Covers are this much (points) larger than the line they hide, so no antialiased edge shows. */
export const COVER_PADDING = 0.5;

export function padRect(rect: Rect, padding: number): Rect {
  return {
    x: rect.x - padding,
    y: rect.y - padding,
    width: rect.width + 2 * padding,
    height: rect.height + 2 * padding,
  };
}
