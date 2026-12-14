import type { Matrix, Point } from '../geometry';
import { multiply } from '../geometry';
import type { Operand, Operation, ParsedContent, Patch } from '../pdf-content';
import {
  applyPatches,
  asciiBytes,
  encodeHexString,
  encodeString,
  formatNumber,
  parseContent,
} from '../pdf-content';
import type { PdfFontData } from './font';
import { codeBytes, codeFor, glyphWidth, SPACE_CODE, verticalMetrics } from './font';
import type { FontLookup, PageGlyph, PageRule, PageText } from './interpreter';
import { interpretText } from './interpreter';
import { texFamily } from './glyphNames';
import type { GlyphGroups, LineUnit, Script, TextLayout, TextLine, Vector } from './layout';
import { groupsOf, layoutText } from './layout';

export type ScriptChoice = 'auto' | Script;

/** Replace units [from, to) of a line (indices into TextLine.units) with `text`. */
export interface LineEdit {
  readonly line: number;
  readonly from: number;
  readonly to: number;
  readonly text: string;
  /** Style of the inserted text: like the neighbouring glyph ("auto") or a forced script. */
  readonly script?: ScriptChoice;
}

/** A bundled font used for characters the original font does not have. */
export interface FallbackFont {
  /** Name in the page's /Resources /Font (new, never one that exists). */
  readonly resource: string;
  /** Bundled font file, e.g. "latin-modern:italic". */
  readonly key: string;
  /** Written vertically (Identity-V), for text in writing mode 1. */
  readonly vertical: boolean;
  readonly data: PdfFontData;
  /** Glyph code (Identity-H: glyph ID) of a character, or null when even this font lacks it. */
  encode(char: string): number | null;
}

export interface FallbackProvider {
  /** A fallback font that has `char`, matching the style of `original` (null: none has it). */
  fontFor(original: PdfFontData, char: string): FallbackFont | null;
  /** Looks up fallback fonts already chosen, by resource name. */
  byResource(name: string): FallbackFont | null;
}

export interface PageState {
  readonly content: ParsedContent;
  readonly text: PageText;
  readonly layout: TextLayout;
  /** Original line and block of each glyph (see GlyphGroups). */
  readonly groups: GlyphGroups;
}

export type EditResult =
  | {
      readonly ok: true;
      /** The new content stream (equal to the input when nothing changes). */
      readonly bytes: Uint8Array;
      readonly patches: readonly Patch[];
      /** Width change along the line (user space). */
      readonly widthChange: number;
      /** Characters written with a fallback font, and the fonts used. */
      readonly fallbackText: string;
      readonly fallbacks: readonly string[];
      /** New index of each old glyph (null: removed); absent when indices do not change. */
      readonly glyphMap?: (index: number) => number | null;
    }
  | {
      readonly ok: false;
      readonly reason: 'unsupported' | 'not-converged' | 'no-font';
      readonly detail: string;
    };

const THOUSAND = 1000;
const EPSILON = 0.005;
const SEGMENT_GAP_EM = 1;
const RULE_NEAR_EM = 1.2;
const RULE_LEVEL_TOLERANCE_EM = 0.05;
/** Rules thinner than this (em of the line) can belong to its text: underline, fraction bar. */
const ASSOCIATED_RULE_THICKNESS_EM = 0.2;
/** How far (em) a rule of the line may reach beyond its first and last unit. */
const RULE_EXTENT_TOLERANCE_EM = 0.25;
/** Vertical extent of a line's glyphs (em), for deciding which line a rule is drawn with. */
const LINE_DESCENT_EM = 0.25;
const LINE_ASCENT_EM = 0.9;
const RADICAL_GAP_EM = 0.3;
const PARALLEL = 0.999;
const MAX_FIX_ITERATIONS = 96;
/** Decimals of positions in diagnostics. */
const DETAIL_DIGITS = 3;
/** Width of a typed space in fonts without a space glyph (TeX fonts): 1/3 em, as TeX uses. */
const SPACE_EM = 0.333;
/** Script positions and sizes (TeX: sup1 ≈ 0.41 em, sub1 ≈ 0.15 em, script size ≈ 0.7). */
const SUPERSCRIPT_RISE_EM = 0.42;
const SUBSCRIPT_DROP_EM = 0.15;
const SCRIPT_SCALE = 0.7;
const RADICAL = '√';

const dot = (a: Vector, b: Vector): number => a.x * b.x + a.y * b.y;
const sub = (a: Point, b: Point): Vector => ({ x: a.x - b.x, y: a.y - b.y });
const length = (a: Vector): number => Math.hypot(a.x, a.y);

function linear(m: Matrix, v: Vector): Vector {
  const [a, b, c, d] = m;
  return { x: a * v.x + c * v.y, y: b * v.x + d * v.y };
}

function inverseLinear(m: Matrix, v: Vector): Vector {
  const [a, b, c, d] = m;
  const det = a * d - b * c;
  return { x: (d * v.x - c * v.y) / det, y: (-b * v.x + a * v.y) / det };
}

/** The current text state of a glyph run (what Tf and Ts set). */
interface RunState {
  readonly font: string;
  readonly size: number;
  readonly rise: number;
}

type Atom =
  | { readonly kind: 'bytes'; readonly bytes: Uint8Array; readonly state: RunState }
  | { readonly kind: 'kern'; readonly value: number; readonly state?: RunState }
  /** Ends the TJ, sets an absolute text matrix and opens a new TJ (a line break). */
  | { readonly kind: 'break'; readonly matrix: Matrix };

interface InsertPiece {
  readonly atom: Atom;
  /** Advance in text space units of the anchor's text matrix. */
  readonly width: number;
  readonly glyph: boolean;
  readonly fallback: string | null;
}

interface Modifications {
  readonly kerns: Map<number, number>;
  readonly moves: Map<number, Vector>;
  readonly pathOperands: Map<number, number[]>;
  readonly removedRules: Set<number>;
  /** T* operators rewritten as Td (with the leading and a correction, line matrix units). */
  readonly starMoves: Map<number, { readonly leading: number; readonly change: Vector }>;
  /** Absolute text matrices inserted before operations that had no positioning of their own. */
  readonly insertedTm: Map<number, Matrix>;
  /** Relative moves (Td) inserted before operations (' and ", which position themselves). */
  readonly insertedTd: Map<number, Vector>;
  /** Text matrices set right before glyphs inside a text operation (the operation is split). */
  readonly breaks: Map<number, Matrix>;
}

function emptyModifications(): Modifications {
  return {
    kerns: new Map(),
    moves: new Map(),
    pathOperands: new Map(),
    removedRules: new Set(),
    starMoves: new Map(),
    insertedTm: new Map(),
    insertedTd: new Map(),
    breaks: new Map(),
  };
}

function stringItems(operation: Operation): readonly Operand[] {
  const [first] = operation.operands;
  if (operation.operator === 'TJ') {
    return first?.kind === 'array' ? first.items : [];
  }
  const operand = operation.operands[operation.operator === '"' ? 2 : 0];
  return operand === undefined ? [] : [operand];
}

