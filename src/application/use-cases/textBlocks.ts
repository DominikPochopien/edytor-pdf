import type { Command } from '../commands';
import { combine } from '../commands';
import type { TextBlockAdapter } from '../ports';
import type { TextBlock, TextBlockId } from '../../domain/text-blocks';

/** The adapter that owns an id (null: none, e.g. a stale id). */
export function adapterFor(
  adapters: readonly TextBlockAdapter[],
  id: TextBlockId,
): TextBlockAdapter | null {
  return adapters.find((a) => a.owns(id)) ?? null;
}

export function findBlock(
  adapters: readonly TextBlockAdapter[],
  id: TextBlockId,
): TextBlock | null {
  return adapterFor(adapters, id)?.block(id) ?? null;
}

/**
 * Moves a selection that may mix sources (PDF text, added text, drawings) by (dx, dy) display
 * points, as one Undo step.
 */
export function moveSelection(
  adapters: readonly TextBlockAdapter[],
  ids: readonly TextBlockId[],
  dx: number,
  dy: number,
  now: number | null,
): Command | null {
  const commands = adapters.map((adapter) => {
    const owned = ids.filter((id) => adapter.owns(id));
    return owned.length === 0 ? null : adapter.move(owned, dx, dy, now);
  });
  return combine(commands, 'move');
}

/** Moves one block so that its frame's centre lands at `x`, `y` (display space). */
export function moveBlockTo(
  adapters: readonly TextBlockAdapter[],
  id: TextBlockId,
  center: { readonly x: number; readonly y: number },
): Command | null {
  const block = findBlock(adapters, id);
  if (block === null) {
    return null;
  }
  return moveSelection(
    adapters,
    [id],
    center.x - block.frame.center.x,
    center.y - block.frame.center.y,
    null,
  );
}
