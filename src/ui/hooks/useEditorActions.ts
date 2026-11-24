import { useMemo } from 'react';
import type { Command } from '../../application/commands';
import { toAppError } from '../../application/errors';
import type { DrawingTool, EditorTool, PathTool, TextLineView } from '../../application/ports';
import type { PageLookup, StylePatch } from '../../application/use-cases';
import {
  copyObjects,
  createInk,
  createLine,
  createPolygon,
  createShape,
  createText,
  createWhiteout,
  editWithSubstitute,
  needsSubstitute,
  eraseObjects,
  duplicateSelection,
  createReplacement,
  editText,
  substituteFont,
  moveBlockTo,
  moveSelection,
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
import type {
  DisplayFrame,
  EditableLine,
  HexColor,
  ObjectId,
  TextStyle,
} from '../../domain/objects';
import { dominantColor, findObject } from '../../domain/objects';
import type { PageInfo } from '../../domain/document';
import type { Rect } from '../../domain/geometry';
import { displaySize } from '../../domain/geometry';
import { logDev } from '../app/devLog';
import { useServices } from '../app/services';
import { useEditorStore } from '../store/editorStore';
import { usePageTextStore } from '../store/pageTextStore';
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
  /** A line of a scan's invisible OCR layer: covered and replaced by a new text box. */
  readonly replaceOcrLine: (pageIndex: number, line: TextLineView) => Promise<void>;
  readonly changeText: (id: ObjectId, change: TextChange) => Promise<void>;
  readonly pickColor: (color: HexColor) => void;
  readonly nudge: (dx: number, dy: number) => void;
  /** Moves objects and/or PDF text by (dx, dy) display points (a drag). */
  readonly move: (ids: readonly ObjectId[], dx: number, dy: number) => void;
  /** Puts the centre of a text block (any source) at a point of display space. */
  readonly moveBlockTo: (id: ObjectId, center: Point) => void;
  readonly removeSelected: () => void;
  readonly duplicateSelected: () => void;
  readonly copySelected: () => void;
  readonly cutSelected: () => void;
  readonly paste: () => void;
  readonly arrange: (direction: 'front' | 'back') => void;
  readonly restyle: (id: ObjectId, patch: StylePatch) => void;
  readonly reshape: (id: ObjectId, change: (display: DisplayFrame) => DisplayFrame) => void;
}

const SAMPLE_GRID = 24;
const RGBA = 4;

/** Most common colour of the rendered page in a rectangle (display space): the paper. */
function sampleBackground(pageIndex: number, rect: Rect, page: PageInfo): HexColor {
  const canvas = document.querySelector<HTMLCanvasElement>(
    `[data-page-index="${pageIndex}"] canvas[data-page-canvas]`,
  );
  const context = canvas?.getContext('2d', { willReadFrequently: true });
  if (canvas === null || context === null || context === undefined) {
    return '#ffffff';
  }
  const scale = canvas.width / displaySize(page.cropBox, page.rotation).width;
  const x = Math.max(0, Math.floor(rect.x * scale));
  const y = Math.max(0, Math.floor(rect.y * scale));
  const w = Math.max(1, Math.min(canvas.width - x, Math.ceil(rect.width * scale)));
  const h = Math.max(1, Math.min(canvas.height - y, Math.ceil(rect.height * scale)));
  const data = context.getImageData(x, y, w, h).data;
  const samples: number[][] = [];
  for (let row = 0; row < h; row += Math.max(1, Math.floor(h / SAMPLE_GRID))) {
    for (let col = 0; col < w; col += Math.max(1, Math.floor(w / SAMPLE_GRID))) {
      const offset = (row * w + col) * RGBA;
      samples.push([data[offset] ?? 0, data[offset + 1] ?? 0, data[offset + 2] ?? 0]);
    }
  }
  return samples.length === 0 ? '#ffffff' : dominantColor(samples);
}

const pageLookup: PageLookup = (pageIndex) =>
  useViewerStore.getState().document?.info.pages[pageIndex];

/**
 * Connects UI gestures to the application's editing use cases. Every change becomes a Command
 * executed by the EditorSession, so it can be undone.
 */
export function useEditorActions(): EditorActions {
  const { editor, newId, fonts, loadTextLayout, textBlocks } = useServices();

  return useMemo<EditorActions>(() => {
    const model = () => editor.snapshot.model;
    const selection = () => useEditorStore.getState().selection;
    const adapters = () =>
      textBlocks({
        model: model(),
        views: usePageTextStore.getState().views,
        pages: pageLookup,
      });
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
      replaceOcrLine: async (pageIndex, line) => {
        const page = pageLookup(pageIndex);
        if (page === undefined || line.text.trim() === '') {
          return;
        }
        try {
          const xs = line.quad.map((p) => p.x);
          const ys = line.quad.map((p) => p.y);
          const bbox = {
            x: Math.min(...xs),
            y: Math.min(...ys),
            width: Math.max(...xs) - Math.min(...xs),
            height: Math.max(...ys) - Math.min(...ys),
          };
          const fontName = line.units.find((u) => u.font !== '')?.font ?? '';
          const editable: EditableLine = {
            text: line.text,
            bbox,
            origin: line.origin,
            fontName,
            fontSize: line.em,
            color: '#000000',
            serif: false,
            monospace: false,
            bold: false,
            italic: false,
            mixed: false,
          };
          const font = substituteFont(editable);
          await fonts.ensureLoaded([
            textFontKey({ fontFamily: font.family, bold: font.bold, italic: font.italic }, fonts),
          ]);
          const layout = await loadTextLayout();
          const command = createReplacement(
            {
              page,
              lines: [editable],
              removal: 'cover',
              background: sampleBackground(pageIndex, bbox, page),
              font,
            },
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
        run(moveSelection(adapters(), selection(), dx, dy, Date.now()));
      },
      move: (ids, dx, dy) => {
        run(moveSelection(adapters(), ids, dx, dy, null));
      },
      moveBlockTo: (id, center) => {
        run(moveBlockTo(adapters(), id, center));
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
  }, [editor, newId, fonts, loadTextLayout, textBlocks]);
}