function sameState(a: RunState, b: RunState): boolean {
  return (
    a.font === b.font && Math.abs(a.size - b.size) < EPSILON && Math.abs(a.rise - b.rise) < EPSILON
  );
}

function latin(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) {
    text += String.fromCharCode(byte);
  }
  return text;
}

function stateChange(from: RunState, to: RunState): string {
  const parts: string[] = [];
  if (from.font !== to.font || Math.abs(from.size - to.size) >= EPSILON) {
    parts.push(`/${to.font} ${formatNumber(to.size)} Tf`);
  }
  if (Math.abs(from.rise - to.rise) >= EPSILON) {
    parts.push(`${formatNumber(to.rise)} Ts`);
  }
  return parts.join(' ');
}

/**
 * Writes atoms as items of a TJ array. A change of font, size or rise closes the array, switches
 * the state and opens a new one; the original state is restored at the end.
 */
function emitAtoms(
  atoms: readonly Atom[],
  anchor: RunState,
  hex: boolean,
): { text: string; breaks: boolean } {
  const out: string[] = [];
  let state = anchor;
  let pending: number[] = [];
  let breaks = false;
  const flush = (): void => {
    if (pending.length > 0) {
      const bytes = Uint8Array.from(pending);
      out.push(
        latin(state.font === anchor.font ? encodeString(bytes, hex) : encodeHexString(bytes)),
      );
      pending = [];
    }
  };
  const switchTo = (next: RunState): void => {
    flush();
    out.push(`] TJ ${stateChange(state, next)} [`);
    state = next;
    breaks = true;
  };
  for (const atom of atoms) {
    if (atom.kind === 'break') {
      flush();
      out.push(`] TJ ${atom.matrix.map((v) => formatNumber(v)).join(' ')} Tm [`);
      breaks = true;
      continue;
    }
    if (atom.kind === 'kern') {
      // TJ numbers are thousandths of the current font size.
      if (atom.state !== undefined && !sameState(atom.state, state)) {
        switchTo(atom.state);
      }
      flush();
      out.push(formatNumber(atom.value));
      continue;
    }
    if (!sameState(atom.state, state)) {
      switchTo(atom.state);
    }
    pending.push(...atom.bytes);
  }
  if (!sameState(state, anchor)) {
    switchTo(anchor);
  }
  flush();
  if (out.length === 0) {
    out.push(hex ? '<>' : '()');
  }
  return { text: out.join(''), breaks };
}

interface ElementPlan {
  readonly operation: number;
  readonly element: number;
  readonly atoms: Atom[];
  readonly anchor: RunState;
  readonly hex: boolean;
}

/** Patches for rewritten string elements, adjusted spacing, moved text and changed rules. */
function buildPatches(
  content: ParsedContent,
  elements: readonly ElementPlan[],
  modifications: Modifications,
  foldedKerns: Map<string, number>,
): Patch[] {
  const patches: Patch[] = [];
  const { operations } = content;
  const byOperation = new Map<number, ElementPlan[]>();
  for (const plan of elements) {
    byOperation.set(plan.operation, [...(byOperation.get(plan.operation) ?? []), plan]);
  }
  for (const [operationIndex, plans] of byOperation) {
    const operation = operations[operationIndex];
    if (operation === undefined) {
      continue;
    }
    const items = stringItems(operation);
    const rendered = plans.map((plan) => ({
      plan,
      ...emitAtoms(plan.atoms, plan.anchor, plan.hex),
    }));
    const plain = rendered.every((r) => !r.breaks && r.plan.atoms.every((a) => a.kind === 'bytes'));
    if (operation.operator === 'TJ') {
      for (const { plan, text } of rendered) {
        const item = items[plan.element];
        if (item !== undefined) {
          patches.push({ start: item.start, end: item.end, bytes: asciiBytes(text) });
        }
      }
    } else {
      const [only] = rendered;
      const item = items[0];
      if (only === undefined || item === undefined) {
        continue;
      }
      if (plain) {
        patches.push({ start: item.start, end: item.end, bytes: asciiBytes(only.text) });
        continue;
      }
      // Tj, ' and " become TJ (with the line move and spacing of ' and " written out).
      const prefix =
        operation.operator === "'"
          ? 'T* '
          : operation.operator === '"'
            ? (() => {
                const [aw, ac] = operation.operands;
                return `${aw?.kind === 'number' ? formatNumber(aw.value) : '0'} Tw ${ac?.kind === 'number' ? formatNumber(ac.value) : '0'} Tc T* `;
              })()
            : '';
      patches.push({
        start: operation.start,
        end: operation.end,
        bytes: asciiBytes(`${prefix}[${only.text}] TJ`),
      });
    }
  }
  for (const [key, extra] of foldedKerns) {
    const [operationIndex, element] = key.split(':').map(Number);
    const operation = operations[operationIndex ?? -1];
    const item = operation === undefined ? undefined : stringItems(operation)[element ?? -1];
    if (item?.kind === 'number' && Math.abs(extra) > EPSILON) {
      patches.push({
        start: item.start,
        end: item.end,
        bytes: asciiBytes(formatNumber(item.value + extra)),
      });
    }
  }
  for (const [operationIndex, delta] of modifications.moves) {
    const operation = operations[operationIndex];
    const numbers = operation?.operands.filter((o) => o.kind === 'number') ?? [];
    const targets =
      operation?.operator === 'Tm' ? [numbers[4], numbers[5]] : [numbers[0], numbers[1]];
    [delta.x, delta.y].forEach((change, i) => {
      const operand = targets[i];
      if (operand?.kind === 'number' && Math.abs(change) > EPSILON / THOUSAND) {
        patches.push({
          start: operand.start,
          end: operand.end,
          bytes: asciiBytes(formatNumber(operand.value + change)),
        });
      }
    });
  }
  for (const [operationIndex, { leading, change }] of modifications.starMoves) {
    const operation = operations[operationIndex];
    if (operation?.operator === 'T*') {
      patches.push({
        start: operation.start,
        end: operation.end,
        bytes: asciiBytes(`${formatNumber(change.x)} ${formatNumber(-leading + change.y)} Td`),
      });
    }
  }
  for (const [operationIndex, matrix] of modifications.insertedTm) {
    const operation = operations[operationIndex];
    if (operation !== undefined) {
      patches.push({
        start: operation.start,
        end: operation.start,
        bytes: asciiBytes(`${matrix.map((v) => formatNumber(v)).join(' ')} Tm `),
      });
    }
  }
  for (const [operationIndex, move] of modifications.insertedTd) {
    const operation = operations[operationIndex];
    if (operation !== undefined) {
      patches.push({
        start: operation.start,
        end: operation.start,
        bytes: asciiBytes(`${formatNumber(move.x)} ${formatNumber(move.y)} Td `),
      });
    }
  }
  for (const [operationIndex, changes] of modifications.pathOperands) {
    const numbers = operations[operationIndex]?.operands.filter((o) => o.kind === 'number') ?? [];
    changes.forEach((change, i) => {
      const operand = numbers[i];
      if (operand?.kind === 'number' && Math.abs(change) > EPSILON / THOUSAND) {
        patches.push({
          start: operand.start,
          end: operand.end,
          bytes: asciiBytes(formatNumber(operand.value + change)),
        });
      }
    });
  }
  for (const operationIndex of modifications.removedRules) {
    const operation = operations[operationIndex];
    if (operation !== undefined) {
      const start = operation.end - operation.operator.length;
      patches.push({ start, end: operation.end, bytes: asciiBytes('n') });
    }
  }
  return patches;
}

