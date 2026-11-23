import type { DocumentId, PageInfo } from '../../domain/document';
import type { FontMatch } from '../../domain/fonts';
import { matchFont } from '../../domain/fonts';
import type { Rect } from '../../domain/geometry';
import { applyToRect, invert, pdfToDisplayMatrix } from '../../domain/geometry';
import type {
  EditableLine,
  EditModel,
  HexColor,
  ObjectId,
  TextObject,
  TextReplacement,
  TextStyle,
} from '../../domain/objects';
import {
  baselineGap,
  baselineOffset,
  displayToFrame,
  findObject,
  guessAlignment,
  joinParagraph,
  LINE_BOX_FACTOR,
  REQUIRED_CHARACTERS,
} from '../../domain/objects';
import type { Command } from '../commands';
import { AddObjectsCommand, UpdateObjectsCommand } from '../commands';
import type { FontInspector, FontProvider, PdfTextEditing, TextLayoutEngine } from '../ports';
import type { IdGenerator, PageLookup } from './objectEditing';
import { DEFAULT_TEXT_STYLE, relayoutText } from './textEditing';

/** Line spacing read from a paragraph is kept within these limits. */
const MIN_LINE_HEIGHT = 0.8;
const MAX_LINE_HEIGHT = 3;
/**
 * A single line gets this much extra width (fraction of the font size), so that a slightly
 * wider substitute font does not wrap the last word.
 */
const SINGLE_LINE_SLACK = 2;

/** The font chosen for the new text. */
export interface ReplacementFont {
  readonly family: string;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly status: TextReplacement['font'];
  readonly missing: string;
  readonly embeddedCharacters?: string;
  readonly substitute: FontMatch;
}

export interface ReplacementFontDeps {
  readonly engine: PdfTextEditing;
  readonly inspector: FontInspector;
  readonly fonts: FontProvider;
}

function uniqueCharacters(text: string): string {
  return [...new Set(Array.from(text))].join('');
}

/** Characters of `text` (spaces and line breaks aside) that `available` does not contain. */
export function missingCharacters(text: string, available: string): string {
  const have = new Set(Array.from(available));
  return uniqueCharacters(text.replace(/\s/gu, ''))
    .split('')
    .filter((c) => !have.has(c))
    .join('');
}

/**
 * Uses the font embedded in the PDF when it is a complete TrueType/OpenType font with all
 * needed characters; otherwise picks the most similar bundled font. Subsets (typical for LaTeX)
 * and Type 1 fonts end up with the substitute.
 */
export async function chooseReplacementFont(
  id: DocumentId,
  pageIndex: number,
  line: EditableLine,
  deps: ReplacementFontDeps,
): Promise<ReplacementFont> {
  const substitute = matchFont({
    name: line.fontName,
    serif: line.serif,
    monospace: line.monospace,
    bold: line.bold,
    italic: line.italic,
  });
  const fallback = (status: ReplacementFont['status'], missing: string): ReplacementFont => ({
    ...substitute,
    status,
    missing,
    substitute,
  });
  const bytes = await deps.engine.getEmbeddedFont(id, pageIndex, line.fontName);
  if (bytes === null) {
    return fallback('unusable', '');
  }
  const required = uniqueCharacters(REQUIRED_CHARACTERS + line.text);
  const check = await deps.inspector.inspectFont(bytes, required);
  if (!check.valid) {
    return fallback('unusable', '');
  }
  if (check.missing.trim() !== '') {
    return fallback('missing-glyphs', check.missing.replace(/\s/gu, ''));
  }
  try {
    const family = await deps.fonts.addFamily(
      line.fontName,
      [{ style: 'regular', bytes }],
      'embedded',
    );
    return {
      family: family.id,
      bold: false,
      italic: false,
      status: 'embedded',
      missing: '',
      embeddedCharacters: required,
      substitute,
    };
  } catch {
    // The browser refused the font file (e.g. a damaged subset).
    return fallback('unusable', '');
  }
}

export interface ReplacementRequest {
  readonly page: PageInfo;
  /** The lines to replace: one line or all lines of a paragraph (display space). */
  readonly lines: readonly EditableLine[];
  readonly removal: TextReplacement['removal'];
  readonly background: HexColor;
  readonly font: ReplacementFont;
}

export function displayRectToPdf(rect: Rect, page: PageInfo): Rect {
  return applyToRect(invert(pdfToDisplayMatrix(page.cropBox, page.rotation)), rect);
}

export function pdfRectToDisplay(rect: Rect, page: PageInfo): Rect {
  return applyToRect(pdfToDisplayMatrix(page.cropBox, page.rotation), rect);
}

