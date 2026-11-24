import type { Matrix, Point } from '../geometry';
import { applyToPoint, IDENTITY, multiply, translate } from '../geometry';
import type { Operand, Operation, ParsedContent } from '../pdf-content';
import type { PdfFontData } from './font';
import { glyphWidth, readCode, SPACE_CODE, unicodeOf, verticalMetrics } from './font';

/** Where a glyph's code is written in the content stream. */
export interface GlyphSource {
  /** Index of the text-showing operation (Tj, TJ, ', "). */
  readonly operation: number;
  /** Index of the string inside a TJ array (0 for Tj, ', "). */
  readonly element: number;
  /** Offset and length of the code in the decoded string bytes. */
  readonly byteOffset: number;
  readonly byteLength: number;
  /** Positioning operation (Td, TD, Tm, T*) since the previous text-showing operation, if any. */
  readonly positionedBy: number | null;
}

export interface PageGlyph {
  readonly index: number;
  readonly code: number;
  /** Unicode text, or null for a glyph without known meaning (kept as an atomic token). */
  readonly unicode: string | null;
  /** Font resource name (key in /Resources /Font). */
  readonly font: string;
  readonly fontSize: number;
  /** Text space (1 unit = 1 em, after Tz and Ts) → user space: [Tfs·Th 0 0 Tfs 0 Ts] × Tm × CTM. */
  readonly matrix: Matrix;
  readonly textMatrix: Matrix;
  readonly ctm: Matrix;
  /** Glyph origin in user space (PDF coordinates). */
  readonly origin: Point;
  /** Displacement to the next glyph (user space). */
  readonly advance: Point;
  /** Glyph box corners in user space: bottom-left, bottom-right, top-right, top-left. */
  readonly quad: readonly [Point, Point, Point, Point];
  readonly renderMode: number;
  readonly fill: readonly number[];
  readonly charSpacing: number;
  readonly wordSpacing: number;
  readonly horizontalScale: number;
  readonly leading: number;
  readonly rise: number;
  readonly vertical: boolean;
  readonly source: GlyphSource;
}

/** A straight stroked segment or a filled rectangle: candidates for fraction and root bars. */
export interface PageRule {
  readonly from: Point;
  readonly to: Point;
  /** Thickness in user space. */
  readonly thickness: number;
  /** Operations whose operands give the geometry (m and l, or re). */
  readonly operations: readonly number[];
  /** The painting operation (S, f…), replaced by "n" to remove the rule. */
  readonly paintOperation: number;
  readonly ctm: Matrix;
  readonly kind: 'stroke' | 'rect';
}

export interface PageText {
  readonly glyphs: readonly PageGlyph[];
  readonly rules: readonly PageRule[];
  /** Fonts that could not be read (their text is not part of the model). */
  readonly missingFonts: readonly string[];
}

export type FontLookup = (resourceName: string) => PdfFontData | null;

interface TextState {
  charSpacing: number;
  wordSpacing: number;
  horizontalScale: number;
  leading: number;
  font: string | null;
  fontSize: number;
  renderMode: number;
  rise: number;
}

interface GraphicsState {
  ctm: Matrix;
  fill: readonly number[];
  lineWidth: number;
  text: TextState;
}

const POSITIONING = new Set(['Td', 'TD', 'Tm', 'T*']);
const DEFAULT_RISE_BOX = { ascent: 800, descent: -200 };
const PERCENT = 100;
const THOUSAND = 1000;
const RECT_OPERANDS = 4;
const TM_OPERANDS = 6;
/** The " operator: aw ac string. */
const QUOTE_STRING_OPERAND = 2;

function numbers(operands: readonly Operand[]): number[] {
  return operands.map((o) => (o.kind === 'number' ? o.value : 0));
}

function clone(state: GraphicsState): GraphicsState {
  return { ...state, text: { ...state.text } };
}

