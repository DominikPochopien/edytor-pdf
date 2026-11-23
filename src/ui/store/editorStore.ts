import { create } from 'zustand';
import type { EditorSnapshot } from '../../application/commands';
import type { EditorTool } from '../../application/ports';
import type { InkToolStyle, ShapeToolStyle } from '../../application/use-cases';
import {
  DEFAULT_HIGHLIGHTER_STYLE,
  DEFAULT_PEN_STYLE,
  DEFAULT_SHAPE_STYLE,
  DEFAULT_TEXT_STYLE,
  DEFAULT_TEXT_WIDTH,
} from '../../application/use-cases';
import type { EditObject, ObjectId, TextStyle } from '../../domain/objects';
import { EMPTY_MODEL } from '../../domain/objects';

export interface SaveNotice {
  readonly kind: 'saved' | 'downloaded';
  readonly name: string;
}

interface EditorState {
  readonly snapshot: EditorSnapshot;
  readonly selection: readonly ObjectId[];
  readonly tool: EditorTool;
  readonly clipboard: readonly EditObject[];
  readonly saving: boolean;
  readonly saveNotice: SaveNotice | null;
  readonly discardPrompt: ((discard: boolean) => void) | null;
  /** Style and width of the next text box made with the text tool. */
  readonly textDefaults: { readonly style: TextStyle; readonly width: number };
  /** The whiteout whose colour the eyedropper is picking. */
  readonly pickTarget: ObjectId | null;
  /** What a click with the "edit text" tool picks: one line or the whole paragraph. */
  readonly editTextScope: EditTextScope;
  /** A text object that should get the text cursor as soon as it is shown. */
  readonly editRequest: ObjectId | null;
  /** Styles of new drawings and shapes (the last used ones). */
  readonly toolStyles: {
    readonly pen: InkToolStyle;
    readonly highlighter: InkToolStyle;
    readonly shape: ShapeToolStyle;
  };
}

export type EditTextScope = 'line' | 'paragraph';

export type ToolStyleKey = keyof EditorState['toolStyles'];

interface EditorActions {
  setSnapshot: (snapshot: EditorSnapshot) => void;
  select: (ids: readonly ObjectId[]) => void;
  setTool: (tool: EditorTool) => void;
  setClipboard: (objects: readonly EditObject[]) => void;
  setSaving: (saving: boolean) => void;
  showSaveNotice: (notice: SaveNotice | null) => void;
  /** Asks the user whether unsaved changes may be thrown away. */
  askDiscard: () => Promise<boolean>;
  answerDiscard: (discard: boolean) => void;
  resetEditor: () => void;
  setTextDefaults: (style: Partial<TextStyle>) => void;
  startPicking: (target: ObjectId) => void;
  setEditTextScope: (scope: EditTextScope) => void;
  requestEditing: (id: ObjectId | null) => void;
  setToolStyle: <K extends ToolStyleKey>(
    key: K,
    style: Partial<EditorState['toolStyles'][K]>,
  ) => void;
}

const EMPTY_SNAPSHOT: EditorSnapshot = {
  model: EMPTY_MODEL,
  canUndo: false,
  canRedo: false,
  undoLabel: null,
  redoLabel: null,
  dirty: false,
};

export const useEditorStore = create<EditorState & EditorActions>()((set, get) => ({
  snapshot: EMPTY_SNAPSHOT,
  selection: [],
  tool: 'select',
  clipboard: [],
  saving: false,
  saveNotice: null,
  discardPrompt: null,
  textDefaults: { style: DEFAULT_TEXT_STYLE, width: DEFAULT_TEXT_WIDTH },
  pickTarget: null,
  editTextScope: 'line',
  editRequest: null,
  toolStyles: {
    pen: DEFAULT_PEN_STYLE,
    highlighter: DEFAULT_HIGHLIGHTER_STYLE,
    shape: DEFAULT_SHAPE_STYLE,
  },

  setSnapshot: (snapshot) => {
    const existing = new Set(snapshot.model.objects.map((o) => o.id));
    const selection = get().selection.filter((id) => existing.has(id));
    set({
      snapshot,
      selection: selection.length === get().selection.length ? get().selection : selection,
    });
  },
  select: (ids) => {
    const current = get().selection;
    if (current.length !== ids.length || current.some((id, i) => id !== ids[i])) {
      set({ selection: ids });
    }
  },
  setTool: (tool) => {
    const keepsSelection =
      tool === 'select' || tool === 'eyedropper' || tool === 'text' || tool === 'edit-text';
    set({
      tool,
      selection: keepsSelection ? get().selection : [],
      pickTarget: tool === 'eyedropper' ? get().pickTarget : null,
    });
  },
  setTextDefaults: (style) => {
    const { textDefaults } = get();
    set({ textDefaults: { ...textDefaults, style: { ...textDefaults.style, ...style } } });
  },
  setToolStyle: (key, style) => {
    const { toolStyles } = get();
    set({ toolStyles: { ...toolStyles, [key]: { ...toolStyles[key], ...style } } });
  },
  setEditTextScope: (editTextScope) => {
    set({ editTextScope });
  },
  requestEditing: (editRequest) => {
    set({ editRequest });
  },
  startPicking: (target) => {
    set({ tool: 'eyedropper', pickTarget: target });
  },
  setClipboard: (clipboard) => {
    set({ clipboard });
  },
  setSaving: (saving) => {
    set({ saving });
  },
  showSaveNotice: (saveNotice) => {
    set({ saveNotice });
  },
  askDiscard: () =>
    new Promise<boolean>((resolve) => {
      set({ discardPrompt: resolve });
    }),
  answerDiscard: (discard) => {
    get().discardPrompt?.(discard);
    set({ discardPrompt: null });
  },
  resetEditor: () => {
    set({
      selection: [],
      tool: 'select',
      saving: false,
      saveNotice: null,
      pickTarget: null,
      editRequest: null,
    });
  },
}));
