import type { DocumentId } from '../../domain/document';
import type { Point } from '../../domain/geometry';
import type { PageTextOp, Script } from '../../domain/pdf-text';

/** Corners in display space: bottom-left, bottom-right, top-right, top-left (of the text). */
export type Quad = readonly [Point, Point, Point, Point];

/** One editable position of a line: a glyph of the PDF or a space read from a gap. */
export interface TextUnitView {
  readonly kind: 'glyph' | 'space';
  /** Index of the glyph in the page's content (stable while text is only moved), or null. */
  readonly glyph: number | null;
  readonly text: string;
  /** A glyph without known meaning: kept as it is, can be deleted but is never guessed. */
  readonly atomic: boolean;
  readonly script: Script;
  /** Part of a stacked fraction (copied as (numerator)/(denominator)), or null. */
  readonly fraction: { readonly id: number; readonly part: 'numerator' | 'denominator' } | null;
  /** Distance along the line (points) where the unit starts and ends. */
  readonly start: number;
  readonly end: number;
  readonly quad: Quad;
  /** Baseline of the unit above the line's baseline (points; scripts and fractions differ). */
  readonly baseline: number;
  /** Font size of the unit (points). */
  readonly size: number;
  /** Font name from the PDF (subset prefix removed). */
  readonly font: string;
  /** The font is a TeX font (Computer/Latin Modern, AMS). */
  readonly tex: boolean;
  /** Written with a bundled fallback font (the original font lacked the character). */
  readonly fallback: boolean;
  /** Fill colour of the glyph (#rrggbb), or null when it is not a plain gray/RGB/CMYK colour. */
  readonly color: string | null;
}

export interface TextLineView {
  readonly index: number;
  readonly block: number;
  /** Start of the main baseline (display space) and unit vectors along it and up from it. */
  readonly origin: Point;
  readonly along: Point;
  readonly up: Point;
  /** Direction of the glyphs' vertical strokes (tilted for slanted text). */
  readonly side: Point;
  /** Main font size of the line (points). */
  readonly em: number;
  /** All glyphs are invisible (an OCR layer over a picture). */
  readonly invisible: boolean;
  /** Text as copied (Unicode scripts: b², x₁,₂). */
  readonly text: string;
  readonly quad: Quad;
  readonly units: readonly TextUnitView[];
}

export interface TextBlockView {
  readonly index: number;
  /** Lowest glyph index of the block: identifies it across moves (see TextTransform). */
  readonly key: number;
  readonly lines: readonly number[];
  readonly quad: Quad;
}

export interface PageTextView {
  readonly pageIndex: number;
  /** Number of edits applied to the page. */
  readonly edits: number;
  readonly lines: readonly TextLineView[];
  readonly blocks: readonly TextBlockView[];
}

export interface TextEditOutcome {
  readonly ok: boolean;
  /** Characters that went to a fallback font. */
  readonly fallbackText: string;
  readonly reason: string | null;
}

export interface TextEditsResult {
  readonly view: PageTextView;
  /** Result of the last edit (null when there are none). */
  readonly last: TextEditOutcome | null;
}

/** Editing the PDF's own text in place (glyph level, see ADR-002). */
export interface PdfTextEditing {
  getTextModel(id: DocumentId, pageIndex: number): Promise<PageTextView>;
  /** Sets the edits of a page (in order); the document then renders and searches the result. */
  setPageTextEdits(
    id: DocumentId,
    pageIndex: number,
    edits: readonly PageTextOp[],
  ): Promise<TextEditsResult>;
}
