import type * as Mupdf from 'mupdf';
import type { PageInfo } from '../../domain/document';
import type { Matrix, Point } from '../../domain/geometry';
import { applyToPoint, pdfToDisplayMatrix } from '../../domain/geometry';
import type { Patch } from '../../domain/pdf-content';
import type {
  EditResult,
  FontLookup,
  PageTextOp,
  PageState,
  PdfFontData,
} from '../../domain/pdf-text';
import {
  analyseEdited,
  analysePage,
  glyphAxes,
  planTextOp,
  sameTextOp,
  texFamily,
  unitsToText,
} from '../../domain/pdf-text';
import type { PageTextView, TextEditOutcome, TextLineView } from '../../application/ports';
import type { FontFileSource } from './fallbackFonts';
import { BundledFallbacks, compactFontProgram } from './fallbackFonts';
import { fontLookup } from './fontData';
import type { MupdfModule } from './MupdfEngine';

const LINE_FEED = 0x0a;
const HEX_RADIX = 16;
const HEX_DIGITS = 4;
const SUBSET_PREFIX = /^[A-Z]{6}\+/;

interface Step {
  readonly edit: PageTextOp;
  readonly bytes: Uint8Array;
  readonly state: PageState;
  readonly boundaries: readonly number[];
  readonly result: EditResult;
}

/** The text of one page being edited: original content and the states after each edit. */
interface Session {
  readonly pageIndex: number;
  readonly streams: readonly Uint8Array[];
  readonly joined: Uint8Array;
  readonly boundaries: readonly number[];
  readonly initial: PageState;
  readonly fonts: FontLookup;
  readonly fallbacks: BundledFallbacks;
  readonly originalContents: Mupdf.PDFObject;
  readonly originalResources: Mupdf.PDFObject;
  steps: Step[];
}

export type TextEditsApplied =
  | { readonly status: 'ok'; readonly view: PageTextView; readonly last: TextEditOutcome | null }
  | { readonly status: 'needs-fonts'; readonly keys: readonly string[] };

function streamsOf(contents: Mupdf.PDFObject): Mupdf.PDFObject[] {
  if (contents.isArray()) {
    return Array.from({ length: contents.length }, (_, i) => contents.get(i));
  }
  return contents.isNull() ? [] : [contents];
}

/** Content streams are joined with a line feed (they are one stream for the reader). */
function join(streams: readonly Uint8Array[]): { joined: Uint8Array; boundaries: number[] } {
  const total = streams.reduce((n, s) => n + s.length + 1, 0);
  const joined = new Uint8Array(Math.max(0, total - 1));
  const boundaries: number[] = [];
  let at = 0;
  streams.forEach((stream, i) => {
    boundaries.push(at);
    joined.set(stream, at);
    at += stream.length;
    if (i < streams.length - 1) {
      joined[at] = LINE_FEED;
      at += 1;
    }
  });
  return { joined, boundaries };
}

/** Where a position of the old bytes lands after the patches. */
function mapOffset(position: number, patches: readonly Patch[]): number {
  let shift = 0;
  for (const patch of patches) {
    if (patch.end <= position) {
      shift += patch.bytes.length - (patch.end - patch.start);
    }
  }
  return position + shift;
}

const GRAY = 1;
const RGB = 3;
const CMYK = 4;
const CHANNEL = 255;
const HEX_BYTE_DIGITS = 2;

/** #rrggbb of a fill colour given by its components (DeviceGray, RGB or CMYK). */
function fillColor(fill: readonly number[]): string | null {
  const [a = 0, b = 0, c = 0, k = 0] = fill;
  const rgb =
    fill.length === GRAY
      ? [a, a, a]
      : fill.length === RGB
        ? [a, b, c]
        : fill.length === CMYK
          ? [(1 - a) * (1 - k), (1 - b) * (1 - k), (1 - c) * (1 - k)]
          : null;
  return rgb === null
    ? null
    : `#${rgb
        .map((v) =>
          Math.round(Math.min(1, Math.max(0, v)) * CHANNEL)
            .toString(HEX_RADIX)
            .padStart(HEX_BYTE_DIGITS, '0'),
        )
        .join('')}`;
}

