import type { Point } from '../geometry';
import type { PageGlyph, PageRule, PageText } from './interpreter';

export interface Vector {
  readonly x: number;
  readonly y: number;
}

export type Quad = readonly [Point, Point, Point, Point];
export type Script = 'baseline' | 'superscript' | 'subscript';

/** One editable position of a line: a glyph, or a space inferred from a gap between glyphs. */
export interface LineUnit {
  readonly kind: 'glyph' | 'space';
  /** Glyph index (PageText.glyphs) for glyph units. */
  readonly glyph: number | null;
  /** Unicode text; OBJECT_REPLACEMENT for an atomic glyph without known meaning. */
  readonly text: string;
  readonly atomic: boolean;
  readonly script: Script;
  /** Part of a stacked fraction (numerator over a bar, denominator under it), or null. */
  readonly fraction: { readonly id: number; readonly part: 'numerator' | 'denominator' } | null;
  /** Distance along the line (user space) where the unit starts and ends. */
  readonly start: number;
  readonly end: number;
  readonly quad: Quad;
}

export interface TextLine {
  readonly index: number;
  readonly units: readonly LineUnit[];
  /** Point on the main baseline from which `start`/`end` of the units are measured. */
  readonly origin: Point;
  /** Unit vectors along the line and up from its baseline (user space). */
  readonly along: Vector;
  readonly up: Vector;
  /**
   * Direction of the glyphs' vertical strokes: "up" tilted by a skew (slanted text). Frames,
   * caret and selection are drawn along it, so they lean with the text.
   */
  readonly side: Vector;
  /** Size of the main font of the line in user space (1 em). */
  readonly em: number;
  readonly quad: Quad;
  readonly text: string;
  /** All glyphs are invisible (render mode 3 or 7): an OCR layer over a picture. */
  readonly invisible: boolean;
  readonly block: number;
}

export interface TextBlock {
  readonly index: number;
  readonly lines: readonly number[];
  readonly quad: Quad;
}

export interface TextLayout {
  readonly lines: readonly TextLine[];
  readonly blocks: readonly TextBlock[];
}

/**
 * The line and block a glyph belonged to in the page as first read. Edits carry it along, so
 * text moved next to other text does not join it, and a line split by Enter stays in its block.
 */
export interface GlyphGroup {
  readonly line: number;
  readonly block: number;
}

/** Groups by glyph index. */
export type GlyphGroups = ReadonlyMap<number, GlyphGroup>;

/** The groups of a layout made without any (the page as first read). */
export function groupsOf(layout: TextLayout): Map<number, GlyphGroup> {
  const groups = new Map<number, GlyphGroup>();
  for (const line of layout.lines) {
    for (const unit of line.units) {
      if (unit.glyph !== null) {
        groups.set(unit.glyph, { line: line.index, block: line.block });
      }
    }
  }
  return groups;
}

/** Lines whose baselines are this close (user space) are ordered along the text. */
const LINE_ORDER_EPSILON = 0.5;

/** Shown (and edited) in place of a glyph whose meaning is unknown. */
export const OBJECT_REPLACEMENT = '￼';

const PARALLEL = 0.999;
/** Glyphs whose baseline is this far below/above the line's main baseline (ems) belong to it. */
const BAND_BELOW_EM = 0.8;
const BAND_ABOVE_EM = 1.0;
/** Glyphs further than this from the line (ems along the line) start a new line. */
const MAX_GAP_EM = 3;
/** A glyph next to the previous one (ems along) and raised/lowered at most this much chains to it. */
const CHAIN_STEP_EM = 0.6;
const CHAIN_GAP_EM = 0.5;
/** A gap of at least this many ems between glyphs reads as a space. */
export const SPACE_GAP_EM = 0.3;
/** Script detection: smaller than this fraction of the main size and raised/lowered by more than… */
const SCRIPT_SIZE = 0.85;
const SUPERSCRIPT_RISE_EM = 0.15;
const SUBSCRIPT_DROP_EM = 0.05;
/** Lines of a paragraph: baseline distance range (ems) and size tolerance. */
const BLOCK_MIN_LEADING = 0.9;
const BLOCK_MAX_LEADING = 2.0;
const BLOCK_SIZE_TOLERANCE = 0.2;
/** Height of a space unit's box (ems below and above the baseline). */
const SPACE_DESCENT_EM = 0.22;
const SPACE_ASCENT_EM = 0.75;
/** Text render modes 3 (invisible) and 7 (clip only) paint nothing. */
const INVISIBLE = 3;
const CLIP_ONLY = 7;
const INVISIBLE_MODES = new Set([INVISIBLE, CLIP_ONLY]);
const SIZE_EPSILON = 1e-6;
/** Fraction bars: at least this long (ems); glyphs this close to the bar (ems) count as touching. */
const FRACTION_MIN_EM = 0.3;
const RULE_TOLERANCE_EM = 0.05;

