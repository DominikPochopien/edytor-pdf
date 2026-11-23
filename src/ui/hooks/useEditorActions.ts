import { useMemo } from 'react';
import type { Command } from '../../application/commands';
import { toAppError } from '../../application/errors';
import type { DrawingTool, EditorTool, PathTool } from '../../application/ports';
import type { PageLookup, ReplacementFont, StylePatch } from '../../application/use-cases';
import {
  copyObjects,
  createInk,
  createLine,
  createPolygon,
  createShape,
  createText,
  createWhiteout,
  chooseReplacementFont,
  createReplacement,
  displayRectToPdf,
  editWithSubstitute,
  needsSubstitute,
  eraseObjects,
  duplicateSelection,
  editText,
  nudgeObjects,
  removeSelection,
  reorderObject,
  reshapeObject,
  restyleObject,
  restyleText,
  selectedObjects,
  textFontKey,
  transformObject,
} from '../../application/use-cases';
import type { Point } from '../../domain/geometry';
import type { DocumentId } from '../../domain/document';
import type {
  DisplayFrame,
  EditableLine,
  HexColor,
  ObjectId,
  TextStyle,
} from '../../domain/objects';
import { findObject } from '../../domain/objects';
import { logDev } from '../app/devLog';
import { useServices } from '../app/services';
import { useEditorStore } from '../store/editorStore';
import { useViewerStore } from '../store/viewerStore';

export interface TextChange {
  readonly style?: Partial<TextStyle>;
  readonly width?: number;
}

export interface EditorActions {
  readonly undo: () => void;
  readonly redo: () => void;
  readonly setTool: (tool: EditorTool) => void;
  readonly select: (ids: readonly ObjectId[]) => void;
  readonly draw: (tool: DrawingTool, pageIndex: number, display: DisplayFrame) => void;
  readonly drawPath: (
    tool: PathTool,
    pageIndex: number,
    points: readonly Point[],
    pressures: readonly number[] | null,
  ) => void;
  readonly erase: (ids: readonly ObjectId[]) => void;
  readonly transform: (id: ObjectId, display: DisplayFrame, kind: 'move' | 'transform') => void;
  readonly addText: (pageIndex: number, display: DisplayFrame, text: string) => void;
  readonly finishTextEdit: (id: ObjectId, text: string, display: DisplayFrame) => void;
  /** Replaces lines of the PDF's own text with an editable text box and starts editing it. */
  readonly replaceText: (
    pageIndex: number,
    lines: readonly EditableLine[],
    background: HexColor,
  ) => Promise<void>;
  readonly changeText: (id: ObjectId, change: TextChange) => Promise<void>;
  readonly pickColor: (color: HexColor) => void;
  readonly nudge: (dx: number, dy: number) => void;
  readonly removeSelected: () => void;
  readonly duplicateSelected: () => void;
  readonly copySelected: () => void;
  readonly cutSelected: () => void;
  readonly paste: () => void;
  readonly arrange: (direction: 'front' | 'back') => void;
  readonly restyle: (id: ObjectId, patch: StylePatch) => void;
  readonly reshape: (id: ObjectId, change: (display: DisplayFrame) => DisplayFrame) => void;
}

/** Font decisions per document and PDF font name (checking a font takes a moment). */
const replacementFonts = new Map<string, Promise<ReplacementFont>>();

const pageLookup: PageLookup = (pageIndex) =>
  useViewerStore.getState().document?.info.pages[pageIndex];

/**
 * Connects UI gestures to the application's editing use cases. Every change becomes a Command
 * executed by the EditorSession, so it can be undone.
 */
