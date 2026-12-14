import { useEffect, useMemo } from 'react';
import { TextEditCommand } from '../../application/commands';
import { toAppError } from '../../application/errors';
import type { PageTextView, TextLineView } from '../../application/ports';
import type { DocumentId } from '../../domain/document';
import type { Point } from '../../domain/geometry';
import { pdfToDisplayMatrix } from '../../domain/geometry';
import { textEditsOnPage } from '../../domain/objects';
import type { LineEdit, PageTextOp, ScriptChoice, TextBreak } from '../../domain/pdf-text';
import { unitsToText } from '../../domain/pdf-text';
import { logDev } from '../app/devLog';
import type { AppServices } from '../app/services';
import { useServices } from '../app/services';
import type { TextCaret, TextEditingState } from '../store/editorStore';
import { useEditorStore } from '../store/editorStore';
import { usePageTextStore } from '../store/pageTextStore';
import { useViewerStore } from '../store/viewerStore';

/** New page bitmaps are rendered this long after the last change (typing stays smooth). */
const RENDER_DEBOUNCE_MS = 100;

/** Line spacing used for a new line when the block has a single line (ems). */
const DEFAULT_LINE_SPACING_EM = 1.2;
/** A distance between baselines below this (ems) is not taken as the block's line spacing. */
const MIN_LINE_SPACING_EM = 0.5;

/** Edits of each page as last sent to the engine (to skip duplicate updates). */
const synced = new Map<number, readonly PageTextOp[]>();
/** All engine calls for text run one after another, in order. */
let queue: Promise<unknown> = Promise.resolve();
const renderTimers = new Map<number, ReturnType<typeof setTimeout>>();
/** Edit operations (keystrokes) run one after another, each on the result of the previous. */
let operations: Promise<unknown> = Promise.resolve();

function serialized(task: () => Promise<void>): Promise<void> {
  const next = operations.then(task, task);
  operations = next.catch(() => undefined);
  return next;
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => undefined);
  return next;
}

/** Sends a page's edits to the engine and stores the new text model; new bitmap shortly. */
function sendEdits(
  services: Pick<AppServices, 'textEditing' | 'images'>,
  documentId: DocumentId,
  pageIndex: number,
  edits: readonly PageTextOp[],
): Promise<PageTextView | undefined> {
  synced.set(pageIndex, edits);
  return enqueue(() => services.textEditing.setPageTextEdits(documentId, pageIndex, edits)).then(
    (result) => {
      const store = usePageTextStore.getState();
      store.setView(result.view);
      store.setOutcome(pageIndex, result.last);
      clearTimeout(renderTimers.get(pageIndex));
      renderTimers.set(
        pageIndex,
        setTimeout(() => {
          services.images.forgetPage(documentId, pageIndex);
          usePageTextStore.getState().bumpVersion(pageIndex);
        }, RENDER_DEBOUNCE_MS),
      );
      return result.view;
    },
    (error: unknown) => {
      logDev('Cannot apply text edits', error);
      useViewerStore.getState().showError(toAppError(error).code);
      return undefined;
    },
  );
}

function sameEdits(a: readonly PageTextOp[] | undefined, b: readonly PageTextOp[]): boolean {
  return a?.length === b.length && a.every((edit, i) => edit === b[i]);
}

function compare(a: TextCaret, b: TextCaret, order: readonly number[]): number {
  const la = order.indexOf(a.line);
  const lb = order.indexOf(b.line);
  return la === lb ? a.unit - b.unit : la - lb;
}

/** Ordered selection [start, end) of the editing state (in block line order). */
export function selectionRange(
  state: TextEditingState,
  view: PageTextView,
): { start: TextCaret; end: TextCaret; empty: boolean } {
  const order = view.blocks[state.block]?.lines ?? [state.caret.line];
  const forward = compare(state.anchor, state.caret, order) <= 0;
  const start = forward ? state.anchor : state.caret;
  const end = forward ? state.caret : state.anchor;
  return { start, end, empty: compare(start, end, order) === 0 };
}

/** Pieces of the selection per line: [line, from, to] in block order. */
export function selectedSpans(
  state: TextEditingState,
  view: PageTextView,
): { line: TextLineView; from: number; to: number }[] {
  const { start, end } = selectionRange(state, view);
  const order = view.blocks[state.block]?.lines ?? [start.line];
  const first = order.indexOf(start.line);
  const last = order.indexOf(end.line);
  const spans: { line: TextLineView; from: number; to: number }[] = [];
  for (let i = first; i <= last && i >= 0; i++) {
    const line = view.lines[order[i] ?? -1];
    if (line === undefined) {
      continue;
    }
    const from = i === first ? start.unit : 0;
    const to = i === last ? end.unit : line.units.length;
    if (to > from || first === last) {
      spans.push({ line, from, to });
    }
  }
  return spans;
}