/** Position of a glyph or rule in line coordinates. */
function lineBox(points: readonly Point[], line: TextLine) {
  const a = points.map((p) => dot(sub(p, line.origin), line.along));
  const u = points.map((p) => dot(sub(p, line.origin), line.up));
  return { a0: Math.min(...a), a1: Math.max(...a), u0: Math.min(...u), u1: Math.max(...u) };
}

interface Structure {
  readonly kind: 'fraction' | 'root';
  readonly rule: PageRule;
  readonly ruleIndex: number;
  readonly start: number;
  readonly end: number;
  /** Glyphs above and below the bar (fraction: numerator, denominator; root: -, radicand). */
  readonly above: readonly number[];
  readonly below: readonly number[];
}

function structureAt(state: PageState, line: TextLine, anchor: PageGlyph): Structure | null {
  const anchorBox = lineBox(anchor.quad, line);
  const center = (anchorBox.a0 + anchorBox.a1) / 2;
  const em = line.em;
  let best: Structure | null = null;
  state.text.rules.forEach((rule, ruleIndex) => {
    const direction = sub(rule.to, rule.from);
    if (
      length(direction) === 0 ||
      Math.abs(dot(direction, line.along)) / length(direction) < PARALLEL
    ) {
      return;
    }
    const box = lineBox([rule.from, rule.to], line);
    const level = (box.u0 + box.u1) / 2;
    if (center < box.a0 - EPSILON || center > box.a1 + EPSILON) {
      return;
    }
    if (anchorBox.u0 - level > RULE_NEAR_EM * em || level - anchorBox.u1 > RULE_NEAR_EM * em) {
      return;
    }
    const above: number[] = [];
    const below: number[] = [];
    let radical = false;
    for (const unit of line.units) {
      if (unit.glyph === null) {
        continue;
      }
      const glyph = state.text.glyphs[unit.glyph];
      if (glyph === undefined) {
        continue;
      }
      const g = lineBox(glyph.quad, line);
      const middle = (g.a0 + g.a1) / 2;
      if (glyph.unicode === RADICAL && Math.abs(g.a1 - box.a0) < RADICAL_GAP_EM * em) {
        radical = true;
      }
      if (middle < box.a0 || middle > box.a1) {
        continue;
      }
      if (g.u0 >= level - RULE_LEVEL_TOLERANCE_EM * em) {
        above.push(glyph.index);
      } else if (g.u1 <= level + RULE_LEVEL_TOLERANCE_EM * em) {
        below.push(glyph.index);
      }
    }
    const kind = radical ? 'root' : above.length > 0 && below.length > 0 ? 'fraction' : null;
    const contains = above.includes(anchor.index) || below.includes(anchor.index);
    if (kind !== null && contains && (best === null || box.a1 - box.a0 < best.end - best.start)) {
      best = { kind, rule, ruleIndex, start: box.a0, end: box.a1, above, below };
    }
  });
  return best;
}

function groupWidth(state: PageState, line: TextLine, glyphs: readonly number[]): number {
  const boxes = glyphs
    .map((i) => state.text.glyphs[i])
    .filter((g): g is PageGlyph => g !== undefined)
    .map((g) => lineBox(g.quad, line));
  return boxes.length === 0
    ? 0
    : Math.max(...boxes.map((b) => b.a1)) - Math.min(...boxes.map((b) => b.a0));
}

/** Changes the path operands of a rule: move its start and/or end along the line by `amount`. */
function moveRule(
  rule: PageRule,
  line: TextLine,
  startAmount: number,
  endAmount: number,
  modifications: Modifications,
): void {
  const toIsEnd = dot(sub(rule.to, rule.from), line.along) > 0;
  const vector = (amount: number): Vector =>
    inverseLinear(rule.ctm, { x: line.along.x * amount, y: line.along.y * amount });
  if (rule.kind === 'stroke') {
    const [move, draw] = rule.operations;
    const startOp = toIsEnd ? move : draw;
    const endOp = toIsEnd ? draw : move;
    for (const [op, amount] of [
      [startOp, startAmount],
      [endOp, endAmount],
    ] as const) {
      if (op !== undefined && Math.abs(amount) > 0) {
        const v = vector(amount);
        const previous = modifications.pathOperands.get(op) ?? [0, 0];
        modifications.pathOperands.set(op, [(previous[0] ?? 0) + v.x, (previous[1] ?? 0) + v.y]);
      }
    }
    return;
  }
  const [re] = rule.operations;
  if (re === undefined) {
    return;
  }
  const s = vector(startAmount);
  const grow = vector(endAmount - startAmount);
  const previous = modifications.pathOperands.get(re) ?? [0, 0, 0, 0];
  modifications.pathOperands.set(re, [
    (previous[0] ?? 0) + s.x,
    (previous[1] ?? 0) + s.y,
    (previous[2] ?? 0) + grow.x,
    (previous[3] ?? 0) + grow.y,
  ]);
}

/** Advance of a code along the line (text space units of the run's text matrix). */
function textStep(font: PdfFontData, code: number, glyph: PageGlyph, size: number): number {
  const singleByte = font.codespace.every((r) => r.length === 1);
  const spacing = glyph.charSpacing + (code === SPACE_CODE && singleByte ? glyph.wordSpacing : 0);
  if (font.vertical) {
    // Vertical writing: the pen moves down by w1 (negative) plus the spacing.
    const [w1] = verticalMetrics(font, code);
    return -(w1 * font.fontMatrix[3] * size + spacing);
  }
  return (glyphWidth(font, code) * font.fontMatrix[0] * size + spacing) * glyph.horizontalScale;
}

/**
 * Plans the smallest change of the content stream for one edit of a line: removed glyphs are
 * deleted from their strings, new characters are written with the font of the neighbouring glyph
 * (or a fallback font, only for characters that font lacks), the rest of the segment moves by the
 * width difference, fraction and root bars follow, and nothing else changes.
 */