function cleanName(font: PdfFontData | null): string {
  return (font?.baseFont ?? '').replace(SUBSET_PREFIX, '');
}

/** Edits of page text, applied to the open document (so it renders and searches the result). */
export class TextEditStore {
  private readonly sessions = new Map<number, Session>();
  private readonly fontObjects = new Map<string, Mupdf.PDFObject>();
  private readonly loadedFiles = new Map<string, Uint8Array>();

  constructor(
    private readonly mupdf: MupdfModule,
    private readonly files: FontFileSource,
  ) {}

  provideFontFile(key: string, bytes: Uint8Array): void {
    this.loadedFiles.set(key, bytes);
    for (const session of this.sessions.values()) {
      session.fallbacks.requested.delete(key);
    }
  }

  /** Whether the page's content differs from the original (no-op edits do not count). */
  hasEdits(pageIndex: number): boolean {
    const session = this.sessions.get(pageIndex);
    const last = session?.steps.at(-1);
    return session !== undefined && last !== undefined && last.bytes !== session.joined;
  }

  /** Applies the page's edits (reusing the states of a common prefix) and updates `doc`. */
  apply(doc: Mupdf.PDFDocument, page: PageInfo, edits: readonly PageTextOp[]): TextEditsApplied {
    const session = this.session(doc, page.index);
    let common = 0;
    for (; common < Math.min(session.steps.length, edits.length); common++) {
      const step = session.steps[common];
      const edit = edits[common];
      if (step === undefined || edit === undefined || !sameTextOp(step.edit, edit)) {
        break;
      }
    }
    session.steps = session.steps.slice(0, common);
    for (const edit of edits.slice(common)) {
      const previous = session.steps.at(-1);
      const state = previous?.state ?? session.initial;
      const bytes = previous?.bytes ?? session.joined;
      const boundaries = previous?.boundaries ?? session.boundaries;
      const result = planTextOp(state, session.fonts, session.fallbacks, edit);
      if (!result.ok && session.fallbacks.requested.size > 0) {
        return { status: 'needs-fonts', keys: [...session.fallbacks.requested] };
      }
      const changed = result.ok && result.patches.length > 0;
      session.steps.push({
        edit,
        bytes: changed ? result.bytes : bytes,
        state: changed ? analyseEdited(state, result, session.fonts) : state,
        boundaries: changed ? boundaries.map((b) => mapOffset(b, result.patches)) : boundaries,
        result,
      });
    }
    this.write(doc, session);
    const last = session.steps.at(-1)?.result ?? null;
    return {
      status: 'ok',
      view: this.view(session, page),
      last:
        last === null
          ? null
          : last.ok
            ? { ok: true, fallbackText: last.fallbackText, reason: null }
            : { ok: false, fallbackText: '', reason: last.reason },
    };
  }

  /** The current text of a page (with its edits) for the editor. */
  current(doc: Mupdf.PDFDocument, page: PageInfo): PageTextView {
    return this.view(this.session(doc, page.index), page);
  }

  /**
   * Writes the edited content (and fallback fonts) of a page into another copy of the document,
   * for saving. The page must have been prepared with `apply` (fonts loaded).
   */
  writeInto(doc: Mupdf.PDFDocument, pageIndex: number): void {
    const session = this.sessions.get(pageIndex);
    if (session !== undefined && this.hasEdits(pageIndex)) {
      this.write(doc, session, true);
    }
  }

  forget(): void {
    for (const session of this.sessions.values()) {
      session.fallbacks.destroy();
    }
    this.sessions.clear();
    this.fontObjects.clear();
  }

