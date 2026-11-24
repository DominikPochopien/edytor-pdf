import type { EditModel } from '../../domain/objects';
import type { Command, CommandLabel } from './Command';

/** Several commands as one Undo step (e.g. moving PDF text and added objects together). */
export class CompositeCommand implements Command {
  constructor(
    readonly commands: readonly Command[],
    readonly label: CommandLabel,
  ) {}

  apply(model: EditModel): EditModel {
    return this.commands.reduce((m, command) => command.apply(m), model);
  }

  revert(model: EditModel): EditModel {
    return this.commands.reduceRight((m, command) => command.revert(m), model);
  }

  /** Merges part by part (every part must merge with its counterpart). */
  mergeWith(next: Command): Command | null {
    if (!(next instanceof CompositeCommand) || next.commands.length !== this.commands.length) {
      return null;
    }
    const merged: Command[] = [];
    for (const [i, command] of this.commands.entries()) {
      const other = next.commands[i];
      const joined = other === undefined ? null : (command.mergeWith?.(other) ?? null);
      if (joined === null) {
        return null;
      }
      merged.push(joined);
    }
    return new CompositeCommand(merged, this.label);
  }
}

/** One command, or several as one Undo step; null when there is nothing to do. */
export function combine(
  commands: readonly (Command | null)[],
  label: CommandLabel,
): Command | null {
  const present = commands.filter((c): c is Command => c !== null);
  if (present.length <= 1) {
    return present[0] ?? null;
  }
  return new CompositeCommand(present, label);
}