function union(rects: readonly Rect[]): Rect {
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.width));
  const y1 = Math.max(...rects.map((r) => r.y + r.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Text, style and frame of a new text box that sits exactly where the original text was. */
export function buildReplacement(
  request: ReplacementRequest,
  layout: TextLayoutEngine,
  newId: IdGenerator,
): TextObject | null {
  const { page, lines, font } = request;
  const [first] = lines;
  if (first === undefined) {
    return null;
  }
  const multiline = lines.length > 1;
  const text = multiline ? joinParagraph(lines.map((l) => l.text)) : first.text;
  const box = union(lines.map((l) => l.bbox));
  const gap = baselineGap(lines);
  const lineHeight =
    gap === null
      ? DEFAULT_TEXT_STYLE.lineHeight
      : Math.min(
          MAX_LINE_HEIGHT,
          Math.max(MIN_LINE_HEIGHT, gap / (first.fontSize * LINE_BOX_FACTOR)),
        );
  const style: TextStyle = {
    ...DEFAULT_TEXT_STYLE,
    fontFamily: font.family,
    fontSize: first.fontSize,
    color: first.color,
    bold: font.bold,
    italic: font.italic,
    align: multiline ? guessAlignment({ lines, bbox: box }) : 'left',
    lineHeight,
  };
  const left = Math.min(...lines.map((l) => l.origin.x));
  const right = box.x + box.width;
  let width = right - left;
  if (!multiline) {
    const natural = Math.max(
      0,
      ...layout.layout(text, style, Number.MAX_SAFE_INTEGER).lines.map((l) => l.width),
    );
    width = Math.max(width, natural) + SINGLE_LINE_SLACK * first.fontSize;
  }
  const { height } = layout.layout(text, style, width);
  const top = first.origin.y - baselineOffset(style.fontSize, style.lineHeight, 0);
  const replaces: TextReplacement = {
    rects: lines.map((l) => displayRectToPdf(l.bbox, page)),
    originalText: text,
    originalFont: first.fontName,
    removal: request.removal,
    background: request.background,
    font: font.status,
    missing: font.missing,
    substitute: font.substitute,
    mixed: lines.some((l) => l.mixed),
    ...(font.embeddedCharacters === undefined
      ? {}
      : { embeddedCharacters: font.embeddedCharacters }),
  };
  return {
    id: newId(),
    kind: 'text',
    pageIndex: page.index,
    frame: displayToFrame(
      { center: { x: left + width / 2, y: top + height / 2 }, width, height, angle: 0 },
      page,
    ),
    opacity: 1,
    text,
    style,
    replaces,
  };
}

export function createReplacement(
  request: ReplacementRequest,
  layout: TextLayoutEngine,
  newId: IdGenerator,
): Command | null {
  const object = buildReplacement(request, layout, newId);
  return object === null ? null : new AddObjectsCommand([object], 'edit-text');
}

/**
 * When the user typed characters the embedded font does not have, the text switches to the
 * substitute font. Returns the changed object, or null when nothing has to change.
 */
export function substituteIfMissing(object: TextObject, text: string): TextObject | null {
  const replaces = object.replaces;
  if (replaces?.font !== 'embedded' || replaces.embeddedCharacters === undefined) {
    return null;
  }
  const missing = missingCharacters(text, replaces.embeddedCharacters);
  if (missing === '') {
    return null;
  }
  return {
    ...object,
    style: {
      ...object.style,
      fontFamily: replaces.substitute.family,
      bold: replaces.substitute.bold,
      italic: replaces.substitute.italic,
    },
    replaces: { ...replaces, font: 'missing-glyphs', missing },
  };
}

/** Whether finishing the edit of `id` with `text` needs the substitute font (see above). */
export function needsSubstitute(model: EditModel, id: ObjectId, text: string): TextObject | null {
  const object = findObject(model, id);
  return object?.kind === 'text' ? substituteIfMissing(object, text) : null;
}

/** Finishes an edit that needs the substitute font: new text, new font, new height. */
export function editWithSubstitute(
  model: EditModel,
  id: ObjectId,
  text: string,
  pages: PageLookup,
  layout: TextLayoutEngine,
): Command | null {
  const object = findObject(model, id);
  const page = object === undefined ? undefined : pages(object.pageIndex);
  const switched = object?.kind === 'text' ? substituteIfMissing(object, text) : null;
  if (object === undefined || page === undefined || switched === null) {
    return null;
  }
  return new UpdateObjectsCommand(
    [object],
    [relayoutText({ ...switched, text }, page, layout, {})],
    'edit-text',
  );
}

/** Lines of `lines` not already replaced by a text object on the page (overlap test). */
export function replaceableLines(
  lines: readonly EditableLine[],
  objects: readonly TextObject[],
  page: PageInfo,
): EditableLine[] {
  const taken = objects.flatMap((o) =>
    o.pageIndex === page.index && o.replaces !== undefined
      ? o.replaces.rects.map((r) => pdfRectToDisplay(r, page))
      : [],
  );
  return lines.filter(
    (line) =>
      !taken.some((rect) => {
        const cx = line.bbox.x + line.bbox.width / 2;
        const cy = line.bbox.y + line.bbox.height / 2;
        return (
          cx >= rect.x && cx <= rect.x + rect.width && cy >= rect.y && cy <= rect.y + rect.height
        );
      }),
  );
}