export function planLineEdit(
  state: PageState,
  fonts: FontLookup,
  fallback: FallbackProvider,
  edit: LineEdit,
): EditResult {
  const line = state.layout.lines[edit.line];
  if (line === undefined || edit.from < 0 || edit.to > line.units.length || edit.from > edit.to) {
    return { ok: false, reason: 'unsupported', detail: 'bad range' };
  }
  const units = line.units;
  const removedUnits = units.slice(edit.from, edit.to);
  const script = edit.script ?? 'auto';
  if (
    removedUnits.map((u) => u.text).join('') === edit.text &&
    (script === 'auto' || removedUnits.every((u) => u.script === script))
  ) {
    return {
      ok: true,
      bytes: state.content.bytes,
      patches: [],
      widthChange: 0,
      fallbackText: '',
      fallbacks: [],
    };
  }
  const glyphs = state.text.glyphs;
  const removed = new Set(removedUnits.flatMap((u) => (u.glyph === null ? [] : [u.glyph])));

  // Anchor: the glyph whose run the new text continues.
  const glyphUnit = (unit: LineUnit | undefined): PageGlyph | undefined =>
    unit?.glyph === null || unit === undefined ? undefined : glyphs[unit.glyph];
  const firstRemoved = removedUnits.map(glyphUnit).find((g) => g !== undefined);
  let anchor: PageGlyph | undefined;
  let before: boolean;
  if (firstRemoved !== undefined) {
    anchor = firstRemoved;
    before = true;
  } else if (glyphUnit(units[edit.from - 1]) !== undefined) {
    anchor = glyphUnit(units[edit.from - 1]);
    before = false;
  } else if (glyphUnit(units[edit.to]) !== undefined) {
    anchor = glyphUnit(units[edit.to]);
    before = true;
  } else {
    anchor = [...units.slice(0, edit.from)]
      .reverse()
      .map(glyphUnit)
      .find((g) => g !== undefined);
    before = false;
  }
  if (anchor === undefined) {
    return { ok: false, reason: 'unsupported', detail: 'no glyph to attach to' };
  }
  // Style donor: the glyph before the caret (spaces skipped), else the one after it. The new
  // text is written where the anchor is, in the donor's font, size and baseline.
  const donor =
    firstRemoved ??
    [...units.slice(0, edit.from)]
      .reverse()
      .map(glyphUnit)
      .find((g) => g !== undefined) ??
    anchor;
  const anchorFont = fonts(donor.font);
  if (anchorFont === null) {
    return { ok: false, reason: 'no-font', detail: donor.font };
  }
  const anchorUnit = units.find((u) => u.glyph === anchor.index);
  const donorUnit = units.find((u) => u.glyph === donor.index);
  const textMatrix = multiply(anchor.textMatrix, anchor.ctm);
  const upScale = length(linear(textMatrix, { x: 0, y: 1 })) || 1;
  const alongScale =
    length(linear(textMatrix, anchor.vertical ? { x: 0, y: 1 } : { x: 1, y: 0 })) || 1;
  const offsetOf = (glyph: PageGlyph): number => dot(sub(glyph.origin, line.origin), line.up);

  // Style of the inserted text.
  const anchorScript = donorUnit?.script ?? anchorUnit?.script ?? 'baseline';
  let insertState: RunState = {
    font: donor.font,
    size: donor.fontSize,
    rise: anchor.rise + (offsetOf(donor) - offsetOf(anchor)) / upScale,
  };
  if (script !== 'auto' && script !== anchorScript) {
    const mainSize = Math.max(
      ...units.flatMap((u) => (u.glyph === null ? [] : [glyphs[u.glyph]?.fontSize ?? 0])),
    );
    const sample = units
      .map(glyphUnit)
      .find((g, i) => g !== undefined && units[i]?.script === script);
    const size = script === 'baseline' ? mainSize : (sample?.fontSize ?? mainSize * SCRIPT_SCALE);
    const target =
      script === 'superscript'
        ? SUPERSCRIPT_RISE_EM * line.em
        : script === 'subscript'
          ? -SUBSCRIPT_DROP_EM * line.em
          : 0;
    insertState = {
      font: donor.font,
      size,
      rise: anchor.rise + (target - offsetOf(anchor)) / upScale,
    };
  }

  // Codes for the new text.
  const pieces: InsertPiece[] = [];
  let fallbackText = '';
  const fallbacks = new Set<string>();
  // Other fonts of the line that may write a character the anchor's font lacks: the font of
  // existing scripts, then fonts of the same style; digits and operators next to TeX math
  // italic use the upright math font (as TeX does).
  const lineFonts = [
    ...new Set(units.flatMap((u) => (u.glyph === null ? [] : [glyphs[u.glyph]?.font ?? '']))),
  ];
  const wantedScript = script === 'auto' ? anchorScript : script;
  const scriptFont = units
    .map(glyphUnit)
    .find((g, i) => g !== undefined && units[i]?.script === wantedScript)?.font;
  const anchorFamily = texFamily(anchorFont.baseFont);
  const candidates = (char: string): string[] => {
    const names = [donor.font];
    if (scriptFont !== undefined) {
      names.push(scriptFont);
    }
    for (const name of lineFonts) {
      const data = fonts(name);
      if (
        data !== null &&
        data.bold === anchorFont.bold &&
        data.italic === anchorFont.italic &&
        data.serif === anchorFont.serif
      ) {
        names.push(name);
      }
    }
    if (anchorFamily === 'cmmi' && !/\p{L}/u.test(char)) {
      names.push(...lineFonts.filter((name) => texFamily(fonts(name)?.baseFont ?? '') === 'cmr'));
    }
    return [...new Set(names)];
  };
  for (const char of Array.from(edit.text)) {
    let written = false;
    for (const name of candidates(char)) {
      const data = fonts(name);
      const codes = new Set(glyphs.filter((g) => g.font === name).map((g) => g.code));
      const code = data === null ? null : codeFor(data, char, codes);
      if (data !== null && code !== null) {
        pieces.push({
          atom: {
            kind: 'bytes',
            bytes: codeBytes(data, code),
            state: { ...insertState, font: name },
          },
          width: textStep(data, code, anchor, insertState.size),
          glyph: true,
          fallback: null,
        });
        written = true;
        break;
      }
    }
    if (written) {
      continue;
    }
    if (char === ' ' || char === '\t') {
      const units = -SPACE_EM * THOUSAND;
      pieces.push({
        atom: { kind: 'kern', value: units, state: insertState },
        width: SPACE_EM * insertState.size * anchor.horizontalScale,
        glyph: false,
        fallback: null,
      });
      continue;
    }
    const substitute = fallback.fontFor(anchorFont, char);
    const fallbackCode = substitute?.encode(char) ?? null;
    if (substitute === null || fallbackCode === null) {
      return { ok: false, reason: 'no-font', detail: char };
    }
    fallbackText += char;
    fallbacks.add(substitute.resource);
    const state: RunState = {
      font: substitute.resource,
      size: insertState.size,
      rise: insertState.rise,
    };
    pieces.push({
      atom: { kind: 'bytes', bytes: codeBytes(substitute.data, fallbackCode), state },
      width: textStep(substitute.data, fallbackCode, anchor, insertState.size),
      glyph: true,
      fallback: substitute.resource,
    });
  }
  const lookup: FontLookup = (name) => fonts(name) ?? fallback.byResource(name)?.data ?? null;

  // Width change along the line (user space).
  const insertedWidth = pieces.reduce((sum, p) => sum + p.width, 0) * alongScale;
  const editStart = units[edit.from]?.start ?? units[edit.from - 1]?.end ?? 0;
  const nextUnit = units[edit.to];
  const lastRemoved = units[edit.to - 1];
  const removedSpan =
    edit.to > edit.from && lastRemoved !== undefined ? lastRemoved.end - editStart : 0;
  const delta = insertedWidth - removedSpan;

  // Desired shifts along the line.
  const shifts = new Map<number, number>();
  const modifications = emptyModifications();
  let tailShift = delta;
  let tailFrom = editStart;
  const structure = structureAt(state, line, anchor);
  if (structure !== null && Math.abs(delta) > EPSILON) {
    const editedGroup = structure.above.includes(anchor.index) ? structure.above : structure.below;
    const otherGroup = editedGroup === structure.above ? structure.below : structure.above;
    if (structure.kind === 'fraction') {
      const length0 = structure.end - structure.start;
      const width = groupWidth(state, line, editedGroup);
      const other = groupWidth(state, line, otherGroup);
      const padding = length0 - Math.max(width, other);
      const length1 = Math.max(width + delta, other) + padding;
      const grow = length1 - length0;
      for (const index of editedGroup) {
        if (!removed.has(index)) {
          const unit = units.find((u) => u.glyph === index);
          const after = (unit?.start ?? 0) >= editStart && !(index === anchor.index && !before);
          shifts.set(index, after ? (grow + delta) / 2 : (grow - delta) / 2);
        }
      }
      for (const index of otherGroup) {
        shifts.set(index, grow / 2);
      }
      moveRule(structure.rule, line, 0, grow, modifications);
      tailShift = grow;
      tailFrom = structure.end;
    } else {
      moveRule(structure.rule, line, 0, delta, modifications);
      tailFrom = editStart;
    }
  }
  // The segment after the edit moves with it, up to a large gap.
  let segmentEnd = Math.max(editStart, tailFrom);
  const startIndex = units.findIndex((u, i) => i >= edit.to && u.start >= tailFrom - EPSILON);
  if (startIndex >= 0) {
    segmentEnd = units[startIndex - 1]?.end ?? segmentEnd;
    for (const unit of units.slice(startIndex)) {
      if (unit.start - segmentEnd > SEGMENT_GAP_EM * line.em || unit.text === '\t') {
        break;
      }
      if (unit.glyph !== null && !shifts.has(unit.glyph)) {
        shifts.set(unit.glyph, tailShift);
      }
      segmentEnd = Math.max(segmentEnd, unit.end);
    }
  }
  // Rules: removed with the text under/over them, or moved with the segment.
  state.text.rules.forEach((rule, ruleIndex) => {
    if (structure?.ruleIndex === ruleIndex) {
      return;
    }
    const direction = sub(rule.to, rule.from);
    if (
      length(direction) === 0 ||
      Math.abs(dot(direction, line.along)) / length(direction) < PARALLEL
    ) {
      return;
    }
    const box = lineBox([rule.from, rule.to], line);
    const level = (box.u0 + box.u1) / 2;
    const inLine = level > -RULE_NEAR_EM * line.em && level < 2 * RULE_NEAR_EM * line.em;
    if (!inLine) {
      return;
    }
    const removedEnd = nextUnit?.start ?? Infinity;
    if (
      removedUnits.length > 0 &&
      box.a0 >= editStart - EPSILON &&
      box.a1 <= removedEnd + EPSILON &&
      removedSpan > 0
    ) {
      modifications.removedRules.add(rule.paintOperation);
    } else if (
      Math.abs(tailShift) > EPSILON &&
      box.a0 >= tailFrom - EPSILON &&
      box.a0 <= segmentEnd + EPSILON
    ) {
      moveRule(rule, line, tailShift, tailShift, modifications);
    }
  });

  // String elements to rewrite: the anchor's (with the insertion) and those losing glyphs.
  const elementKey = (g: PageGlyph): string => `${g.source.operation}:${g.source.element}`;
  const touched = new Set([
    elementKey(anchor),
    ...[...removed]
      .map((i) => glyphs[i])
      .filter((g): g is PageGlyph => g !== undefined)
      .map(elementKey),
  ]);
  const glyphsOf = new Map<string, PageGlyph[]>();
  for (const glyph of glyphs) {
    const key = elementKey(glyph);
    glyphsOf.set(key, [...(glyphsOf.get(key) ?? []), glyph]);
  }
  const insertedCount = pieces.filter((p) => p.glyph).length;
  const removedBelow = (index: number): number => [...removed].filter((r) => r < index).length;
  const mapIndex = (index: number): number =>
    index -
    removedBelow(index) +
    ((before ? index >= anchor.index : index > anchor.index) ? insertedCount : 0);
  const desired = (glyph: PageGlyph): Point => {
    const shift = shifts.get(glyph.index) ?? 0;
    return { x: glyph.origin.x + line.along.x * shift, y: glyph.origin.y + line.along.y * shift };
  };

  const solved = solve({
    state,
    lookup,
    glyphsOf,
    elementKey,
    removed,
    insertion: { anchor, before, pieces },
    touched,
    mapIndex,
    desired,
    modifications,
  });
  return solved.ok
    ? {
        ...solved,
        widthChange: delta,
        fallbackText,
        fallbacks: [...fallbacks],
        glyphMap: (index: number) => (removed.has(index) ? null : mapIndex(index)),
      }
    : solved;
}