class Interpreter {
  private state: GraphicsState = {
    ctm: IDENTITY,
    fill: [0],
    lineWidth: 1,
    text: {
      charSpacing: 0,
      wordSpacing: 0,
      horizontalScale: 1,
      leading: 0,
      font: null,
      fontSize: 0,
      renderMode: 0,
      rise: 0,
    },
  };
  private readonly stack: GraphicsState[] = [];
  private textMatrix: Matrix = IDENTITY;
  private lineMatrix: Matrix = IDENTITY;
  private positionedBy: number | null = null;
  private readonly glyphs: PageGlyph[] = [];
  private readonly rules: PageRule[] = [];
  private readonly missing = new Set<string>();
  private path: { start: Point | null; current: Point | null; ops: number[] } = {
    start: null,
    current: null,
    ops: [],
  };
  private pathSegments: { from: Point; to: Point; ops: number[] }[] = [];
  private pathRects: { corners: Point[]; ops: number[] }[] = [];

  constructor(private readonly fonts: FontLookup) {}

  run(content: ParsedContent): PageText {
    for (const operation of content.operations) {
      this.execute(operation);
    }
    return { glyphs: this.glyphs, rules: this.rules, missingFonts: [...this.missing] };
  }

  private execute(op: Operation): void {
    const n = numbers(op.operands);
    const text = this.state.text;
    switch (op.operator) {
      case 'q':
        this.stack.push(clone(this.state));
        break;
      case 'Q':
        this.state = this.stack.pop() ?? this.state;
        break;
      case 'cm':
        if (n.length >= TM_OPERANDS) {
          this.state.ctm = multiply(n.slice(0, TM_OPERANDS) as unknown as Matrix, this.state.ctm);
        }
        break;
      case 'w':
        this.state.lineWidth = n[0] ?? 1;
        break;
      case 'g':
      case 'rg':
      case 'k':
      case 'sc':
      case 'scn':
        this.state.fill = n;
        break;
      case 'BT':
        this.textMatrix = IDENTITY;
        this.lineMatrix = IDENTITY;
        this.positionedBy = null;
        break;
      case 'ET':
        break;
      case 'Tc':
        text.charSpacing = n[0] ?? 0;
        break;
      case 'Tw':
        text.wordSpacing = n[0] ?? 0;
        break;
      case 'Tz':
        text.horizontalScale = (n[0] ?? PERCENT) / PERCENT;
        break;
      case 'TL':
        text.leading = n[0] ?? 0;
        break;
      case 'Ts':
        text.rise = n[0] ?? 0;
        break;
      case 'Tr':
        text.renderMode = n[0] ?? 0;
        break;
      case 'Tf': {
        const [name] = op.operands;
        text.font = name?.kind === 'name' ? name.value : null;
        text.fontSize = n[1] ?? 0;
        break;
      }
      case 'Td':
        this.moveLine(n[0] ?? 0, n[1] ?? 0, op.index);
        break;
      case 'TD':
        text.leading = -(n[1] ?? 0);
        this.moveLine(n[0] ?? 0, n[1] ?? 0, op.index);
        break;
      case 'Tm':
        this.lineMatrix = n.slice(0, TM_OPERANDS) as unknown as Matrix;
        this.textMatrix = this.lineMatrix;
        this.positionedBy = op.index;
        break;
      case 'T*':
        this.moveLine(0, -text.leading, op.index);
        break;
      case 'Tj':
        this.show(op.operands.slice(0, 1), op.index);
        break;
      case "'":
        this.moveLine(0, -text.leading, op.index);
        this.show(op.operands.slice(0, 1), op.index);
        break;
      case '"':
        text.wordSpacing = n[0] ?? 0;
        text.charSpacing = n[1] ?? 0;
        this.moveLine(0, -text.leading, op.index);
        this.show(op.operands.slice(QUOTE_STRING_OPERAND, QUOTE_STRING_OPERAND + 1), op.index);
        break;
      case 'TJ': {
        const [array] = op.operands;
        this.show(array?.kind === 'array' ? array.items : [], op.index);
        break;
      }
      case 'm':
        this.path.start = this.toUser(n[0] ?? 0, n[1] ?? 0);
        this.path.current = this.path.start;
        this.path.ops = [op.index];
        break;
      case 'l': {
        const to = this.toUser(n[0] ?? 0, n[1] ?? 0);
        if (this.path.current !== null) {
          this.pathSegments.push({
            from: this.path.current,
            to,
            ops: [...this.path.ops, op.index],
          });
        }
        this.path.current = to;
        break;
      }
      case 're':
        if (n.length >= RECT_OPERANDS) {
          const [x = 0, y = 0, w = 0, h = 0] = n;
          this.pathRects.push({
            corners: [
              this.toUser(x, y),
              this.toUser(x + w, y),
              this.toUser(x + w, y + h),
              this.toUser(x, y + h),
            ],
            ops: [op.index],
          });
        }
        break;
      case 'c':
      case 'v':
      case 'y':
      case 'h':
        // Curves are never bars; the path is not a simple rule any more.
        this.pathSegments = [];
        this.path.current = null;
        break;
      case 'S':
      case 's':
        this.finishPath('stroke', op.index);
        break;
      case 'f':
      case 'F':
      case 'f*':
      case 'B':
      case 'B*':
      case 'b':
      case 'b*':
        this.finishPath('fill', op.index);
        break;
      case 'n':
        this.finishPath(null, op.index);
        break;
      default:
        break;
    }
  }

