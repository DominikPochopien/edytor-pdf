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
