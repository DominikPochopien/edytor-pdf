import type { EditModel, PageTextEdit } from '../../domain/objects';
import type { PageTextOp } from '../../domain/pdf-text';
import type { Command } from './Command';

/** One change of the page's own text (characters typed, deleted or replaced). */
export class TextEditCommand implements Command {
  readonly label = 'edit-text' as const;
  private readonly entry: PageTextEdit;

  constructor(pageIndex: number, edit: PageTextOp) {
    this.entry = { pageIndex, edit };
  }

  apply(model: EditModel): EditModel {
    return { ...model, textEdits: [...model.textEdits, this.entry] };
  }

  revert(model: EditModel): EditModel {
    const at = model.textEdits.lastIndexOf(this.entry);
    return at < 0
      ? model
      : {
          ...model,
          textEdits: [...model.textEdits.slice(0, at), ...model.textEdits.slice(at + 1)],
        };
  }
}

/**
 * Moves (or rotates) blocks of the page's own text: one transform per page. With `merge`,
 * consecutive moves of the same blocks within the window become one Undo step.
 */
export class TextTransformCommand implements Command {
  readonly label = 'move' as const;

  constructor(
    private readonly entries: readonly PageTextEdit[],
    private readonly merge?: {
      readonly key: string;
      readonly at: number;
      readonly windowMs: number;
    },
  ) {}

  apply(model: EditModel): EditModel {
    return { ...model, textEdits: [...model.textEdits, ...this.entries] };
  }

  revert(model: EditModel): EditModel {
    let textEdits = model.textEdits;
    for (const entry of [...this.entries].reverse()) {
      const at = textEdits.lastIndexOf(entry);
      if (at >= 0) {
        textEdits = [...textEdits.slice(0, at), ...textEdits.slice(at + 1)];
      }
    }
    return textEdits === model.textEdits ? model : { ...model, textEdits };
  }

  mergeWith(next: Command): Command | null {
    if (!(next instanceof TextTransformCommand)) {
      return null;
    }
    const mine = this.merge;
    const theirs = next.merge;
    return mine !== undefined && theirs?.key === mine.key && theirs.at - mine.at <= mine.windowMs
      ? new TextTransformCommand([...this.entries, ...next.entries], theirs)
      : null;
  }
}
