import type { LayerFonts, TextBlockAdapter } from '../../application/ports';
import type { PageLookup } from '../../application/use-cases';
import { nudgeObjects } from '../../application/use-cases';
import type { EditModel } from '../../domain/objects';
import { findObject, frameToDisplay } from '../../domain/objects';
import type { TextBlock } from '../../domain/text-blocks';

/** Text boxes added by the user as TextBlocks; moving any added object uses the object model. */
export function userTextBlocks(
  model: EditModel,
  pages: PageLookup,
  fonts: Pick<LayerFonts, 'family'>,
): TextBlockAdapter {
  const toBlock = (id: string): TextBlock | null => {
    const object = findObject(model, id);
    const page = object === undefined ? undefined : pages(object.pageIndex);
    if (object?.kind !== 'text' || page === undefined) {
      return null;
    }
    const { style } = object;
    return {
      id: object.id,
      source: 'user',
      pageIndex: object.pageIndex,
      frame: frameToDisplay(object.frame, page),
      text: object.text,
      style: {
        font: fonts.family(style.fontFamily)?.name ?? style.fontFamily,
        fontSize: style.fontSize,
        color: style.color,
        bold: style.bold,
        italic: style.italic,
        underline: style.underline,
        align: style.align,
        lineHeight: style.lineHeight,
      },
      originalFont: null,
    };
  };
  return {
    source: 'user',
    owns: (id) => findObject(model, id) !== undefined,
    blocksOnPage: (pageIndex) =>
      model.objects
        .filter((o) => o.pageIndex === pageIndex && o.kind === 'text')
        .flatMap((o) => toBlock(o.id) ?? []),
    block: toBlock,
    move: (ids, dx, dy, now) => nudgeObjects(model, ids, pages, dx, dy, now),
  };
}