const dot = (a: Vector, b: Vector): number => a.x * b.x + a.y * b.y;
const sub = (a: Point, b: Point): Vector => ({ x: a.x - b.x, y: a.y - b.y });

function at(origin: Point, along: Vector, up: Vector, a: number, u: number): Point {
  return { x: origin.x + along.x * a + up.x * u, y: origin.y + along.y * a + up.y * u };
}

export function glyphAxes(glyph: PageGlyph): { along: Vector; up: Vector; em: number } {
  const [a, b, c, d] = glyph.matrix;
  const rawAlong = glyph.vertical ? { x: -c, y: -d } : { x: a, y: b };
  const rawUp = glyph.vertical ? { x: a, y: b } : { x: c, y: d };
  const alongLength = Math.hypot(rawAlong.x, rawAlong.y) || 1;
  const upLength = Math.hypot(rawUp.x, rawUp.y) || 1;
  // "Up" is perpendicular to the line (a skewed font still has an upright line box).
  const along = { x: rawAlong.x / alongLength, y: rawAlong.y / alongLength };
  const side = along.x * rawUp.y - along.y * rawUp.x >= 0 ? 1 : -1;
  return {
    along,
    up: { x: -along.y * side, y: along.x * side },
    em: Math.abs(along.x * rawUp.y - along.y * rawUp.x) || upLength,
  };
}

interface Draft {
  glyphs: PageGlyph[];
  anchor: PageGlyph;
  along: Vector;
  up: Vector;
  em: number;
  invisible: boolean;
  a0: number;
  a1: number;
  /** Original line and block of the draft's glyphs (unknown for new glyphs only). */
  group: GlyphGroup | undefined;
}

function extentAlong(glyph: PageGlyph, origin: Point, along: Vector): [number, number] {
  const values = glyph.quad.map((p) => dot(sub(p, origin), along));
  return [Math.min(...values), Math.max(...values)];
}

function fits(draft: Draft, glyph: PageGlyph): boolean {
  const axes = glyphAxes(glyph);
  if (dot(axes.along, draft.along) < PARALLEL) {
    return false;
  }
  if (INVISIBLE_MODES.has(glyph.renderMode) !== draft.invisible) {
    return false;
  }
  const em = Math.max(draft.em, axes.em);
  const [a0, a1] = extentAlong(glyph, draft.anchor.origin, draft.along);
  const offset = dot(sub(glyph.origin, draft.anchor.origin), draft.up);
  if (offset >= -BAND_BELOW_EM * em && offset <= BAND_ABOVE_EM * em) {
    return a0 <= draft.a1 + MAX_GAP_EM * em && a1 >= draft.a0 - MAX_GAP_EM * em;
  }
  // A script of the previous glyph (e.g. the exponent in a numerator) chains to it.
  const last = draft.glyphs[draft.glyphs.length - 1];
  if (last === undefined) {
    return false;
  }
  const lastEm = glyphAxes(last).em;
  const step = dot(sub(glyph.origin, last.origin), draft.up);
  const [, lastEnd] = extentAlong(last, draft.anchor.origin, draft.along);
  return (
    Math.abs(step) <= CHAIN_STEP_EM * lastEm && Math.abs(a0 - lastEnd) <= CHAIN_GAP_EM * lastEm
  );
}