interface SolveContext {
  readonly state: PageState;
  readonly lookup: FontLookup;
  readonly glyphsOf: ReadonlyMap<string, PageGlyph[]>;
  readonly elementKey: (g: PageGlyph) => string;
  readonly removed: ReadonlySet<number>;
  /** New glyphs written next to an anchor glyph (none for pure moves). */
  readonly insertion: {
    readonly anchor: PageGlyph | null;
    readonly before: boolean;
    readonly pieces: readonly InsertPiece[];
  };
  readonly touched: ReadonlySet<string>;
  readonly mapIndex: (index: number) => number;
  readonly desired: (glyph: PageGlyph) => Point;
  readonly modifications: Modifications;
  /** Text operations may be split so that part of their glyphs goes to another line. */
  readonly allowBreaks?: boolean;
}

type Solved =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly patches: readonly Patch[] }
  | {
      readonly ok: false;
      readonly reason: 'unsupported' | 'not-converged';
      readonly detail: string;
    };

/**
 * Finds the smallest changes of positioning (Td/TD/Tm, T* as Td, an inserted Tm, spacing numbers
 * of TJ) that put every kept glyph where `desired` says: patch, interpret again, fix the first
 * glyph that is off, repeat.
 */
function solve(context: SolveContext): Solved {
  const {
    state,
    lookup,
    glyphsOf,
    elementKey,
    removed,
    touched,
    mapIndex,
    desired,
    modifications,
  } = context;
  const { anchor, before, pieces } = context.insertion;
  const glyphs = state.text.glyphs;
  const insertedCount = pieces.filter((p) => p.glyph).length;
  let lastMismatch = '';
  for (let iteration = 0; iteration < MAX_FIX_ITERATIONS; iteration++) {
    const folded = new Map<string, number>();
    const plans: ElementPlan[] = [];
    // Kerns of glyphs in elements that are not rewritten: fold into the preceding number or
    // rewrite the element.
    const kernElements = new Set<string>();
    for (const [index, value] of modifications.kerns) {
      const glyph = glyphs[index];
      if (glyph === undefined || Math.abs(value) < EPSILON) {
        continue;
      }
      const operation = state.content.operations[glyph.source.operation];
      const items = operation === undefined ? [] : stringItems(operation);
      const previous = items[glyph.source.element - 1];
      const firstKept = (glyphsOf.get(elementKey(glyph)) ?? []).find((g) => !removed.has(g.index));
      if (
        operation?.operator === 'TJ' &&
        previous?.kind === 'number' &&
        firstKept?.index === glyph.index &&
        !(
          anchor !== null &&
          elementKey(glyph) === elementKey(anchor) &&
          before &&
          anchor.index === glyph.index &&
          insertedCount > 0
        )
      ) {
        const key = `${glyph.source.operation}:${glyph.source.element - 1}`;
        folded.set(key, (folded.get(key) ?? 0) + value);
      } else {
        kernElements.add(elementKey(glyph));
      }
    }
    const breakElements = [...modifications.breaks.keys()].flatMap((index) => {
      const glyph = glyphs[index];
      return glyph === undefined ? [] : [elementKey(glyph)];
    });
    for (const key of new Set([...touched, ...kernElements, ...breakElements])) {
      const members = glyphsOf.get(key) ?? [];
      const sample = members[0];
      if (sample === undefined) {
        continue;
      }
      const operation = state.content.operations[sample.source.operation];
      const item =
        operation === undefined ? undefined : stringItems(operation)[sample.source.element];
      if (operation === undefined || item?.kind !== 'string') {
        continue;
      }
      const atoms: Atom[] = [];
      const memberState: RunState = { font: sample.font, size: sample.fontSize, rise: sample.rise };
      const insertHere = anchor !== null && key === elementKey(anchor);
      for (const glyph of members) {
        if (insertHere && before && glyph.index === anchor.index) {
          atoms.push(...pieces.map((p) => p.atom));
        }
        if (!removed.has(glyph.index)) {
          const split = modifications.breaks.get(glyph.index);
          if (split !== undefined) {
            atoms.push({ kind: 'break', matrix: split });
          }
          const kern = modifications.kerns.get(glyph.index) ?? 0;
          const foldedHere =
            folded.has(`${glyph.source.operation}:${glyph.source.element - 1}`) &&
            members.find((g) => !removed.has(g.index))?.index === glyph.index;
          if (Math.abs(kern) >= EPSILON && !foldedHere) {
            atoms.push({ kind: 'kern', value: kern });
          }
          atoms.push({
            kind: 'bytes',
            bytes: item.bytes.subarray(
              glyph.source.byteOffset,
              glyph.source.byteOffset + glyph.source.byteLength,
            ),
            state: memberState,
          });
        }
        if (insertHere && !before && glyph.index === anchor.index) {
          atoms.push(...pieces.map((p) => p.atom));
        }
      }
      plans.push({
        operation: sample.source.operation,
        element: sample.source.element,
        atoms,
        anchor: memberState,
        hex: item.hex,
      });
    }
    let patches: Patch[];
    try {
      patches = buildPatches(state.content, plans, modifications, folded);
    } catch (error) {
      return { ok: false, reason: 'unsupported', detail: String(error) };
    }
    const bytes = applyPatches(state.content.bytes, patches);
    const result = interpretText(parseContent(bytes), lookup);
    const mismatch = glyphs.find((glyph) => {
      if (removed.has(glyph.index)) {
        return false;
      }
      const now = result.glyphs[mapIndex(glyph.index)];
      return now === undefined || length(sub(now.origin, desired(glyph))) > EPSILON;
    });
    if (mismatch === undefined) {
      return { ok: true, bytes, patches };
    }
    const now = result.glyphs[mapIndex(mismatch.index)];
    if (now === undefined) {
      return { ok: false, reason: 'not-converged', detail: 'glyph lost' };
    }
    const error = sub(desired(mismatch), now.origin);
    lastMismatch = `glyph ${mismatch.index} off by ${error.x.toFixed(DETAIL_DIGITS)},${error.y.toFixed(DETAIL_DIGITS)}`;
    const positioning =
      mismatch.source.positionedBy === null
        ? undefined
        : state.content.operations[mismatch.source.positionedBy];
    const sameOperation = (g: PageGlyph): boolean =>
      g.source.operation === mismatch.source.operation;
    const insertedBefore =
      anchor !== null &&
      insertedCount > 0 &&
      sameOperation(anchor) &&
      (before ? anchor.index <= mismatch.index : anchor.index < mismatch.index);
    const firstOfOperation =
      !insertedBefore &&
      !glyphs.some((g) => sameOperation(g) && g.index < mismatch.index && !removed.has(g.index));
    const glyphSpace = multiply(mismatch.textMatrix, mismatch.ctm);
    const inText = inverseLinear(glyphSpace, error);
    // Along the line a spacing number is enough; across it the line must be positioned.
    const across = mismatch.vertical ? inText.x : inText.y;
    const operation = state.content.operations[mismatch.source.operation];
    const splitAt = modifications.breaks.get(mismatch.index);
    if (splitAt !== undefined) {
      // The glyph already starts a new piece of its operation: correct that piece's matrix.
      const d = inverseLinear(mismatch.ctm, error);
      const [a, b, c, dd, e, f] = splitAt;
      modifications.breaks.set(mismatch.index, [a, b, c, dd, e + d.x, f + d.y]);
    } else if (
      positioning !== undefined &&
      firstOfOperation &&
      (positioning.operator === 'Td' ||
        positioning.operator === 'TD' ||
        positioning.operator === 'Tm')
    ) {
      const space = positioning.operator === 'Tm' ? mismatch.ctm : glyphSpace;
      const change = inverseLinear(space, error);
      const previous = modifications.moves.get(positioning.index) ?? { x: 0, y: 0 };
      modifications.moves.set(positioning.index, {
        x: previous.x + change.x,
        y: previous.y + change.y,
      });
    } else if (positioning?.operator === 'T*' && firstOfOperation) {
      const previous = modifications.starMoves.get(positioning.index)?.change ?? { x: 0, y: 0 };
      modifications.starMoves.set(positioning.index, {
        leading: mismatch.leading,
        change: { x: previous.x + inText.x, y: previous.y + inText.y },
      });
    } else if (
      (positioning?.operator === "'" || positioning?.operator === '"') &&
      firstOfOperation
    ) {
      // ' and " move to the next line themselves: a Td before them shifts that line.
      const previous = modifications.insertedTd.get(positioning.index) ?? { x: 0, y: 0 };
      modifications.insertedTd.set(positioning.index, {
        x: previous.x + inText.x,
        y: previous.y + inText.y,
      });
    } else if (
      Math.abs(across) > EPSILON &&
      firstOfOperation &&
      positioning === undefined &&
      operation !== undefined &&
      (operation.operator === 'Tj' || operation.operator === 'TJ')
    ) {
      // No positioning operator of its own: an absolute Tm is inserted before the operation.
      const previous = modifications.insertedTm.get(operation.index) ?? mismatch.textMatrix;
      const d = inverseLinear(mismatch.ctm, error);
      const [a, b, c, dd, e, f] = previous;
      modifications.insertedTm.set(operation.index, [a, b, c, dd, e + d.x, f + d.y]);
    } else if (
      Math.abs(across) > EPSILON &&
      context.allowBreaks === true &&
      !firstOfOperation &&
      !mismatch.vertical &&
      operation !== undefined &&
      (operation.operator === 'Tj' ||
        operation.operator === 'TJ' ||
        operation.operator === "'" ||
        operation.operator === '"')
    ) {
      // A glyph inside an operation goes to another line: the operation is split before it.
      const d = inverseLinear(mismatch.ctm, error);
      const [a, b, c, dd, e, f] = mismatch.textMatrix;
      modifications.breaks.set(mismatch.index, [a, b, c, dd, e + d.x, f + d.y]);
    } else if (Math.abs(across) > EPSILON) {
      return {
        ok: false,
        reason: 'unsupported',
        detail: `glyph ${mismatch.index} cannot move across its line`,
      };
    } else {
      const value = mismatch.vertical
        ? (-inText.y * THOUSAND) / mismatch.fontSize
        : (-inText.x * THOUSAND) / (mismatch.fontSize * mismatch.horizontalScale);
      modifications.kerns.set(
        mismatch.index,
        (modifications.kerns.get(mismatch.index) ?? 0) + value,
      );
    }
  }
  return { ok: false, reason: 'not-converged', detail: lastMismatch };
}

