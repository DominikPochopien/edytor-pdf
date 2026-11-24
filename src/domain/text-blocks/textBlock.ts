import type { DisplayFrame, HexColor, TextAlign } from '../objects';

/** Where the text comes from: a box added by the user or the PDF's own content. */
export type TextBlockSource = 'user' | 'pdf';

/** Identifier of a text block: an ObjectId for user text, `pdf:<page>:<key>` for PDF text. */
export type TextBlockId = string;

/** A property that differs inside the block (shown as "—"). */
export interface Mixed {
  readonly kind: 'mixed';
}
export const MIXED: Mixed = Object.freeze({ kind: 'mixed' });

/** The real state of the text of a block; MIXED where its characters differ. */
export interface TextBlockStyle {
  /** Font name as shown to the user (PDF: the font of the file, subset prefix removed). */
  readonly font: string | Mixed;
  readonly fontSize: number | Mixed;
  readonly color: HexColor | Mixed | null;
  readonly bold: boolean | Mixed;
  readonly italic: boolean | Mixed;
  readonly underline: boolean | Mixed;
  readonly align: TextAlign | Mixed | null;
  readonly lineHeight: number | Mixed | null;
}

/**
 * Text as the editor shows it, whatever its source. Selection, moving, the panel, the toolbar,
 * Undo and shortcuts work with this interface only; each source has its own adapter.
 */
export interface TextBlock {
  readonly id: TextBlockId;
  readonly source: TextBlockSource;
  readonly pageIndex: number;
  /** Box around the text in display space (rotated with it). */
  readonly frame: DisplayFrame;
  readonly text: string;
  readonly style: TextBlockStyle;
  /** PDF text: the font of the file it is written in (several: MIXED). */
  readonly originalFont: string | Mixed | null;
}

const PDF_PREFIX = 'pdf:';

export function pdfBlockId(pageIndex: number, key: number): TextBlockId {
  return `${PDF_PREFIX}${pageIndex}:${key}`;
}

export function isPdfBlockId(id: string): boolean {
  return id.startsWith(PDF_PREFIX);
}

/** Page and key of a PDF block id, or null for other ids. */
export function parsePdfBlockId(id: string): { pageIndex: number; key: number } | null {
  if (!isPdfBlockId(id)) {
    return null;
  }
  const [page, key] = id.slice(PDF_PREFIX.length).split(':').map(Number);
  return page === undefined ||
    key === undefined ||
    !Number.isInteger(page) ||
    !Number.isInteger(key)
    ? null
    : { pageIndex: page, key };
}

/** One value when all are equal, MIXED otherwise (null for none). */
export function common<T>(values: readonly T[]): T | Mixed | null {
  const [first] = values;
  if (first === undefined) {
    return null;
  }
  return values.every((v) => v === first) ? first : MIXED;
}
