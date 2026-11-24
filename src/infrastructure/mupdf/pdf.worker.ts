/// <reference lib="webworker" />
import * as Comlink from 'comlink';
import wasmUrl from '@mupdf-wasm?url';
import type { Result } from '../../application/errors';
import { fail, ok } from '../../application/errors';
import type { DocumentId, PageLink, SearchResult, TextLine } from '../../domain/document';
import type {
  ExportResources,
  FontCheck,
  PageTextView,
  TextEditsResult,
} from '../../application/ports';
import type { EditObject, PageTextEdit } from '../../domain/objects';
import type { PageTextOp } from '../../domain/pdf-text';
import { BUNDLED_FAMILIES } from '../fonts/catalog';
import { fetchWithProgress } from './fetchWithProgress';
import type { EngineOpenResult } from './MupdfEngine';
import { MupdfEngine } from './MupdfEngine';

let engine: MupdfEngine | null = null;

function withEngine<T>(action: (e: MupdfEngine) => Result<T>): Result<T> {
  return engine === null ? fail('engine-load-failed', 'Engine not loaded') : action(engine);
}

/** Bundled font file of a key like "latin-modern:italic", from the app's own fonts folder. */
async function fetchBundledFont(key: string): Promise<Uint8Array> {
  const [familyId = '', style = 'regular'] = key.split(':');
  const family = BUNDLED_FAMILIES.find((f) => f.id === familyId);
  if (family === undefined) {
    throw new Error(`Unknown font ${key}`);
  }
  const url = new URL(
    `${import.meta.env.BASE_URL}fonts/${family.file}-${style}.${family.extension}`,
    self.location.origin,
  );
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url.pathname}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

const MAX_FONT_ROUNDS = 4;

/** Sets the edits of a page, loading fallback fonts the edits need. */
async function applyTextEdits(
  id: DocumentId,
  pageIndex: number,
  edits: readonly PageTextOp[],
): Promise<Result<TextEditsResult>> {
  for (let round = 0; round < MAX_FONT_ROUNDS; round++) {
    const result = withEngine((e) => e.setPageTextEdits(id, pageIndex, edits));
    if (!result.ok) {
      return result;
    }
    if (result.value.status === 'ok') {
      return ok({ view: result.value.view, last: result.value.last });
    }
    try {
      for (const key of result.value.keys) {
        const bytes = await fetchBundledFont(key);
        engine?.provideFontFile(key, bytes);
      }
    } catch (error) {
      return fail('save-failed', error instanceof Error ? error.message : String(error));
    }
  }
  return fail('save-failed', 'Fallback fonts could not be loaded');
}

export interface RenderedBitmap {
  readonly width: number;
  readonly height: number;
  readonly bitmap: ImageBitmap;
}

const api = {
  async load(onProgress: (fraction: number) => void): Promise<Result<null>> {
    if (engine !== null) {
      onProgress(1);
      return ok(null);
    }
    try {
      const wasmBinary = await fetchWithProgress(wasmUrl, __MUPDF_WASM_BYTES__, onProgress);
      // mupdf.js reads its Emscripten module settings from this global before it initialises.
      globalThis.$libmupdf_wasm_Module = { wasmBinary };
      const mupdf = await import('mupdf');
      engine = new MupdfEngine(mupdf);
      return ok(null);
    } catch (error) {
      return fail('engine-load-failed', error instanceof Error ? error.message : String(error));
    }
  },

  open(bytes: Uint8Array, password?: string): Result<EngineOpenResult> {
    return withEngine((e) => e.open(bytes, password));
  },

  close(id: DocumentId): void {
    engine?.close(id);
  },

  async renderPage(
    id: DocumentId,
    pageIndex: number,
    scale: number,
  ): Promise<Result<RenderedBitmap>> {
    const raw = withEngine((e) => e.renderPage(id, pageIndex, scale));
    if (!raw.ok) {
      return raw;
    }
    const { width, height, pixels } = raw.value;
    const bitmap = await createImageBitmap(new ImageData(pixels, width, height));
    return Comlink.transfer(ok({ width, height, bitmap }), [bitmap]);
  },

  getTextLines(id: DocumentId, pageIndex: number): Result<TextLine[]> {
    return withEngine((e) => e.getTextLines(id, pageIndex));
  },

  getPageText(id: DocumentId, pageIndex: number): Result<string> {
    return withEngine((e) => e.getPageText(id, pageIndex));
  },

  search(id: DocumentId, query: string, maxHits: number): Result<SearchResult> {
    return withEngine((e) => e.search(id, query, maxHits));
  },

  inspectFont(bytes: Uint8Array, required?: string): Result<FontCheck> {
    return withEngine((e) => e.inspectFont(bytes, required));
  },

  getTextModel(id: DocumentId, pageIndex: number): Result<PageTextView> {
    return withEngine((e) => e.getTextModel(id, pageIndex));
  },

  async setPageTextEdits(
    id: DocumentId,
    pageIndex: number,
    edits: readonly PageTextOp[],
  ): Promise<Result<TextEditsResult>> {
    return applyTextEdits(id, pageIndex, edits);
  },

  getLinks(id: DocumentId, pageIndex: number): Result<PageLink[]> {
    return withEngine((e) => e.getLinks(id, pageIndex));
  },

  async exportDocument(
    id: DocumentId,
    objects: readonly EditObject[],
    resources: ExportResources,
    textEdits: readonly PageTextEdit[],
  ): Promise<Result<Uint8Array>> {
    // Every edited page is prepared first (its fallback fonts loaded).
    for (const pageIndex of new Set(textEdits.map((e) => e.pageIndex))) {
      const applied = await applyTextEdits(
        id,
        pageIndex,
        textEdits.filter((e) => e.pageIndex === pageIndex).map((e) => e.edit),
      );
      if (!applied.ok) {
        return applied;
      }
    }
    const result = withEngine((e) => e.exportDocument(id, objects, resources, textEdits));
    return result.ok ? Comlink.transfer(result, [result.value.buffer]) : result;
  },
};

export type PdfWorkerApi = typeof api;

Comlink.expose(api);