export interface TextEditor {
  /** Starts editing the block of `line` with the caret before unit `unit`. */
  readonly enter: (pageIndex: number, line: number, unit: number) => Promise<void>;
  readonly exit: () => void;
  readonly moveCaret: (caret: TextCaret, extend: boolean) => void;
  readonly selectAll: () => void;
  readonly insert: (text: string, script?: ScriptChoice) => Promise<void>;
  readonly deleteBackward: (word: boolean) => Promise<void>;
  readonly deleteForward: (word: boolean) => Promise<void>;
  /** Unicode of the selection, as copied (b², x₁,₂). */
  readonly selectedText: () => string;
  /** Re-types the selection as superscript, subscript or normal text. */
  readonly setScript: (script: ScriptChoice) => Promise<void>;
  /** Enter: the text after the caret goes to a new line, the following lines move down. */
  readonly breakLine: () => Promise<void>;
}

const dotProduct = (a: Point, b: Point): number => a.x * b.x + a.y * b.y;

/** Start of a line's text (display space). */
function lineStart(line: TextLineView): Point {
  const start = Math.min(...line.units.map((u) => u.start));
  const along = Number.isFinite(start) ? start : 0;
  return { x: line.origin.x + line.along.x * along, y: line.origin.y + line.along.y * along };
}

/**
 * The glyph moves of a line break at `unit` of `line` (display space): the rest of the line goes
 * to the start of a new line one line spacing below, the later lines of the block go down by the
 * same spacing. Returns the first glyph that starts the new line (null: nothing after the caret).
 */
export function planLineBreak(
  view: PageTextView,
  line: TextLineView,
  unit: number,
): { moves: { glyphs: number[]; by: Point }[]; firstGlyph: number | null } {
  const order = view.blocks[line.block]?.lines ?? [line.index];
  const position = order.indexOf(line.index);
  const next = view.lines[order[position + 1] ?? -1];
  const previous = view.lines[order[position - 1] ?? -1];
  const down = { x: -line.up.x, y: -line.up.y };
  const spacing = (a: TextLineView, b: TextLineView): number =>
    dotProduct({ x: b.origin.x - a.origin.x, y: b.origin.y - a.origin.y }, down);
  let gap =
    next !== undefined
      ? spacing(line, next)
      : previous !== undefined
        ? spacing(previous, line)
        : DEFAULT_LINE_SPACING_EM * line.em;
  if (!(gap > MIN_LINE_SPACING_EM * line.em)) {
    gap = DEFAULT_LINE_SPACING_EM * line.em;
  }
  const moves: { glyphs: number[]; by: Point }[] = [];
  // Spaces right after the caret stay at the end of the old line.
  const first = line.units.findIndex(
    (u, i) => i >= unit && u.glyph !== null && u.text.trim() !== '',
  );
  const firstUnit = line.units[first];
  let firstGlyph: number | null = null;
  if (firstUnit !== undefined && firstUnit.glyph !== null) {
    firstGlyph = firstUnit.glyph;
    // The new line starts where the paragraph's lines start (the next line, or this one).
    const target = lineStart(next ?? line);
    const targetAlong = dotProduct(
      { x: target.x - line.origin.x, y: target.y - line.origin.y },
      line.along,
    );
    const along = targetAlong - firstUnit.start;
    moves.push({
      glyphs: line.units.slice(first).flatMap((u) => (u.glyph === null ? [] : [u.glyph])),
      by: { x: line.along.x * along + down.x * gap, y: line.along.y * along + down.y * gap },
    });
  }
  const later = order
    .slice(position + 1)
    .flatMap((index) => view.lines[index]?.units ?? [])
    .flatMap((u) => (u.glyph === null ? [] : [u.glyph]));
  if (later.length > 0) {
    moves.push({ glyphs: later, by: { x: down.x * gap, y: down.y * gap } });
  }
  return { moves, firstGlyph };
}

/** Loads the text model of a page for the "edit text" tool. */
export function usePageTextView(pageIndex: number, enabled: boolean): PageTextView | null {
  const { textEditing } = useServices();
  const documentId = useViewerStore((s) => s.document?.info.id);
  const view = usePageTextStore((s) => s.views[pageIndex] ?? null);
  useEffect(() => {
    if (!enabled || view !== null || documentId === undefined) {
      return;
    }
    enqueue(() => textEditing.getTextModel(documentId, pageIndex)).then(
      (loaded) => {
        if (usePageTextStore.getState().views[pageIndex] === undefined) {
          usePageTextStore.getState().setView(loaded);
        }
      },
      (error: unknown) => {
        logDev('Cannot read page text', error);
      },
    );
  }, [enabled, view, documentId, pageIndex, textEditing]);
  return enabled ? view : null;
}

