import { create } from 'zustand';
import type { PageTextView, TextEditOutcome } from '../../application/ports';

interface PageTextState {
  /** Text models of pages (with their edits), loaded when the "edit text" tool needs them. */
  readonly views: Readonly<Record<number, PageTextView>>;
  /** Content version of each page: changes when its text was edited (new bitmap needed). */
  readonly versions: Readonly<Record<number, number>>;
  /** Result of the latest text edit (which characters went to a fallback font). */
  readonly outcome: { readonly pageIndex: number; readonly outcome: TextEditOutcome } | null;
}

interface PageTextActions {
  setView: (view: PageTextView) => void;
  bumpVersion: (pageIndex: number) => void;
  setOutcome: (pageIndex: number, outcome: TextEditOutcome | null) => void;
  reset: () => void;
}

export const usePageTextStore = create<PageTextState & PageTextActions>()((set, get) => ({
  views: {},
  versions: {},
  outcome: null,
  setView: (view) => {
    set({ views: { ...get().views, [view.pageIndex]: view } });
  },
  bumpVersion: (pageIndex) => {
    const { versions } = get();
    set({ versions: { ...versions, [pageIndex]: (versions[pageIndex] ?? 0) + 1 } });
  },
  setOutcome: (pageIndex, outcome) => {
    set({ outcome: outcome === null ? null : { pageIndex, outcome } });
  },
  reset: () => {
    set({ views: {}, versions: {}, outcome: null });
  },
}));