  private session(doc: Mupdf.PDFDocument, pageIndex: number): Session {
    const existing = this.sessions.get(pageIndex);
    if (existing !== undefined) {
      return existing;
    }
    const pageObject = doc.findPage(pageIndex);
    const contents = pageObject.get('Contents');
    const streams = streamsOf(contents).map((s) => s.readStream().asUint8Array().slice());
    const { joined, boundaries } = join(streams);
    const resources = pageObject.getInheritable('Resources');
    const names = new Set<string>();
    const fontDict = resources.isNull() ? null : resources.get('Font');
    fontDict?.forEach((_v, key) => names.add(String(key)));
    const pageFonts = fontLookup(this.mupdf, resources);
    const fallbacks = new BundledFallbacks(
      this.mupdf,
      names,
      (key) => this.loadedFiles.get(key) ?? this.files(key),
    );
    const fonts: FontLookup = (name) => pageFonts(name) ?? fallbacks.byResource(name)?.data ?? null;
    const session: Session = {
      pageIndex,
      streams,
      joined,
      boundaries,
      initial: analysePage(joined, fonts),
      fonts,
      fallbacks,
      originalContents: contents,
      originalResources: pageObject.get('Resources'),
      steps: [],
    };
    this.sessions.set(pageIndex, session);
    return session;
  }

  private write(doc: Mupdf.PDFDocument, session: Session, fresh = false): void {
    const pageObject = doc.findPage(session.pageIndex);
    const last = session.steps.at(-1);
    if (last === undefined || last.bytes === session.joined) {
      if (!fresh) {
        pageObject.put('Contents', session.originalContents);
        if (session.originalResources.isNull()) {
          pageObject.delete('Resources');
        } else {
          pageObject.put('Resources', session.originalResources);
        }
      }
      return;
    }
    // Split the edited bytes back into the original streams; unchanged ones keep their object.
    const originals = streamsOf(fresh ? pageObject.get('Contents') : session.originalContents);
    const parts = last.boundaries.map((start, i) => {
      const end =
        i + 1 < last.boundaries.length ? (last.boundaries[i + 1] ?? 0) - 1 : last.bytes.length;
      return last.bytes.subarray(start, end);
    });
    const objects = parts.map((part, i) => {
      const original = session.streams[i];
      const same = original?.length === part.length && original.every((b, k) => b === part[k]);
      const kept = originals[i];
      return same && kept !== undefined ? kept : doc.addStream(part.slice(), {});
    });
    const [single] = objects;
    if (objects.length === 1 && single !== undefined) {
      pageObject.put('Contents', single);
    } else {
      const array = doc.newArray();
      for (const object of objects) {
        array.push(object);
      }
      pageObject.put('Contents', array);
    }
    this.addFallbackFonts(doc, session, last.state, pageObject, fresh);
  }

  /** Adds the fallback fonts the content uses to the page's own copy of its resources. */
  private addFallbackFonts(
    doc: Mupdf.PDFDocument,
    session: Session,
    state: PageState,
    pageObject: Mupdf.PDFObject,
    fresh: boolean,
  ): void {
    const used = new Map<string, Set<number>>();
    for (const glyph of state.text.glyphs) {
      if (session.fallbacks.byResource(glyph.font) !== null) {
        const codes = used.get(glyph.font) ?? new Set<number>();
        codes.add(glyph.code);
        used.set(glyph.font, codes);
      }
    }
    const base = fresh
      ? pageObject.getInheritable('Resources')
      : session.originalResources.isNull()
        ? pageObject.getInheritable('Resources')
        : session.originalResources;
    const resources = doc.newDictionary();
    if (!base.isNull()) {
      base.forEach((value, key) => {
        resources.put(key, value);
      });
    }
    if (used.size === 0) {
      if (!fresh) {
        pageObject.put('Resources', base);
      }
      return;
    }
    const fonts = doc.newDictionary();
    const existing = resources.get('Font');
    if (!existing.isNull()) {
      existing.forEach((value, key) => {
        fonts.put(key, value);
      });
    }
    for (const [resource, codes] of used) {
      const fallback = session.fallbacks.byResource(resource);
      if (fallback === null) {
        continue;
      }
      fonts.put(
        resource,
        this.fontObject(
          doc,
          fallback.key,
          fallback.vertical,
          [...codes].sort((a, b) => a - b),
          fresh,
        ),
      );
    }
    resources.put('Font', fonts);
    pageObject.put('Resources', resources);
  }