/** Moves (later: rotates) whole lines, keeping their glyphs. */
export interface TextTransform {
  readonly kind: 'transform';
  /**
   * The lines containing these glyphs (indices in stream order) are transformed. Glyph indices
   * do not change when text is moved, so a series of moves stays valid whatever the line order.
   */
  readonly glyphs: readonly number[];
  /** Affine transform of user space applied to the lines; only translations so far. */
  readonly matrix: Matrix;
}

/**
 * A line break (Enter): groups of glyphs are moved by their own vectors (user space), e.g. the
 * end of a line to the start of a new line below it and the following lines further down.
 * Text operations are split where a group starts in the middle of one.
 */
export interface TextBreak {
  readonly kind: 'break';
  readonly moves: readonly { readonly glyphs: readonly number[]; readonly by: Vector }[];
}

/** An operation on the text of a page: an edit of characters, a transform of lines, a break. */
export type PageTextOp = LineEdit | TextTransform | TextBreak;

export function isTransform(op: PageTextOp): op is TextTransform {
  return 'kind' in op && op.kind === 'transform';
}

export function isBreak(op: PageTextOp): op is TextBreak {
  return 'kind' in op && op.kind === 'break';
}

/** Moves the glyphs of a line break (see TextBreak); rules of whole moved lines go along. */
export function planBreak(state: PageState, fonts: FontLookup, op: TextBreak): EditResult {
  const unchanged = {
    ok: true,
    bytes: state.content.bytes,
    patches: [],
    widthChange: 0,
    fallbackText: '',
    fallbacks: [],
  } as const;
  const shift = new Map<number, Vector>();
  for (const move of op.moves) {
    if (length(move.by) < EPSILON) {
      continue;
    }
    for (const glyph of move.glyphs) {
      shift.set(glyph, move.by);
    }
  }
  if (shift.size === 0) {
    return unchanged;
  }
  if ([...shift.keys()].some((g) => state.text.glyphs[g] === undefined)) {
    return { ok: false, reason: 'unsupported', detail: 'no such glyphs' };
  }
  const modifications = emptyModifications();
  for (const move of op.moves) {
    const group = new Set(move.glyphs);
    const whole = state.layout.lines.filter(
      (line) =>
        line.units.some((u) => u.glyph !== null) &&
        line.units.every((u) => u.glyph === null || group.has(u.glyph)),
    );
    if (whole.length > 0 && length(move.by) >= EPSILON) {
      for (const index of rulesOfLines(state, new Set(whole.map((l) => l.index)))) {
        const rule = state.text.rules[index];
        if (rule !== undefined) {
          translateRule(rule, move.by, modifications);
        }
      }
    }
  }
  const elementKey = (g: PageGlyph): string => `${g.source.operation}:${g.source.element}`;
  const glyphsOf = new Map<string, PageGlyph[]>();
  for (const glyph of state.text.glyphs) {
    const key = elementKey(glyph);
    glyphsOf.set(key, [...(glyphsOf.get(key) ?? []), glyph]);
  }
  const solved = solve({
    state,
    lookup: fonts,
    glyphsOf,
    elementKey,
    removed: new Set(),
    insertion: { anchor: null, before: false, pieces: [] },
    touched: new Set(),
    mapIndex: (index) => index,
    desired: (glyph) => {
      const by = shift.get(glyph.index);
      return by === undefined
        ? glyph.origin
        : { x: glyph.origin.x + by.x, y: glyph.origin.y + by.y };
    },
    modifications,
    allowBreaks: true,
  });
  return solved.ok ? { ...unchanged, ...solved } : solved;
}

