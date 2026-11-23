import type { Matrix, Point } from '../geometry';
import { multiply } from '../geometry';
import type { Operand, Operation, ParsedContent, Patch } from '../pdf-content';
import { applyPatches, asciiBytes, encodeString, formatNumber, parseContent } from '../pdf-content';
import type { PdfFontData } from './font';
import { codeBytes, codeFor, glyphWidth, SPACE_CODE } from './font';
import type { FontLookup, PageGlyph, PageRule, PageText } from './interpreter';
import { interpretText } from './interpreter';

/** Replace the glyphs [start, end) (indices in PageText.glyphs) with `text`. */
export interface GlyphEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export type EditResult =
  | {
      readonly ok: true;
      readonly bytes: Uint8Array;
      readonly patches: readonly Patch[];
      /** Width change of the edited fragment along the line (user space units). */
      readonly widthChange: number;
      readonly shiftedGlyphs: number;
      readonly adjustedRules: number;
    }
  | {
      readonly ok: false;
      readonly reason: 'missing-glyphs' | 'unsupported' | 'not-converged';
      /** Characters the original font cannot show (they need the substitute font). */
      readonly missing: string;
      readonly detail?: string;
    };

const THOUSAND = 1000;
/** Positions closer than this (points) count as equal. */
const EPSILON = 0.005;
/** A gap wider than this many ems ends the segment that moves with the edit. */
const SEGMENT_GAP_EM = 1;
/** Band around the edited baseline (ems below and above) where glyphs belong to the same line. */
const BAND_BELOW_EM = 0.6;
const BAND_ABOVE_EM = 1.3;
/** A rule is a root bar or fraction bar of a glyph when it is at most this far (ems) from it. */
const RULE_DISTANCE_EM = 0.7;
const PARALLEL = 0.999;
const MAX_FIX_ITERATIONS = 64;

interface Vector {
  readonly x: number;
  readonly y: number;
}

const dot = (a: Vector, b: Vector): number => a.x * b.x + a.y * b.y;
const sub = (a: Point, b: Point): Vector => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: Point, b: Vector): Point => ({ x: a.x + b.x, y: a.y + b.y });
const scaleVector = (a: Vector, k: number): Vector => ({ x: a.x * k, y: a.y * k });
const length = (a: Vector): number => Math.hypot(a.x, a.y);

/** Linear part of a matrix applied to a vector, and its inverse. */
function linear(m: Matrix, v: Vector): Vector {
  const [a, b, c, d] = m;
  return { x: a * v.x + c * v.y, y: b * v.x + d * v.y };
}

function inverseLinear(m: Matrix, v: Vector): Vector {
  const [a, b, c, d] = m;
  const det = a * d - b * c;
  return { x: (d * v.x - c * v.y) / det, y: (-b * v.x + a * v.y) / det };
}

/** Unit vector along the line of a glyph and the perpendicular pointing "up" from its baseline. */
function axes(glyph: PageGlyph): { along: Vector; up: Vector; em: number } {
  const base = glyph.vertical ? { x: 0, y: -1 } : { x: 1, y: 0 };
  const along = linear(glyph.matrix, base);
  const up = linear(glyph.matrix, glyph.vertical ? { x: 1, y: 0 } : { x: 0, y: 1 });
  const alongLength = length(along) || 1;
  const upLength = length(up) || 1;
  return {
    along: scaleVector(along, 1 / alongLength),
    up: scaleVector(up, 1 / upLength),
    em: upLength,
  };
}

function textStep(font: PdfFontData, code: number, glyph: PageGlyph): number {
  const fa = font.fontMatrix[0];
  const spacing = glyph.charSpacing + (code === SPACE_CODE ? glyph.wordSpacing : 0);
  return (glyphWidth(font, code) * fa * glyph.fontSize + spacing) * glyph.horizontalScale;
}

interface Modifications {
  /** New bytes of string elements, by "operation:element". */
  readonly strings: Map<string, Uint8Array>;
  /** TJ units added right before a glyph (original glyph index). */
  readonly kerns: Map<number, number>;
  /** Additions to the operands of Td / TD / Tm (by operation index). */
  readonly moves: Map<number, Vector>;
  /** Additions to numeric operands of path operations (by operation index). */
  readonly pathOperands: Map<number, number[]>;
}