/**
 * Box from a0 to a1 along the line and from u0 to u1 above the baseline (perpendicular
 * distances); its sides follow `side` (slanted for skewed text).
 */
function quadOf(
  origin: Point,
  along: Vector,
  side: Vector,
  up: Vector,
  a0: number,
  a1: number,
  u0: number,
  u1: number,
): Quad {
  const k = 1 / (dot(side, up) || 1);
  return [
    at(origin, along, side, a0, u0 * k),
    at(origin, along, side, a1, u0 * k),
    at(origin, along, side, a1, u1 * k),
    at(origin, along, side, a0, u1 * k),
  ];
}

/** Unit vector of a glyph's vertical axis, pointing to the same side as `up`. */
export function glyphSide(glyph: PageGlyph, up: Vector): Vector {
  const [a, b, c, d] = glyph.matrix;
  const raw = glyph.vertical ? { x: a, y: b } : { x: c, y: d };
  const length = Math.hypot(raw.x, raw.y) || 1;
  const side = { x: raw.x / length, y: raw.y / length };
  return dot(side, up) < 0 ? { x: -side.x, y: -side.y } : side;
}

function scriptOf(glyph: PageGlyph, origin: Point, up: Vector, em: number): Script {
  const size = glyphAxes(glyph).em;
  if (size >= SCRIPT_SIZE * em) {
    return 'baseline';
  }
  const offset = dot(sub(glyph.origin, origin), up);
  if (offset > SUPERSCRIPT_RISE_EM * em) {
    return 'superscript';
  }
  return offset < -SUBSCRIPT_DROP_EM * em ? 'subscript' : 'baseline';
}

interface FractionPart {
  readonly id: number;
  readonly part: 'numerator' | 'denominator';
}

/** Glyphs above and below bars of the line that have text on both sides (stacked fractions). */
function fractionParts(
  glyphs: readonly PageGlyph[],
  rules: readonly PageRule[],
  base: Point,
  along: Vector,
  up: Vector,
  em: number,
): Map<number, FractionPart> {
  const parts = new Map<number, FractionPart>();
  rules.forEach((rule, id) => {
    const direction = sub(rule.to, rule.from);
    const length = Math.hypot(direction.x, direction.y);
    if (length < FRACTION_MIN_EM * em || Math.abs(dot(direction, along)) / length < PARALLEL) {
      return;
    }
    const ends = [rule.from, rule.to].map((p) => dot(sub(p, base), along));
    const a0 = Math.min(...ends);
    const a1 = Math.max(...ends);
    const level = (dot(sub(rule.from, base), up) + dot(sub(rule.to, base), up)) / 2;
    if (level < -BAND_BELOW_EM * em || level > BAND_ABOVE_EM * em) {
      return;
    }
    const above: number[] = [];
    const below: number[] = [];
    for (const glyph of glyphs) {
      const us = glyph.quad.map((p) => dot(sub(p, base), up));
      const as = glyph.quad.map((p) => dot(sub(p, base), along));
      const middle = (Math.min(...as) + Math.max(...as)) / 2;
      if (middle < a0 || middle > a1) {
        continue;
      }
      if (glyph.unicode === '√') {
        return;
      }
      if (Math.min(...us) >= level - RULE_TOLERANCE_EM * em) {
        above.push(glyph.index);
      } else if (Math.max(...us) <= level + RULE_TOLERANCE_EM * em) {
        below.push(glyph.index);
      }
    }
    if (above.length > 0 && below.length > 0) {
      above.forEach((g) => parts.set(g, { id, part: 'numerator' }));
      below.forEach((g) => parts.set(g, { id, part: 'denominator' }));
    }
  });
  return parts;
}