  private toUser(x: number, y: number): Point {
    return applyToPoint(this.state.ctm, { x, y });
  }

  private finishPath(paint: 'stroke' | 'fill' | null, paintOperation: number): void {
    if (paint === 'stroke' && this.pathSegments.length === 1) {
      const [segment] = this.pathSegments;
      if (segment !== undefined) {
        const [a, b, c, d] = this.state.ctm;
        const scale = Math.sqrt(Math.abs(a * d - b * c));
        this.rules.push({
          from: segment.from,
          to: segment.to,
          thickness: this.state.lineWidth * scale,
          operations: segment.ops,
          paintOperation,
          ctm: this.state.ctm,
          kind: 'stroke',
        });
      }
    }
    if (paint === 'fill' && this.pathRects.length === 1 && this.pathSegments.length === 0) {
      const [rect] = this.pathRects;
      if (rect !== undefined) {
        const [p0, p1, , p3] = rect.corners;
        if (p0 !== undefined && p1 !== undefined && p3 !== undefined) {
          const lengthA = Math.hypot(p1.x - p0.x, p1.y - p0.y);
          const lengthB = Math.hypot(p3.x - p0.x, p3.y - p0.y);
          // The long side is the rule, the short side its thickness.
          const along = lengthA >= lengthB;
          const mid = (p: Point, q: Point): Point => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
          const p2 = rect.corners[2] ?? p0;
          this.rules.push({
            from: along ? mid(p0, p3) : mid(p0, p1),
            to: along ? mid(p1, p2) : mid(p3, p2),
            thickness: Math.min(lengthA, lengthB),
            operations: rect.ops,
            paintOperation,
            ctm: this.state.ctm,
            kind: 'rect',
          });
        }
      }
    }
    this.pathSegments = [];
    this.pathRects = [];
    this.path = { start: null, current: null, ops: [] };
  }

  private moveLine(tx: number, ty: number, index: number): void {
    this.lineMatrix = multiply(translate(tx, ty), this.lineMatrix);
    this.textMatrix = this.lineMatrix;
    this.positionedBy = index;
  }