function stringItems(operation: Operation): readonly Operand[] {
  const [first] = operation.operands;
  if (operation.operator === 'TJ') {
    return first?.kind === 'array' ? first.items : [];
  }
  const index = operation.operator === '"' ? 2 : 0;
  const operand = operation.operands[index];
  return operand === undefined ? [] : [operand];
}

/** Renders the modifications as patches of the original stream. */
function buildPatches(
  content: ParsedContent,
  text: PageText,
  modifications: Modifications,
): Patch[] {
  const patches: Patch[] = [];
  const { operations } = content;
  const glyphsByElement = new Map<string, PageGlyph[]>();
  for (const glyph of text.glyphs) {
    const key = `${glyph.source.operation}:${glyph.source.element}`;
    glyphsByElement.set(key, [...(glyphsByElement.get(key) ?? []), glyph]);
  }
  // Operations whose strings or kerns change.
  const touched = new Set<number>();
  for (const key of modifications.strings.keys()) {
    touched.add(Number(key.split(':')[0]));
  }
  for (const index of modifications.kerns.keys()) {
    const glyph = text.glyphs[index];
    if (glyph !== undefined) {
      touched.add(glyph.source.operation);
    }
  }
  for (const operationIndex of touched) {
    const operation = operations[operationIndex];
    if (operation === undefined) {
      continue;
    }
    if (operation.operator === "'" || operation.operator === '"') {
      const kernsHere = [...modifications.kerns.keys()].some(
        (i) => text.glyphs[i]?.source.operation === operationIndex,
      );
      if (kernsHere) {
        throw new Error(`Cannot adjust spacing inside ${operation.operator}`);
      }
    }
    const items = stringItems(operation);
    const isTj = operation.operator === 'Tj';
    let needsArray = false;
    const itemPatches: Patch[] = [];
    for (const [element, item] of items.entries()) {
      if (item.kind === 'number') {
        // A kern before the first glyph of the next string is folded into this number.
        const next = glyphsByElement.get(`${operationIndex}:${element + 1}`)?.[0];
        const extra = next === undefined ? 0 : (modifications.kerns.get(next.index) ?? 0);
        if (extra !== 0) {
          itemPatches.push({
            start: item.start,
            end: item.end,
            bytes: asciiBytes(formatNumber(item.value + extra)),
          });
        }
        continue;
      }
      if (item.kind !== 'string') {
        continue;
      }
      const key = `${operationIndex}:${element}`;
      const glyphs = glyphsByElement.get(key) ?? [];
      const replaced = modifications.strings.get(key);
      const previous = element > 0 ? items[element - 1] : undefined;
      // Kerns that must be written inside this string (or before it when no number precedes).
      const splits = glyphs.filter(
        (g) =>
          (modifications.kerns.get(g.index) ?? 0) !== 0 &&
          !(g.source.byteOffset === 0 && previous?.kind === 'number'),
      );
      if (replaced === undefined && splits.length === 0) {
        continue;
      }
      const source = replaced ?? item.bytes;
      if (splits.length === 0) {
        itemPatches.push({
          start: item.start,
          end: item.end,
          bytes: encodeString(source, item.hex),
        });
        continue;
      }
      if (replaced !== undefined) {
        throw new Error('A kern inside an edited string is not supported');
      }
      needsArray = needsArray || isTj;
      const pieces: string[] = [];
      let from = 0;
      for (const glyph of splits) {
        const at = glyph.source.byteOffset;
        if (at > from) {
          pieces.push(latin(encodeString(source.subarray(from, at), item.hex)));
        }
        pieces.push(formatNumber(modifications.kerns.get(glyph.index) ?? 0));
        from = at;
      }
      pieces.push(latin(encodeString(source.subarray(from), item.hex)));
      itemPatches.push({ start: item.start, end: item.end, bytes: asciiBytes(pieces.join('')) });
    }
    if (needsArray && isTj) {
      // "(…) Tj" becomes "[(…)-120(…)] TJ".
      const [string] = operation.operands;
      const patch = itemPatches.find((p) => p.start === string?.start);
      if (patch !== undefined && string !== undefined) {
        itemPatches.splice(itemPatches.indexOf(patch), 1, {
          start: patch.start,
          end: patch.end,
          bytes: asciiBytes(`[${latin(patch.bytes)}]`),
        });
      }
      const operatorStart = operation.end - operation.operator.length;
      itemPatches.push({ start: operatorStart, end: operation.end, bytes: asciiBytes('TJ') });
    }
    patches.push(...itemPatches);
  }
  for (const [operationIndex, delta] of modifications.moves) {
    const operation = operations[operationIndex];
    if (operation === undefined) {
      continue;
    }
    const numbers = operation.operands.filter((o) => o.kind === 'number');
    const targets =
      operation.operator === 'Tm' ? [numbers[4], numbers[5]] : [numbers[0], numbers[1]];
    [delta.x, delta.y].forEach((change, i) => {
      const operand = targets[i];
      if (operand !== undefined && Math.abs(change) > 0) {
        patches.push({
          start: operand.start,
          end: operand.end,
          bytes: asciiBytes(formatNumber(operand.value + change)),
        });
      }
    });
  }
  for (const [operationIndex, changes] of modifications.pathOperands) {
    const operation = operations[operationIndex];
    const numbers = operation?.operands.filter((o) => o.kind === 'number') ?? [];
    changes.forEach((change, i) => {
      const operand = numbers[i];
      if (operand !== undefined && Math.abs(change) > 0) {
        patches.push({
          start: operand.start,
          end: operand.end,
          bytes: asciiBytes(formatNumber(operand.value + change)),
        });
      }
    });
  }
  return patches;
}