function buildLine(draft: Draft, index: number, rules: readonly PageRule[]): TextLine {
  // The main baseline is the one of the largest glyph.
  const anchor = draft.glyphs.reduce((best, g) =>
    glyphAxes(g).em > glyphAxes(best).em + SIZE_EPSILON ? g : best,
  );
  const { along, up } = draft;
  const em = glyphAxes(anchor).em;
  const side = glyphSide(anchor, up);
  const base = anchor.origin;
  // Units span from the glyph origin to its advance (not its box: a slanted or large glyph's
  // box would hide the gaps between words).
  const measured = draft.glyphs.map((glyph) => {
    const originAlong = dot(sub(glyph.origin, base), along);
    const advance = Math.max(0, dot(glyph.advance, along));
    return { glyph, start: originAlong, end: originAlong + advance };
  });
  const fractions = fractionParts(draft.glyphs, rules, base, along, up, em);
  // Reading order: the order of the stream, unless text on the main baseline goes backwards.
  const mainLevel = measured.filter(
    (m) => Math.abs(dot(sub(m.glyph.origin, base), up)) < SUPERSCRIPT_RISE_EM * em,
  );
  const monotonic = mainLevel.every(
    (m, i) => i === 0 || m.start >= (mainLevel[i - 1]?.start ?? 0) - em,
  );
  const ordered = monotonic ? measured : [...measured].sort((a, b) => a.start - b.start);
  const lineStart = Math.min(...ordered.map((m) => m.start));
  const origin = at(base, along, up, lineStart, 0);
  const units: LineUnit[] = [];
  let previousEnd: number | null = null;
  for (const m of ordered) {
    const start = m.start - lineStart;
    const end = m.end - lineStart;
    if (
      previousEnd !== null &&
      start - previousEnd >= SPACE_GAP_EM * em &&
      units.at(-1)?.text !== ' ' &&
      m.glyph.unicode !== ' '
    ) {
      units.push({
        kind: 'space',
        glyph: null,
        text: ' ',
        atomic: false,
        script: 'baseline',
        fraction: null,
        start: previousEnd,
        end: start,
        quad: quadOf(
          origin,
          along,
          side,
          up,
          previousEnd,
          start,
          -SPACE_DESCENT_EM * em,
          SPACE_ASCENT_EM * em,
        ),
      });
    }
    const unicode = m.glyph.unicode;
    units.push({
      kind: 'glyph',
      glyph: m.glyph.index,
      text: unicode === null || unicode === '' ? OBJECT_REPLACEMENT : unicode,
      atomic: unicode === null || unicode === '',
      script: fractions.has(m.glyph.index) ? 'baseline' : scriptOf(m.glyph, base, up, em),
      fraction: fractions.get(m.glyph.index) ?? null,
      start,
      end,
      quad: m.glyph.quad,
    });
    previousEnd = previousEnd === null ? end : Math.max(previousEnd, end);
  }
  const us = draft.glyphs.flatMap((g) => g.quad.map((p) => dot(sub(p, base), up)));
  const a1 = Math.max(...units.map((u) => u.end));
  return {
    index,
    units,
    origin,
    along,
    up,
    side,
    em,
    quad: quadOf(
      origin,
      along,
      side,
      up,
      0,
      a1,
      Math.min(...us, -SPACE_DESCENT_EM * em),
      Math.max(...us, SPACE_ASCENT_EM * em),
    ),
    text: units.map((u) => u.text).join(''),
    invisible: draft.invisible,
    block: -1,
  };
}

function blockOfLines(
  lines: readonly TextLine[],
  members: readonly number[],
  index: number,
): TextBlock | null {
  const found = members.map((i) => lines[i]).filter((l): l is TextLine => l !== undefined);
  const first = found[0];
  if (first === undefined) {
    return null;
  }
  const points = found.flatMap((l) => [...l.quad]);
  const as = points.map((p) => dot(sub(p, first.origin), first.along));
  const us = points.map((p) => dot(sub(p, first.origin), first.up));
  return {
    index,
    lines: [...members],
    quad: quadOf(
      first.origin,
      first.along,
      first.side,
      first.up,
      Math.min(...as),
      Math.max(...as),
      Math.min(...us),
      Math.max(...us),
    ),
  };
}

