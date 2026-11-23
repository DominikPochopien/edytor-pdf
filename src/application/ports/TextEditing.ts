import type { DocumentId } from '../../domain/document';
import type { Rect } from '../../domain/geometry';
import type { EditableBlock } from '../../domain/objects';

/** Reading and replacing text that is already in the PDF. */
export interface PdfTextEditing {
  /** Paragraphs and lines of text on a page (display space). */
  getEditableText(id: DocumentId, pageIndex: number): Promise<readonly EditableBlock[]>;
  /** Whether the original text inside `rects` (PDF space) can be deleted when saving. */
  canRemoveText(id: DocumentId, pageIndex: number, rects: readonly Rect[]): Promise<boolean>;
  /** The font file the PDF embeds under this name, if it is TrueType/OpenType. */
  getEmbeddedFont(id: DocumentId, pageIndex: number, fontName: string): Promise<Uint8Array | null>;
}