function latin(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes);
}

/** Along/up extent of a glyph or rule relative to an origin. */
function extent(points: readonly Point[], origin: Point, along: Vector, up: Vector) {
  const a = points.map((p) => dot(sub(p, origin), along));
  const u = points.map((p) => dot(sub(p, origin), up));
  return { a0: Math.min(...a), a1: Math.max(...a), u0: Math.min(...u), u1: Math.max(...u) };
}

/**
 * Plans the smallest change of the content stream that replaces the glyphs [start, end) with new
 * text in the same font: only the edited string is rewritten; glyphs after it move by the width
 * difference until the next large gap (spacing numbers or Td operands are adjusted for that);
 * fraction and root bars over the edited glyphs follow the width change.
 */
export function planGlyphEdit(
  content: ParsedContent,
  text: PageText,
  fonts: FontLookup,
  edit: GlyphEdit,
): EditResult {
  const first = text.glyphs[edit.start];
  const last = text.glyphs[edit.end - 1];
  if (first === undefined || last === undefined || edit.end <= edit.start) {
    return { ok: false, reason: 'unsupported', missing: '', detail: 'empty range' };
  }
  const edited = text.glyphs.slice(edit.start, edit.end);
  const sameElement = edited.every(
    (g) =>
      g.source.operation === first.source.operation && g.source.element === first.source.element,
  );
  if (!sameElement) {
    return { ok: false, reason: 'unsupported', missing: '', detail: 'range spans strings' };
  }
  const font = fonts(first.font);
  const operation = content.operations[first.source.operation];
  const item = operation === undefined ? undefined : stringItems(operation)[first.source.element];
  if (font === null || item?.kind !== 'string') {
    return { ok: false, reason: 'unsupported', missing: '', detail: 'no font or string' };
  }

  const used = new Set(text.glyphs.filter((g) => g.font === first.font).map((g) => g.code));
  const codes = Array.from(edit.text, (char) => codeFor(font, char, used));
  const missing = Array.from(edit.text)
    .filter((_, i) => codes[i] === null)
    .join('');
  if (missing !== '') {
    return { ok: false, reason: 'missing-glyphs', missing };
  }
  const newCodes = codes.filter((c): c is number => c !== null);
  const startByte = first.source.byteOffset;
  const endByte = last.source.byteOffset + last.source.byteLength;
  const inserted = newCodes.map((code) => codeBytes(font, code));
  const replacement = new Uint8Array(
    startByte + inserted.reduce((n, b) => n + b.length, 0) + item.bytes.length - endByte,
  );
  replacement.set(item.bytes.subarray(0, startByte), 0);
  let at = startByte;
  for (const bytes of inserted) {
    replacement.set(bytes, at);
    at += bytes.length;
  }
  replacement.set(item.bytes.subarray(endByte), at);

  // Width change along the line, in text space and in user space.
  const oldWidth = edited.reduce((sum, g) => sum + textStep(font, g.code, g), 0);
  const newWidth = newCodes.reduce((sum, code) => sum + textStep(font, code, first), 0);
  const deltaText = newWidth - oldWidth;
  const lineMatrix = multiply(first.textMatrix, first.ctm);
  const shift = linear(
    lineMatrix,
    first.vertical ? { x: 0, y: deltaText } : { x: deltaText, y: 0 },
  );
  const { along, up, em } = axes(first);
  const widthChange = dot(shift, along);

  // The segment that moves: glyphs after the edit on the same line, up to a large gap.
  const origin = first.origin;
  const editedBox = extent(
    edited.flatMap((g) => [...g.quad]),
    origin,
    along,
    up,
  );
  const lineGlyphs = text.glyphs
    .filter((g) => g.index >= edit.end || g.index < edit.start)
    .map((g) => ({ glyph: g, box: extent([...g.quad, g.origin], origin, along, up) }))
    .filter(
      ({ glyph, box }) =>
        Math.abs(dot(axes(glyph).along, along)) > PARALLEL &&
        box.u1 > -BAND_BELOW_EM * em &&
        box.u0 < BAND_ABOVE_EM * em &&
        box.a0 >= editedBox.a1 - EPSILON,
    )
    .sort((a, b) => a.box.a0 - b.box.a0);
  const moving = new Set<number>();
  let segmentEnd = editedBox.a1;
  for (const { glyph, box } of lineGlyphs) {
    if (box.a0 - segmentEnd > SEGMENT_GAP_EM * em || glyph.unicode === '\t') {
      break;
    }
    moving.add(glyph.index);
    segmentEnd = Math.max(segmentEnd, box.a1);
  }

  // Rules: bars over/under the edited glyphs stretch; bars later in the segment move.
  const modifications: Modifications = {
    strings: new Map([[`${first.source.operation}:${first.source.element}`, replacement]]),
    kerns: new Map(),
    moves: new Map(),
    pathOperands: new Map(),
  };
  let adjustedRules = 0;
  if (Math.abs(widthChange) > EPSILON) {
    for (const rule of text.rules) {
      adjustedRules += adjustRule(
        rule,
        editedBox,
        segmentEnd,
        origin,
        along,
        up,
        em,
        shift,
        modifications,
      )
        ? 1
        : 0;
    }
  }

  const insertedCount = newCodes.length;
  const removedCount = edit.end - edit.start;
  const mapIndex = (original: number): number =>
    original < edit.start ? original : original + insertedCount - removedCount;
  const desired = (glyph: PageGlyph): Point =>
    moving.has(glyph.index) ? add(glyph.origin, shift) : glyph.origin;

  for (let iteration = 0; iteration < MAX_FIX_ITERATIONS; iteration++) {
    let patches: Patch[];
    try {
      patches = buildPatches(content, text, modifications);
    } catch (error) {
      return { ok: false, reason: 'unsupported', missing: '', detail: String(error) };
    }
    const bytes = applyPatches(content.bytes, patches);
    const result = interpretText(parseContent(bytes), fonts);
    const mismatch = text.glyphs.find((glyph) => {
      if (glyph.index >= edit.start && glyph.index < edit.end) {
        return false;
      }
      const now = result.glyphs[mapIndex(glyph.index)];
      return now === undefined || length(sub(now.origin, desired(glyph))) > EPSILON;
    });
    if (mismatch === undefined) {
      return {
        ok: true,
        bytes,
        patches,
        widthChange,
        shiftedGlyphs: moving.size,
        adjustedRules,
      };
    }
    const now = result.glyphs[mapIndex(mismatch.index)];
    if (now === undefined) {
      return { ok: false, reason: 'not-converged', missing: '', detail: 'glyph lost' };
    }
    const error = sub(desired(mismatch), now.origin);
    const positioning =
      mismatch.source.positionedBy === null
        ? undefined
        : content.operations[mismatch.source.positionedBy];
    if (
      positioning !== undefined &&
      (positioning.operator === 'Td' ||
        positioning.operator === 'TD' ||
        positioning.operator === 'Tm')
    ) {
      const space =
        positioning.operator === 'Tm' ? mismatch.ctm : multiply(mismatch.textMatrix, mismatch.ctm);
      const change = inverseLinear(space, error);
      const previous = modifications.moves.get(positioning.index) ?? { x: 0, y: 0 };
      modifications.moves.set(positioning.index, {
        x: previous.x + change.x,
        y: previous.y + change.y,
      });
    } else {
      // A spacing number before the glyph: positive numbers move left (TJ units: 1/1000 em).
      const inText = inverseLinear(multiply(mismatch.textMatrix, mismatch.ctm), error);
      const units = mismatch.vertical
        ? (-inText.y * THOUSAND) / mismatch.fontSize
        : (-inText.x * THOUSAND) / (mismatch.fontSize * mismatch.horizontalScale);
      modifications.kerns.set(
        mismatch.index,
        (modifications.kerns.get(mismatch.index) ?? 0) + units,
      );
    }
  }
  return { ok: false, reason: 'not-converged', missing: '' };
}