function withBlocks(
  lines: readonly TextLine[],
  blocks: TextBlock[],
): { lines: TextLine[]; blocks: TextBlock[] } {
  const blockOf = new Map<number, number>();
  for (const block of blocks) {
    for (const line of block.lines) {
      blockOf.set(line, block.index);
    }
  }
  return { lines: lines.map((l) => ({ ...l, block: blockOf.get(l.index) ?? -1 })), blocks };
}

/**
 * Blocks kept as they were when the page was first read: lines of the same original block stay
 * together wherever they are now, lines of different blocks never join. Lines of a block are
 * ordered top to bottom (then along the text).
 */
function keepBlocks(
  lines: readonly TextLine[],
  owners: readonly (number | undefined)[],
): { lines: TextLine[]; blocks: TextBlock[] } {
  const byOwner = new Map<string, number[]>();
  lines.forEach((line, i) => {
    const owner = owners[i];
    const key = owner === undefined ? `new:${line.index}` : `block:${owner}`;
    byOwner.set(key, [...(byOwner.get(key) ?? []), line.index]);
  });
  const blocks: TextBlock[] = [];
  for (const members of byOwner.values()) {
    const reference = lines[members[0] ?? -1];
    if (reference === undefined) {
      continue;
    }
    const height = (l: TextLine): number => dot(sub(l.origin, reference.origin), reference.up);
    const along = (l: TextLine): number => dot(sub(l.origin, reference.origin), reference.along);
    const ordered = [...members].sort((a, b) => {
      const la = lines[a];
      const lb = lines[b];
      if (la === undefined || lb === undefined) {
        return 0;
      }
      const dh = height(lb) - height(la);
      return Math.abs(dh) > LINE_ORDER_EPSILON ? dh : along(la) - along(lb);
    });
    const block = blockOfLines(lines, ordered, blocks.length);
    if (block !== null) {
      blocks.push(block);
    }
  }
  return withBlocks(lines, blocks);
}

function groupBlocks(lines: TextLine[]): { lines: TextLine[]; blocks: TextBlock[] } {
  const blocks: TextBlock[] = [];
  const result: TextLine[] = [];
  let current: number[] = [];
  const flush = (): void => {
    if (current.length === 0) {
      return;
    }
    const block = blockOfLines(lines, current, blocks.length);
    if (block !== null) {
      blocks.push(block);
    }
    current = [];
  };
  lines.forEach((line, i) => {
    const previous = current.length > 0 ? lines[current[current.length - 1] ?? -1] : undefined;
    let joins = false;
    if (previous !== undefined && !line.invisible && !previous.invisible) {
      const parallel = dot(previous.along, line.along) >= PARALLEL;
      const drop = -dot(sub(line.origin, previous.origin), previous.up);
      const sizes = Math.abs(line.em - previous.em) <= BLOCK_SIZE_TOLERANCE * previous.em;
      const pa = previous.quad.map((p) => dot(sub(p, previous.origin), previous.along));
      const la = line.quad.map((p) => dot(sub(p, previous.origin), previous.along));
      const overlap =
        Math.min(Math.max(...pa), Math.max(...la)) > Math.max(Math.min(...pa), Math.min(...la));
      joins =
        parallel &&
        sizes &&
        overlap &&
        drop >= BLOCK_MIN_LEADING * previous.em &&
        drop <= BLOCK_MAX_LEADING * previous.em;
    }
    if (!joins) {
      flush();
    }
    current.push(i);
    result.push(line);
  });
  flush();
  return withBlocks(result, blocks);
}

/**
 * Lines (in one direction each, with superscripts, subscripts and stacked fractions on the same
 * line), inferred spaces and paragraphs of a page.
 */