  private show(items: readonly Operand[], operation: number): void {
    const text = this.state.text;
    const font = text.font === null ? null : this.fonts(text.font);
    if (font === null) {
      if (text.font !== null) {
        this.missing.add(text.font);
      }
      this.positionedBy = null;
      return;
    }
    const size = text.fontSize;
    const th = text.horizontalScale;
    const [fa, , , fd] = font.fontMatrix;
    let element = 0;
    for (const item of items) {
      if (item.kind === 'number') {
        const shift = (-item.value / THOUSAND) * size;
        this.textMatrix = multiply(
          font.vertical ? translate(0, shift) : translate(shift * th, 0),
          this.textMatrix,
        );
        element++;
        continue;
      }
      if (item.kind !== 'string') {
        element++;
        continue;
      }
      let offset = 0;
      while (offset < item.bytes.length) {
        const [code, length] = readCode(font, item.bytes, offset);
        const params: Matrix = [size * th, 0, 0, size, 0, text.rise];
        const textMatrix = this.textMatrix;
        const matrix = multiply(multiply(params, textMatrix), this.state.ctm);
        const width = glyphWidth(font, code) * fa;
        const spacing =
          text.charSpacing + (length === 1 && code === SPACE_CODE ? text.wordSpacing : 0);
        let advanceText: Matrix;
        let glyphOrigin: Matrix = textMatrix;
        if (font.vertical) {
          const [w1, vx, vy] = verticalMetrics(font, code);
          // The glyph is drawn displaced by the position vector (vx, vy).
          glyphOrigin = multiply(translate(-vx * fa * size, -vy * fd * size), textMatrix);
          advanceText = translate(0, w1 * fd * size + spacing);
        } else {
          advanceText = translate((width * size + spacing) * th, 0);
        }
        const nextMatrix = multiply(advanceText, textMatrix);
        const origin = applyToPoint(multiply(multiply(params, glyphOrigin), this.state.ctm), {
          x: 0,
          y: 0,
        });
        // The advance is measured between pen positions (a vertical glyph is drawn displaced
        // from the pen by its position vector, the pen itself moves by w1).
        const pen = applyToPoint(multiply(multiply(params, textMatrix), this.state.ctm), {
          x: 0,
          y: 0,
        });
        const nextPen = applyToPoint(multiply(multiply(params, nextMatrix), this.state.ctm), {
          x: 0,
          y: 0,
        });
        const boxMatrix = multiply(multiply(params, glyphOrigin), this.state.ctm);
        const ascent = (font.ascent || DEFAULT_RISE_BOX.ascent) * fd;
        const descent = (font.descent || DEFAULT_RISE_BOX.descent) * fd;
        this.glyphs.push({
          index: this.glyphs.length,
          code,
          unicode: unicodeOf(font, code),
          font: text.font ?? '',
          fontSize: size,
          matrix,
          textMatrix,
          ctm: this.state.ctm,
          origin,
          advance: { x: nextPen.x - pen.x, y: nextPen.y - pen.y },
          quad: [
            applyToPoint(boxMatrix, { x: 0, y: descent }),
            applyToPoint(boxMatrix, { x: width, y: descent }),
            applyToPoint(boxMatrix, { x: width, y: ascent }),
            applyToPoint(boxMatrix, { x: 0, y: ascent }),
          ],
          renderMode: text.renderMode,
          fill: this.state.fill,
          charSpacing: text.charSpacing,
          wordSpacing: text.wordSpacing,
          horizontalScale: th,
          leading: text.leading,
          rise: text.rise,
          vertical: font.vertical,
          source: {
            operation,
            element,
            byteOffset: offset,
            byteLength: length,
            positionedBy: offset === 0 && element === firstString(items) ? this.positionedBy : null,
          },
        });
        this.textMatrix = nextMatrix;
        offset += length;
      }
      element++;
    }
    this.positionedBy = null;
  }
}

function firstString(items: readonly Operand[]): number {
  return items.findIndex((item) => item.kind === 'string' && item.bytes.length > 0);
}

/** Glyphs (with positions, styles and sources) and simple rules of a content stream. */
export function interpretText(content: ParsedContent, fonts: FontLookup): PageText {
  return new Interpreter(fonts).run(content);
}

export { POSITIONING };