/**
 * Keeps the engine's page text in step with the edit model (Undo/Redo included): sends the
 * edits of changed pages and asks for new page bitmaps a moment later.
 */
export function useTextEditSync(): void {
  const { textEditing, images } = useServices();
  const textEdits = useEditorStore((s) => s.snapshot.model.textEdits);
  const documentId = useViewerStore((s) => s.document?.info.id);

  useEffect(() => {
    synced.clear();
    usePageTextStore.getState().reset();
  }, [documentId]);

  useEffect(() => {
    if (documentId === undefined) {
      return;
    }
    const pages = new Set([...synced.keys(), ...textEdits.map((e) => e.pageIndex)]);
    for (const pageIndex of pages) {
      const edits = textEditsOnPage({ objects: [], textEdits }, pageIndex);
      if (sameEdits(synced.get(pageIndex), edits)) {
        continue;
      }
      void sendEdits({ textEditing, images }, documentId, pageIndex, edits);
    }
  }, [textEdits, documentId, textEditing, images]);
}

function isWordBreak(text: string): boolean {
  return text === ' ' || text === '\t';
}

/** Caret moves and edits of the page's own text, in place. */
export function useTextEditor(): TextEditor {
  const { editor, textEditing, images } = useServices();

  return useMemo<TextEditor>(() => {
    const state = (): TextEditingState | null => useEditorStore.getState().textEditing;
    const viewOf = (pageIndex: number): PageTextView | undefined =>
      usePageTextStore.getState().views[pageIndex];
    const set = (next: TextEditingState | null): void => {
      useEditorStore.getState().setTextEditing(next);
    };
    /** Waits until the engine has applied every edit sent so far. */
    const settled = (): Promise<unknown> => enqueue(() => Promise.resolve());

    const run = (pageIndex: number, edit: PageTextOp): Promise<PageTextView | undefined> => {
      const documentId = useViewerStore.getState().document?.info.id;
      if (documentId === undefined) {
        return Promise.resolve(undefined);
      }
      editor.execute(new TextEditCommand(pageIndex, edit));
      const edits = textEditsOnPage(editor.snapshot.model, pageIndex);
      return sendEdits({ textEditing, images }, documentId, pageIndex, edits);
    };

    /** Replaces the selection (or inserts at the caret) with `text`. */
    const replaceSelection = async (text: string, script: ScriptChoice): Promise<void> => {
      const current = state();
      const view = current === null ? undefined : viewOf(current.pageIndex);
      if (current === null || view === undefined) {
        return;
      }
      const spans = selectedSpans(current, view);
      const [first] = spans;
      if (first === undefined) {
        return;
      }
      // Later lines first, so the indices of the earlier ones stay valid.
      for (const span of spans.slice(1).reverse()) {
        if (span.to > span.from) {
          await run(current.pageIndex, {
            line: span.line.index,
            from: span.from,
            to: span.to,
            text: '',
          });
        }
      }
      if (first.to === first.from && text === '') {
        return;
      }
      const edit: LineEdit = {
        line: first.line.index,
        from: first.from,
        to: first.to,
        text,
        script,
      };
      const after = await run(current.pageIndex, edit);
      const line = after?.lines[first.line.index];
      if (after === undefined || line === undefined) {
        set(null);
        return;
      }
      const unit = Math.min(line.units.length, first.from + Array.from(text).length);
      const caret = { line: line.index, unit };
      set({ pageIndex: current.pageIndex, block: line.block, caret, anchor: caret });
    };

    const deleteDirection = async (direction: -1 | 1, word: boolean): Promise<void> => {
      const current = state();
      const view = current === null ? undefined : viewOf(current.pageIndex);
      if (current === null || view === undefined) {
        return;
      }
      if (!selectionRange(current, view).empty) {
        await replaceSelection('', 'auto');
        return;
      }
      const line = view.lines[current.caret.line];
      if (line === undefined) {
        return;
      }
      let target = current.caret.unit + direction;
      if (word) {
        while (
          target > 0 &&
          target < line.units.length &&
          !isWordBreak(line.units[target - (direction < 0 ? 1 : 0)]?.text ?? ' ')
        ) {
          target += direction;
        }
      }
      target = Math.max(0, Math.min(line.units.length, target));
      if (target === current.caret.unit) {
        return;
      }
      const from = Math.min(target, current.caret.unit);
      const to = Math.max(target, current.caret.unit);
      set({
        ...current,
        caret: { line: line.index, unit: from },
        anchor: { line: line.index, unit: to },
      });
      await replaceSelection('', 'auto');
    };

    const breakLine = async (): Promise<void> => {
      let current = state();
      let view = current === null ? undefined : viewOf(current.pageIndex);
      if (current === null || view === undefined) {
        return;
      }
      if (!selectionRange(current, view).empty) {
        await replaceSelection('', 'auto');
        current = state();
        view = current === null ? undefined : viewOf(current.pageIndex);
        if (current === null || view === undefined) {
          return;
        }
      }
      const line = view.lines[current.caret.line];
      const page = useViewerStore.getState().document?.info.pages[current.pageIndex];
      if (line === undefined || page === undefined) {
        return;
      }
      const { moves, firstGlyph } = planLineBreak(view, line, current.caret.unit);
      if (moves.length === 0) {
        return;
      }
      // Display space → PDF user space (only the linear part matters for a vector).
      const [a, b, c, d] = pdfToDisplayMatrix(page.cropBox, page.rotation);
      const det = a * d - b * c;
      const edit: TextBreak = {
        kind: 'break',
        moves: moves.map((move) => ({
          glyphs: move.glyphs,
          by: {
            x: (d * move.by.x - c * move.by.y) / det,
            y: (a * move.by.y - b * move.by.x) / det,
          },
        })),
      };
      const caretGlyph =
        firstGlyph ?? line.units[current.caret.unit - 1]?.glyph ?? line.units[0]?.glyph ?? null;
      const after = await run(current.pageIndex, edit);
      if (after === undefined) {
        return;
      }
      for (const candidate of after.lines) {
        const index = candidate.units.findIndex((u) => u.glyph === caretGlyph);
        if (index >= 0) {
          const caret = {
            line: candidate.index,
            unit: firstGlyph === null ? candidate.units.length : index,
          };
          set({ pageIndex: current.pageIndex, block: candidate.block, caret, anchor: caret });
          return;
        }
      }
    };

    return {
      enter: async (pageIndex, line, unit) => {
        await settled();
        const view = viewOf(pageIndex);
        const target = view?.lines[line];
        if (target === undefined) {
          return;
        }
        const caret = { line, unit: Math.max(0, Math.min(target.units.length, unit)) };
        set({ pageIndex, block: target.block, caret, anchor: caret });
      },
      exit: () => {
        set(null);
        useEditorStore.getState().setTextScript('auto');
      },
      moveCaret: (caret, extend) => {
        const current = state();
        if (current !== null) {
          set({ ...current, caret, anchor: extend ? current.anchor : caret });
        }
      },
      selectAll: () => {
        const current = state();
        const view = current === null ? undefined : viewOf(current.pageIndex);
        const lines = view?.blocks[current?.block ?? -1]?.lines ?? [];
        const first = lines[0];
        const last = lines[lines.length - 1];
        const lastLine = view?.lines[last ?? -1];
        if (
          current !== null &&
          first !== undefined &&
          last !== undefined &&
          lastLine !== undefined
        ) {
          set({
            ...current,
            anchor: { line: first, unit: 0 },
            caret: { line: last, unit: lastLine.units.length },
          });
        }
      },
      insert: (text, script) =>
        serialized(() => replaceSelection(text, script ?? useEditorStore.getState().textScript)),
      deleteBackward: (word) => serialized(() => deleteDirection(-1, word)),
      deleteForward: (word) => serialized(() => deleteDirection(1, word)),
      selectedText: () => {
        const current = state();
        const view = current === null ? undefined : viewOf(current.pageIndex);
        if (current === null || view === undefined) {
          return '';
        }
        return selectedSpans(current, view)
          .map((span) => unitsToText(span.line.units.slice(span.from, span.to)))
          .join('\n');
      },
      setScript: (script) =>
        serialized(async () => {
          const current = state();
          const view = current === null ? undefined : viewOf(current.pageIndex);
          useEditorStore.getState().setTextScript(script);
          if (current === null || view === undefined || selectionRange(current, view).empty) {
            return;
          }
          const spans = selectedSpans(current, view);
          if (
            spans.length !== 1 ||
            spans.some((s) => s.line.units.slice(s.from, s.to).some((u) => u.atomic))
          ) {
            return;
          }
          const [span] = spans;
          if (span === undefined) {
            return;
          }
          const text = span.line.units
            .slice(span.from, span.to)
            .map((u) => u.text)
            .join('');
          await replaceSelection(text, script);
        }),
      breakLine: () => serialized(breakLine),
    };
  }, [editor, textEditing, images]);
}