export function layoutText(text: PageText, groups?: GlyphGroups): TextLayout {
  const drafts: Draft[] = [];
  for (const glyph of text.glyphs) {
    const group = groups?.get(glyph.index);
    // Glyphs of different original lines never share a line, however close they are now.
    const target = [...drafts]
      .reverse()
      .find(
        (d) =>
          (group === undefined || d.group === undefined || d.group.line === group.line) &&
          fits(d, glyph),
      );
    if (target !== undefined) {
      target.group ??= group;
      target.glyphs.push(glyph);
      const [a0, a1] = extentAlong(glyph, target.anchor.origin, target.along);
      target.a0 = Math.min(target.a0, a0);
      target.a1 = Math.max(target.a1, a1);
      const axes = glyphAxes(glyph);
      if (axes.em > target.em) {
        target.em = axes.em;
      }
      continue;
    }
    const axes = glyphAxes(glyph);
    const [a0, a1] = extentAlong(glyph, glyph.origin, axes.along);
    drafts.push({
      glyphs: [glyph],
      anchor: glyph,
      along: axes.along,
      up: axes.up,
      em: axes.em,
      invisible: INVISIBLE_MODES.has(glyph.renderMode),
      a0,
      a1,
      group,
    });
  }
  const lines = drafts.map((draft, i) => buildLine(draft, i, text.rules));
  return groups === undefined
    ? groupBlocks(lines)
    : keepBlocks(
        lines,
        drafts.map((d) => d.group?.block),
      );
}

const SUPERSCRIPTS: Readonly<Record<string, string>> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '−': '⁻',
  '-': '⁻',
  '=': '⁼',
  '(': '⁽',
  ')': '⁾',
  n: 'ⁿ',
  i: 'ⁱ',
};
const SUBSCRIPTS: Readonly<Record<string, string>> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '+': '₊',
  '−': '₋',
  '-': '₋',
  '=': '₌',
  '(': '₍',
  ')': '₎',
  a: 'ₐ',
  e: 'ₑ',
  o: 'ₒ',
  x: 'ₓ',
  h: 'ₕ',
  k: 'ₖ',
  l: 'ₗ',
  m: 'ₘ',
  n: 'ₙ',
  p: 'ₚ',
  s: 'ₛ',
  t: 'ₜ',
  j: 'ⱼ',
};
const ROOTS: Readonly<Record<string, string>> = { '3': '∛', '4': '∜' };

/**
 * Plain Unicode of units [from, to) of a line, as it is copied: superscripts and subscripts use
 * Unicode script characters where they exist (b², x₁,₂), an index before √ makes ∛ or ∜, atomic
 * glyphs are left out.
 */
export function unitsToText(
  units: readonly (Pick<LineUnit, 'text' | 'atomic' | 'script'> & {
    readonly fraction?: LineUnit['fraction'];
  })[],
): string {
  const plain = (list: typeof units): string => {
    let text = '';
    list.forEach((unit, i) => {
      if (unit.atomic) {
        return;
      }
      const next = list[i + 1];
      if (unit.script === 'superscript' && next?.text === '√' && ROOTS[unit.text] !== undefined) {
        return;
      }
      if (unit.text === '√') {
        const previous = list[i - 1];
        text += previous?.script === 'superscript' ? (ROOTS[previous.text] ?? '√') : '√';
        return;
      }
      const table =
        unit.script === 'superscript'
          ? SUPERSCRIPTS
          : unit.script === 'subscript'
            ? SUBSCRIPTS
            : null;
      text += table === null ? unit.text : Array.from(unit.text, (c) => table[c] ?? c).join('');
    });
    return text;
  };
  const group = (text: string): string =>
    Array.from(text.trim()).length > 1 ? `(${text.trim()})` : text.trim();
  let text = '';
  let i = 0;
  while (i < units.length) {
    const fraction = units[i]?.fraction ?? null;
    if (fraction === null) {
      let j = i;
      while (j < units.length && (units[j]?.fraction ?? null) === null) {
        j++;
      }
      text += plain(units.slice(i, j));
      i = j;
      continue;
    }
    // A stacked fraction is copied as (numerator)/(denominator).
    let j = i;
    while (j < units.length && units[j]?.fraction?.id === fraction.id) {
      j++;
    }
    const members = units.slice(i, j);
    const numerator = plain(members.filter((u) => u.fraction?.part === 'numerator'));
    const denominator = plain(members.filter((u) => u.fraction?.part === 'denominator'));
    text += `${group(numerator)}/${group(denominator)}`;
    i = j;
  }
  return text;
}