/** Stretches or moves a bar that belongs to the edited glyphs or to the moving segment. */
function adjustRule(
  rule: PageRule,
  edited: { a0: number; a1: number; u0: number; u1: number },
  segmentEnd: number,
  origin: Point,
  along: Vector,
  up: Vector,
  em: number,
  shift: Vector,
  modifications: Modifications,
): boolean {
  const direction = sub(rule.to, rule.from);
  if (length(direction) === 0 || Math.abs(dot(direction, along)) / length(direction) < PARALLEL) {
    return false;
  }
  const box = extent([rule.from, rule.to], origin, along, up);
  const level = (box.u0 + box.u1) / 2;
  const covers = box.a0 <= edited.a0 + EPSILON && box.a1 >= edited.a1 - EPSILON;
  const near =
    (level >= edited.u1 - RULE_DISTANCE_EM * em && level <= edited.u1 + RULE_DISTANCE_EM * em) ||
    (level <= edited.u0 + RULE_DISTANCE_EM * em && level >= edited.u0 - RULE_DISTANCE_EM * em);
  const inBand = level > -BAND_BELOW_EM * em && level < (BAND_ABOVE_EM + 1) * em;
  // Which end of the rule lies further along the line.
  const toIsEnd = dot(sub(rule.to, rule.from), along) > 0;
  const pathShift = inverseLinear(rule.ctm, shift);
  const operands = (vector: Vector, which: 'start' | 'end' | 'both'): void => {
    if (rule.kind === 'stroke') {
      const [move, line] = rule.operations;
      const startOp = toIsEnd ? move : line;
      const endOp = toIsEnd ? line : move;
      for (const [op, applies] of [
        [startOp, which !== 'end'],
        [endOp, which !== 'start'],
      ] as const) {
        if (op !== undefined && applies) {
          const previous = modifications.pathOperands.get(op) ?? [0, 0];
          modifications.pathOperands.set(op, [
            (previous[0] ?? 0) + vector.x,
            (previous[1] ?? 0) + vector.y,
          ]);
        }
      }
    } else {
      const [re] = rule.operations;
      if (re === undefined) {
        return;
      }
      const previous = modifications.pathOperands.get(re) ?? [0, 0, 0, 0];
      const next = [...previous];
      if (which === 'end') {
        // Width (or height) of the rectangle grows along the line.
        next[2] = (next[2] ?? 0) + vector.x;
        next[3] = (next[3] ?? 0) + vector.y;
      } else {
        next[0] = (next[0] ?? 0) + vector.x;
        next[1] = (next[1] ?? 0) + vector.y;
      }
      modifications.pathOperands.set(re, next);
    }
  };
  if (covers && near) {
    operands(pathShift, 'end');
    return true;
  }
  if (inBand && box.a0 >= edited.a1 - EPSILON && box.a0 <= segmentEnd + EPSILON) {
    operands(pathShift, 'both');
    return true;
  }
  return false;
}