/** How far (em of the line) a rule may be from the line's vertical extent to belong to it. */
function ruleDistance(rule: PageRule, line: TextLine): number | null {
  const direction = sub(rule.to, rule.from);
  if (
    line.units.length === 0 ||
    length(direction) === 0 ||
    Math.abs(dot(direction, line.along)) / length(direction) < PARALLEL ||
    rule.thickness > ASSOCIATED_RULE_THICKNESS_EM * line.em
  ) {
    return null;
  }
  const tolerance = RULE_EXTENT_TOLERANCE_EM * line.em;
  const box = lineBox([rule.from, rule.to], line);
  const level = (box.u0 + box.u1) / 2;
  // Units are not in order along the line (a denominator follows its numerator).
  const start = Math.min(...line.units.map((u) => u.start));
  const end = Math.max(...line.units.map((u) => u.end));
  if (
    level <= -RULE_NEAR_EM * line.em ||
    level >= 2 * RULE_NEAR_EM * line.em ||
    box.a0 < start - tolerance ||
    box.a1 > end + tolerance
  ) {
    return null;
  }
  const below = -LINE_DESCENT_EM * line.em - level;
  const above = level - LINE_ASCENT_EM * line.em;
  return Math.max(0, below, above) / line.em;
}

/**
 * Rules (underlines, fraction and root bars) drawn as part of a line move with it. A rule near
 * two lines belongs to the closer one; long rules (table borders) belong to none.
 */
function rulesOfLines(state: PageState, lines: ReadonlySet<number>): number[] {
  const found: number[] = [];
  state.text.rules.forEach((rule, index) => {
    let best: { line: number; distance: number } | null = null;
    for (const line of state.layout.lines) {
      const distance = ruleDistance(rule, line);
      if (distance !== null && (best === null || distance < best.distance)) {
        best = { line: line.index, distance };
      }
    }
    if (best !== null && lines.has(best.line)) {
      found.push(index);
    }
  });
  return found;
}