export function useEditorActions(): EditorActions {
  const { editor, newId, fonts, loadTextLayout, textEditing, fontInspector } = useServices();

  return useMemo<EditorActions>(() => {
    const model = () => editor.snapshot.model;
    const selection = () => useEditorStore.getState().selection;
    const run = (command: Command | null): void => {
      if (command !== null) {
        editor.execute(command);
      }
    };
    /** Runs a command that creates one object, then selects it with the select tool. */
    const runAndSelectNew = (command: Command | null): void => {
      if (command === null) {
        return;
      }
      run(command);
      const created = editor.snapshot.model.objects.at(-1);
      const store = useEditorStore.getState();
      store.setTool('select');
      if (created !== undefined) {
        store.select([created.id]);
      }
    };
    const reportError = (error: unknown): void => {
      logDev('Editing failed', error);
      useViewerStore.getState().showError(toAppError(error).code);
    };
    const replacementFont = (
      documentId: DocumentId,
      pageIndex: number,
      line: EditableLine,
    ): Promise<ReplacementFont> => {
      const key = `${documentId}:${line.fontName}:${line.bold}:${line.italic}`;
      let pending = replacementFonts.get(key);
      if (pending === undefined) {
        pending = chooseReplacementFont(documentId, pageIndex, line, {
          engine: textEditing,
          inspector: fontInspector,
          fonts,
        });
        replacementFonts.set(key, pending);
        pending.catch(() => replacementFonts.delete(key));
      }
      return pending;
    };

    return {
      undo: () => {
        editor.undo();
      },
      redo: () => {
        editor.redo();
      },
      setTool: (tool) => {
        useEditorStore.getState().setTool(tool);
        if (tool === 'text') {
          // Load the font before the first click, so the new box is measured correctly.
          const { style } = useEditorStore.getState().textDefaults;
          fonts.ensureLoaded([textFontKey(style, fonts)]).catch(reportError);
        }
      },
      select: (ids) => {
        useEditorStore.getState().select(ids);
      },
      draw: (tool, pageIndex, display) => {
        const page = pageLookup(pageIndex);
        if (page === undefined) {
          return;
        }
        const { shape } = useEditorStore.getState().toolStyles;
        runAndSelectNew(
          tool === 'whiteout'
            ? createWhiteout(page, display, newId)
            : createShape(page, display, newId, tool, shape),
        );
      },
      drawPath: (tool, pageIndex, points, pressures) => {
        const page = pageLookup(pageIndex);
        if (page === undefined) {
          return;
        }
        const styles = useEditorStore.getState().toolStyles;
        switch (tool) {
          case 'pen':
          case 'highlighter':
            // Keep the pen active: drawings are usually made of many strokes.
            run(createInk(page, points, pressures, styles[tool], tool === 'highlighter', newId));
            break;
          case 'line':
          case 'arrow': {
            const [start, end] = points;
            if (start !== undefined && end !== undefined) {
              runAndSelectNew(
                createLine(page, [start, end], styles.shape, tool === 'arrow', newId),
              );
            }
            break;
          }
          case 'polygon':
            runAndSelectNew(createPolygon(page, points, styles.shape, newId));
            break;
        }
      },
      erase: (ids) => {
        run(eraseObjects(model(), ids));
      },
      transform: (id, display, kind) => {
        run(transformObject(model(), id, display, pageLookup, kind));
      },
      addText: (pageIndex, display, text) => {
        const page = pageLookup(pageIndex);
        if (page !== undefined) {
          const { style } = useEditorStore.getState().textDefaults;
          runAndSelectNew(createText(page, display, text, style, newId));
        }
      },
      finishTextEdit: (id, text, display) => {
        const switched = needsSubstitute(model(), id, text);
        if (switched === null) {
          run(editText(model(), id, text, display, pageLookup));
          return;
        }
        // The PDF's font lacks a typed character: switch to the similar bundled font.
        fonts
          .ensureLoaded([textFontKey(switched.style, fonts)])
          .then(loadTextLayout)
          .then((layout) => {
            run(editWithSubstitute(model(), id, text, pageLookup, layout));
          })
          .catch(reportError);
      },
      replaceText: async (pageIndex, lines, background) => {
        const page = pageLookup(pageIndex);
        const documentId = useViewerStore.getState().document?.info.id;
        const [first] = lines;
        if (page === undefined || documentId === undefined || first === undefined) {
          return;
        }
        try {
          const rects = lines.map((line) => displayRectToPdf(line.bbox, page));
          const [removable, font] = await Promise.all([
            textEditing.canRemoveText(documentId, pageIndex, rects),
            replacementFont(documentId, pageIndex, first),
          ]);
          await fonts.ensureLoaded([
            textFontKey({ fontFamily: font.family, bold: font.bold, italic: font.italic }, fonts),
          ]);
          const layout = await loadTextLayout();
          const command = createReplacement(
            { page, lines, removal: removable ? 'remove' : 'cover', background, font },
            layout,
            newId,
          );
          if (command === null) {
            return;
          }
          run(command);
          const created = editor.snapshot.model.objects.at(-1);
          if (created !== undefined) {
            const store = useEditorStore.getState();
            store.select([created.id]);
            store.requestEditing(created.id);
          }
        } catch (error) {
          reportError(error);
        }
      },
      changeText: async (id, change) => {
        const object = findObject(model(), id);
        if (object?.kind !== 'text') {
          return;
        }
        try {
          const style = { ...object.style, ...change.style };
          await fonts.ensureLoaded([textFontKey(style, fonts)]);
          const layout = await loadTextLayout();
          run(restyleText(model(), id, pageLookup, layout, change, Date.now()));
          if (change.style !== undefined) {
            useEditorStore.getState().setTextDefaults(change.style);
          }
        } catch (error) {
          reportError(error);
        }
      },
      pickColor: (color) => {
        const store = useEditorStore.getState();
        const target = store.pickTarget;
        store.setTool('select');
        if (target !== null) {
          run(restyleObject(model(), target, { color }, Date.now()));
          store.select([target]);
        }
      },
      nudge: (dx, dy) => {
        run(nudgeObjects(model(), selection(), pageLookup, dx, dy, Date.now()));
      },
      removeSelected: () => {
        run(removeSelection(model(), selection()));
      },
      duplicateSelected: () => {
        const copy = duplicateSelection(model(), selection(), pageLookup, newId);
        if (copy !== null) {
          run(copy.command);
          useEditorStore.getState().select(copy.ids);
        }
      },
      copySelected: () => {
        useEditorStore.getState().setClipboard(selectedObjects(model(), selection()));
      },
      cutSelected: () => {
        useEditorStore.getState().setClipboard(selectedObjects(model(), selection()));
        run(removeSelection(model(), selection()));
      },
      paste: () => {
        const page = pageLookup(useViewerStore.getState().currentPage);
        const { clipboard } = useEditorStore.getState();
        if (page === undefined) {
          return;
        }
        const copy = copyObjects(clipboard, page, newId, 'paste');
        if (copy !== null) {
          run(copy.command);
          useEditorStore.getState().select(copy.ids);
          // The next paste is offset again from the pasted copies.
          useEditorStore.getState().setClipboard(selectedObjects(model(), copy.ids));
        }
      },
      arrange: (direction) => {
        const [id] = selection();
        if (id !== undefined) {
          run(reorderObject(model(), id, direction));
        }
      },
      restyle: (id, patch) => {
        run(restyleObject(model(), id, patch, Date.now()));
      },
      reshape: (id, change) => {
        run(reshapeObject(model(), id, pageLookup, change, Date.now()));
      },
    };
  }, [editor, newId, fonts, loadTextLayout, textEditing, fontInspector]);
}
