import type { PageInfo } from '../../domain/document';
import type { EditModel } from '../../domain/objects';
import type { TextBlock, TextBlockId, TextBlockSource } from '../../domain/text-blocks';
import type { Command } from '../commands';
import type { PageTextView } from './TextEditing';

/**
 * Text of one source (user boxes or the PDF's own text) seen as TextBlocks. The editor never
 * asks where text comes from: it asks the adapter that owns the id. A new source is a new
 * adapter; nothing else changes.
 */
export interface TextBlockAdapter {
  readonly source: TextBlockSource;
  /** Whether the id belongs to this source. */
  owns(id: TextBlockId): boolean;
  blocksOnPage(pageIndex: number): readonly TextBlock[];
  block(id: TextBlockId): TextBlock | null;
  /**
   * A command moving the given ids of this source by (dx, dy) display points; null when nothing
   * moves. `now` (ms) lets consecutive arrow-key moves become one Undo step (null: a drag).
   */
  move(ids: readonly TextBlockId[], dx: number, dy: number, now: number | null): Command | null;
}

/** What the adapters read: the edit model and the PDF text models loaded so far. */
export interface TextBlockContext {
  readonly model: EditModel;
  readonly views: Readonly<Record<number, PageTextView>>;
  readonly pages: (pageIndex: number) => PageInfo | undefined;
}

/** All text sources of the editor, for the current state (made in the composition root). */
export type TextBlockAdapters = (context: TextBlockContext) => readonly TextBlockAdapter[];