/** Translates the geometry operands of a rule by a user-space vector. */
function translateRule(rule: PageRule, by: Vector, modifications: Modifications): void {
  const v = inverseLinear(rule.ctm, by);
  const operations = rule.kind === 'stroke' ? rule.operations : rule.operations.slice(0, 1);
  for (const op of operations) {
    const previous = modifications.pathOperands.get(op) ?? [];
    const next = [(previous[0] ?? 0) + v.x, (previous[1] ?? 0) + v.y];
    modifications.pathOperands.set(
      op,
      rule.kind === 'rect' ? [...next, previous[2] ?? 0, previous[3] ?? 0] : next,
    );
  }
}

/**
 * Moves lines by changing only how their glyphs are positioned (Td/TD/Tm, T* as Td, an inserted
 * Tm, spacing numbers) and the operands of their rules: nothing is covered, nothing redrawn, all
 * other glyphs stay where they are.
 */
export function planTransform(
  state: PageState,
  fonts: FontLookup,
  transform: TextTransform,
): EditResult {
  const [a, b, c, d, e, f] = transform.matrix;
  const unchanged = {
    ok: true,
    bytes: state.content.bytes,
    patches: [],
    widthChange: 0,
    fallbackText: '',
    fallbacks: [],
  } as const;
  if (
    Math.abs(a - 1) > EPSILON ||
    Math.abs(b) > EPSILON ||
    Math.abs(c) > EPSILON ||
    Math.abs(d - 1) > EPSILON
  ) {
    return { ok: false, reason: 'unsupported', detail: 'only translations are supported' };
  }
  const by: Vector = { x: e, y: f };
  const wanted = new Set(transform.glyphs);
  const lines = state.layout.lines.filter((line) =>
    line.units.some((u) => u.glyph !== null && wanted.has(u.glyph)),
  );
  if (lines.length === 0) {
    return { ok: false, reason: 'unsupported', detail: 'no such lines' };
  }
  if (length(by) < EPSILON) {
    return unchanged;
  }
  const moved = new Set<number>();
  const modifications = emptyModifications();
  for (const line of lines) {
    for (const unit of line.units) {
      if (unit.glyph !== null) {
        moved.add(unit.glyph);
      }
    }
  }
  for (const index of rulesOfLines(state, new Set(lines.map((l) => l.index)))) {
    const rule = state.text.rules[index];
    if (rule !== undefined) {
      translateRule(rule, by, modifications);
    }
  }
  const elementKey = (g: PageGlyph): string => `${g.source.operation}:${g.source.element}`;
  const glyphsOf = new Map<string, PageGlyph[]>();
  for (const glyph of state.text.glyphs) {
    const key = elementKey(glyph);
    glyphsOf.set(key, [...(glyphsOf.get(key) ?? []), glyph]);
  }
  const solved = solve({
    state,
    lookup: fonts,
    glyphsOf,
    elementKey,
    removed: new Set(),
    insertion: { anchor: null, before: false, pieces: [] },
    touched: new Set(),
    mapIndex: (index) => index,
    desired: (glyph) =>
      moved.has(glyph.index)
        ? { x: glyph.origin.x + by.x, y: glyph.origin.y + by.y }
        : glyph.origin,
    modifications,
  });
  return solved.ok ? { ...unchanged, ...solved } : solved;
}

/** Whether two operations are the same (so a cached result can be reused). */
export function sameTextOp(a: PageTextOp, b: PageTextOp): boolean {
  if (isBreak(a) || isBreak(b)) {
    return (
      isBreak(a) &&
      isBreak(b) &&
      a.moves.length === b.moves.length &&
      a.moves.every((m, i) => {
        const other = b.moves[i];
        return (
          other?.by.x === m.by.x &&
          m.by.y === other.by.y &&
          m.glyphs.length === other.glyphs.length &&
          m.glyphs.every((g, j) => other.glyphs[j] === g)
        );
      })
    );
  }
  if (isTransform(a) || isTransform(b)) {
    return (
      isTransform(a) &&
      isTransform(b) &&
      a.glyphs.length === b.glyphs.length &&
      a.glyphs.every((g, i) => b.glyphs[i] === g) &&
      a.matrix.every((v, i) => b.matrix[i] === v)
    );
  }
  return (
    a.line === b.line &&
    a.from === b.from &&
    a.to === b.to &&
    a.text === b.text &&
    (a.script ?? 'auto') === (b.script ?? 'auto')
  );
}

/** Applies one operation to a page state. */
export function planTextOp(
  state: PageState,
  fonts: FontLookup,
  fallback: FallbackProvider,
  op: PageTextOp,
): EditResult {
  if (isBreak(op)) {
    return planBreak(state, fonts, op);
  }
  return isTransform(op)
    ? planTransform(state, fonts, op)
    : planLineEdit(state, fonts, fallback, op);
}

/**
 * Parses and analyses a content stream. Without groups the page is read as new (lines and
 * blocks from geometry); with them glyphs keep the lines and blocks they belonged to.
 */
export function analysePage(bytes: Uint8Array, fonts: FontLookup, groups?: GlyphGroups): PageState {
  const content = parseContent(bytes);
  const text = interpretText(content, fonts);
  const layout = layoutText(text, groups);
  return { content, text, layout, groups: groups ?? groupsOf(layout) };
}

/** The state after a successful edit: its glyphs keep their original lines and blocks. */
export function analyseEdited(
  state: PageState,
  result: Extract<EditResult, { ok: true }>,
  fonts: FontLookup,
): PageState {
  const groups = new Map<number, { line: number; block: number }>();
  for (const [index, group] of state.groups) {
    const next = result.glyphMap === undefined ? index : result.glyphMap(index);
    if (next !== null) {
      groups.set(next, group);
    }
  }
  return analysePage(result.bytes, fonts, groups);
}

export interface AppliedEdits {
  readonly bytes: Uint8Array;
  readonly state: PageState;
  /** Results of the edits, in order (failed edits change nothing). */
  readonly results: readonly EditResult[];
  readonly fallbacks: readonly string[];
}

/**
 * Applies edits one after another; each edit refers to the lines of the state left by the
 * previous one. With no edits the original bytes come back unchanged.
 */
export function applyLineEdits(
  original: Uint8Array,
  edits: readonly PageTextOp[],
  fonts: FontLookup,
  fallback: FallbackProvider,
  start?: {
    readonly bytes: Uint8Array;
    readonly state: PageState;
    readonly done: number;
    readonly fallbacks: readonly string[];
  },
): AppliedEdits {
  const lookup: FontLookup = (name) => fonts(name) ?? fallback.byResource(name)?.data ?? null;
  let bytes = start?.bytes ?? original;
  let state = start?.state ?? analysePage(bytes, lookup);
  const results: EditResult[] = [];
  const used = new Set(start?.fallbacks ?? []);
  for (const edit of edits.slice(start?.done ?? 0)) {
    const result = planTextOp(state, lookup, fallback, edit);
    results.push(result);
    if (result.ok && result.patches.length > 0) {
      bytes = result.bytes;
      state = analyseEdited(state, result, lookup);
      for (const name of result.fallbacks) {
        used.add(name);
      }
    }
  }
  return { bytes, state, results, fallbacks: [...used] };
}
