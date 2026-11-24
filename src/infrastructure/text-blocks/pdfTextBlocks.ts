import { TextTransformCommand } from '../../application/commands';
import type { PageTextView, TextBlockAdapter, TextLineView } from '../../application/ports';
import type { PageLookup } from '../../application/use-cases';
import { MERGE_WINDOW_MS } from '../../application/use-cases';
import type { Point } from '../../domain/geometry';
import { pdfToDisplayMatrix } from '../../domain/geometry';
import type { PageTextEdit } from '../../domain/objects';
import type { TextTransform } from '../../domain/pdf-text';
import type { TextBlock, TextBlockId } from '../../domain/text-blocks';
import { common, MIXED, parsePdfBlockId, pdfBlockId } from '../../domain/text-blocks';

const DEGREES = 180 / Math.PI;
/** Font names of bold and italic styles (TeX: cmbx, cmti, cmsl…). */
const BOLD_NAME = /bold|black|heavy|semibold|demi|cmbx|cmb\d/i;
const ITALIC_NAME = /italic|oblique|cmti|cmsl|cmmi|slanted/i;
/** Sizes are compared after rounding to this many decimals (PDF sizes carry noise). */
const SIZE_DIGITS = 1;
const DECIMAL = 10;

const dot = (a: Point, b: Point): number => a.x * b.x + a.y * b.y;

function roundSize(size: number): number {
  const factor = DECIMAL ** SIZE_DIGITS;
  return Math.round(size * factor) / factor;
}

/** The frame of lines: along their direction, around all their glyphs. */
function frameOf(lines: readonly TextLineView[]): TextBlock['frame'] | null {
  const [first] = lines;
  if (first === undefined) {
    return null;
  }
  const along = first.along;
  // Display space has y down: "down" from the text is along rotated by +90°.
  const down = { x: -along.y, y: along.x };
  const points = lines.flatMap((line) => [...line.quad, ...line.units.flatMap((u) => [...u.quad])]);
  const a = points.map((p) => dot(p, along));
  const d = points.map((p) => dot(p, down));
  const a0 = Math.min(...a);
  const a1 = Math.max(...a);
  const d0 = Math.min(...d);
  const d1 = Math.max(...d);
  const ca = (a0 + a1) / 2;
  const cd = (d0 + d1) / 2;
  return {
    center: { x: along.x * ca + down.x * cd, y: along.y * ca + down.y * cd },
    width: a1 - a0,
    height: d1 - d0,
    angle: Math.atan2(along.y, along.x) * DEGREES,
  };
}

function blocksOf(view: PageTextView): TextBlock[] {
  return view.blocks.flatMap((block) => {
    const lines = block.lines.flatMap((l) => view.lines[l] ?? []);
    const frame = frameOf(lines);
    // Lines of a scan's OCR layer are replaced by new text, not moved (see the edit tool).
    if (frame === null || lines.every((l) => l.invisible)) {
      return [];
    }
    const glyphs = lines.flatMap((l) => l.units).filter((u) => u.kind === 'glyph');
    const fonts = glyphs.map((u) => u.font);
    const font = common(fonts) ?? '';
    return [
      {
        id: pdfBlockId(view.pageIndex, block.key),
        source: 'pdf',
        pageIndex: view.pageIndex,
        frame,
        text: lines.map((l) => l.text).join('\n'),
        style: {
          font,
          fontSize: common(glyphs.map((u) => roundSize(u.size))) ?? MIXED,
          color: common(glyphs.map((u) => u.color)) ?? null,
          bold: common(fonts.map((f) => BOLD_NAME.test(f))) ?? false,
          italic: common(fonts.map((f) => ITALIC_NAME.test(f))) ?? false,
          underline: false,
          align: null,
          lineHeight: null,
        },
        originalFont: font,
      },
    ];
  });
}

/**
 * The PDF's own text as TextBlocks (from the page text models the editor has loaded). Moving
 * becomes a transform of the block's lines: only how its glyphs are positioned changes.
 */
export function pdfTextBlocks(
  views: Readonly<Record<number, PageTextView>>,
  pages: PageLookup,
): TextBlockAdapter {
  const cache = new Map<number, TextBlock[]>();
  const onPage = (pageIndex: number): TextBlock[] => {
    let blocks = cache.get(pageIndex);
    if (blocks === undefined) {
      const view = views[pageIndex];
      blocks = view === undefined ? [] : blocksOf(view);
      cache.set(pageIndex, blocks);
    }
    return blocks;
  };
  return {
    source: 'pdf',
    owns: (id) => parsePdfBlockId(id) !== null,
    blocksOnPage: onPage,
    block: (id) => {
      const parsed = parsePdfBlockId(id);
      return parsed === null ? null : (onPage(parsed.pageIndex).find((b) => b.id === id) ?? null);
    },
    move: (ids, dx, dy, now) => {
      const byPage = new Map<number, TextBlockId[]>();
      for (const id of ids) {
        const parsed = parsePdfBlockId(id);
        if (parsed !== null) {
          byPage.set(parsed.pageIndex, [...(byPage.get(parsed.pageIndex) ?? []), id]);
        }
      }
      const entries: PageTextEdit[] = [];
      for (const [pageIndex, pageIds] of byPage) {
        const view = views[pageIndex];
        const page = pages(pageIndex);
        if (view === undefined || page === undefined) {
          continue;
        }
        const wanted = new Set(pageIds);
        const glyphs = view.blocks
          .filter((b) => wanted.has(pdfBlockId(pageIndex, b.key)))
          .flatMap((b) => b.lines)
          .flatMap((l) => view.lines[l]?.units.find((u) => u.glyph !== null)?.glyph ?? []);
        // Display space → PDF user space (only the linear part matters for a vector).
        const [a, b, c, d] = pdfToDisplayMatrix(page.cropBox, page.rotation);
        const det = a * d - b * c;
        const x = (d * dx - c * dy) / det;
        const y = (a * dy - b * dx) / det;
        if (glyphs.length > 0 && (x !== 0 || y !== 0)) {
          const edit: TextTransform = { kind: 'transform', glyphs, matrix: [1, 0, 0, 1, x, y] };
          entries.push({ pageIndex, edit });
        }
      }
      if (entries.length === 0) {
        return null;
      }
      return new TextTransformCommand(
        entries,
        now === null
          ? undefined
          : { key: `move:${[...ids].sort().join(',')}`, at: now, windowMs: MERGE_WINDOW_MS },
      );
    },
  };
}