  /** A Type 0 font with the glyphs used, made in a scratch document and copied into `doc`. */
  private fontObject(
    doc: Mupdf.PDFDocument,
    key: string,
    vertical: boolean,
    codes: readonly number[],
    fresh: boolean,
  ): Mupdf.PDFObject {
    const cacheKey = `${key}|${vertical ? 'v' : 'h'}|${codes.join(',')}`;
    const cached = fresh ? undefined : this.fontObjects.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
    const program = this.loadedFiles.get(key) ?? this.files(key);
    if (program === null) {
      throw new Error(`Font ${key} is not loaded`);
    }
    const font = new this.mupdf.Font(key.replace(':', '-'), compactFontProgram(program));
    const scratch = new this.mupdf.PDFDocument();
    try {
      const reference = scratch.addFont(font);
      if (vertical) {
        reference.put('Encoding', scratch.newName('Identity-V'));
      }
      const hex = codes.map((c) => c.toString(HEX_RADIX).padStart(HEX_DIGITS, '0')).join('');
      const page = scratch.addPage(
        [0, 0, 1, 1],
        0,
        scratch.addObject({ Font: { F: reference } }),
        `BT /F 1 Tf <${hex}> Tj ET`,
      );
      scratch.insertPage(-1, page);
      try {
        // Keep only the used glyphs (TrueType; CFF subsetting is not available in MuPDF).
        scratch.subsetFonts();
      } catch {
        // The whole font is embedded instead.
      }
      const object = doc.graftObject(reference);
      if (!fresh) {
        this.fontObjects.set(cacheKey, object);
      }
      return object;
    } finally {
      scratch.destroy();
      font.destroy();
    }
  }

  private view(session: Session, page: PageInfo): PageTextView {
    const state = session.steps.at(-1)?.state ?? session.initial;
    const toDisplay: Matrix = pdfToDisplayMatrix(page.cropBox, page.rotation);
    const point = (p: Point): Point => applyToPoint(toDisplay, p);
    const vector = (v: Point): Point => {
      const [a, b, c, d] = toDisplay;
      return { x: a * v.x + c * v.y, y: b * v.x + d * v.y };
    };
    const lines: TextLineView[] = state.layout.lines.map((line) => ({
      index: line.index,
      block: line.block,
      origin: point(line.origin),
      along: vector(line.along),
      up: vector(line.up),
      side: vector(line.side),
      em: line.em,
      invisible: line.invisible,
      text: unitsToText(line.units),
      quad: line.quad.map(point) as unknown as TextLineView['quad'],
      units: line.units.map((unit) => {
        const glyph = unit.glyph === null ? undefined : state.text.glyphs[unit.glyph];
        const font = glyph === undefined ? null : session.fonts(glyph.font);
        return {
          kind: unit.kind,
          glyph: unit.glyph,
          text: unit.text,
          atomic: unit.atomic,
          script: unit.script,
          fraction: unit.fraction,
          start: unit.start,
          end: unit.end,
          quad: unit.quad.map(point) as unknown as TextLineView['quad'],
          baseline:
            glyph === undefined
              ? 0
              : (glyph.origin.x - line.origin.x) * line.up.x +
                (glyph.origin.y - line.origin.y) * line.up.y,
          size: glyph === undefined ? line.em : glyphAxes(glyph).em,
          font: cleanName(font),
          tex: font === null ? false : texFamily(font.baseFont) !== null,
          fallback: glyph !== undefined && session.fallbacks.byResource(glyph.font) !== null,
          color: glyph === undefined ? null : fillColor(glyph.fill),
        };
      }),
    }));
    return {
      pageIndex: session.pageIndex,
      edits: session.steps.length,
      lines,
      blocks: state.layout.blocks.map((block) => ({
        index: block.index,
        key: Math.min(
          ...block.lines.flatMap((l) =>
            (state.layout.lines[l]?.units ?? []).flatMap((u) =>
              u.glyph === null ? [] : [u.glyph],
            ),
          ),
        ),
        lines: block.lines,
        quad: block.quad.map(point) as unknown as TextLineView['quad'],
      })),
    };
  }
}
