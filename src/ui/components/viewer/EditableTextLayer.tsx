import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { replaceableLines } from '../../../application/use-cases';
import type { DocumentId, PageInfo } from '../../../domain/document';
import type { Rect } from '../../../domain/geometry';
import type { EditableLine, HexColor, TextObject } from '../../../domain/objects';
import { dominantColor, objectsOnPage } from '../../../domain/objects';
import { useEditorActions } from '../../hooks/useEditorActions';
import { useEditableText } from '../../hooks/usePageData';
import { useEditorStore } from '../../store/editorStore';

interface EditableTextLayerProps {
  readonly documentId: DocumentId;
  readonly page: PageInfo;
  readonly zoom: number;
  /** Page width in display points (to map the bitmap's pixels). */
  readonly width: number;
}

interface Target {
  readonly key: string;
  readonly lines: readonly EditableLine[];
  readonly bbox: Rect;
  readonly text: string;
}

/** At most this many pixels per side are read when sampling the background. */
const SAMPLE_GRID = 24;
const RGBA = 4;
const LABEL_LENGTH = 60;

function union(rects: readonly Rect[]): Rect {
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.width));
  const y1 = Math.max(...rects.map((r) => r.y + r.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Most common colour of the rendered page inside the rectangles: the paper behind the text. */
function sampleBackground(
  pageElement: HTMLElement | null,
  rects: readonly Rect[],
  width: number,
): HexColor {
  const canvas = pageElement?.querySelector<HTMLCanvasElement>('canvas[data-page-canvas]');
  const context = canvas?.getContext('2d', { willReadFrequently: true });
  if (canvas === null || canvas === undefined || context === null || context === undefined) {
    return '#ffffff';
  }
  const scale = canvas.width / width;
  const samples: number[][] = [];
  for (const rect of rects) {
    const x = Math.max(0, Math.floor(rect.x * scale));
    const y = Math.max(0, Math.floor(rect.y * scale));
    const w = Math.max(1, Math.min(canvas.width - x, Math.ceil(rect.width * scale)));
    const h = Math.max(1, Math.min(canvas.height - y, Math.ceil(rect.height * scale)));
    const data = context.getImageData(x, y, w, h).data;
    const stepX = Math.max(1, Math.floor(w / SAMPLE_GRID));
    const stepY = Math.max(1, Math.floor(h / SAMPLE_GRID));
    for (let row = 0; row < h; row += stepY) {
      for (let col = 0; col < w; col += stepX) {
        const offset = (row * w + col) * RGBA;
        samples.push([data[offset] ?? 0, data[offset + 1] ?? 0, data[offset + 2] ?? 0]);
      }
    }
  }
  return samples.length === 0 ? '#ffffff' : dominantColor(samples);
}

/**
 * Shown with the "edit text" tool: every line (or paragraph) of the PDF's own text becomes a
 * clickable area. A click replaces it with an editable text box in the same place.
 */
export function EditableTextLayer({ documentId, page, zoom, width }: EditableTextLayerProps) {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const blocks = useEditableText(documentId, page.index, true);
  const scope = useEditorStore((s) => s.editTextScope);
  const objects = useEditorStore((s) => s.snapshot.model.objects);
  const [busy, setBusy] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);

  const targets = useMemo<readonly Target[]>(() => {
    const texts = objectsOnPage({ objects }, page.index).filter(
      (o): o is TextObject => o.kind === 'text',
    );
    return (blocks ?? []).flatMap((block, b) => {
      const lines = replaceableLines(block.lines, texts, page);
      if (scope === 'paragraph') {
        return lines.length === 0
          ? []
          : [
              {
                key: `${b}`,
                lines,
                bbox: union(lines.map((l) => l.bbox)),
                text: lines.map((l) => l.text).join(' '),
              },
            ];
      }
      return lines.map((line, i) => ({
        key: `${b}:${i}`,
        lines: [line],
        bbox: line.bbox,
        text: line.text,
      }));
    });
  }, [blocks, objects, page, scope]);

  const replace = (target: Target): void => {
    if (busy) {
      return;
    }
    setBusy(true);
    const background = sampleBackground(
      hostRef.current?.parentElement ?? null,
      target.lines.map((l) => l.bbox),
      width,
    );
    void actions.replaceText(page.index, target.lines, background).finally(() => {
      setBusy(false);
    });
  };

  return (
    <div
      ref={hostRef}
      className="pointer-events-none absolute inset-0"
      data-testid={`editable-text-${page.index}`}
      data-ready={blocks !== null}
      aria-busy={busy}
    >
      {targets.map((target) => (
        <button
          key={target.key}
          type="button"
          disabled={busy}
          data-testid="editable-line"
          aria-label={t('editText.target', {
            text:
              target.text.length > LABEL_LENGTH
                ? `${target.text.slice(0, LABEL_LENGTH)}…`
                : target.text,
          })}
          title={t('editText.hover')}
          className="pointer-events-auto absolute cursor-text rounded-[2px] outline-1 outline-accent-500/40 outline-dashed hover:bg-accent-500/10 hover:outline-2 hover:outline-accent-600 hover:outline-solid focus-visible:bg-accent-500/10 focus-visible:outline-2 focus-visible:outline-accent-600 disabled:cursor-wait"
          style={{
            left: target.bbox.x * zoom,
            top: target.bbox.y * zoom,
            width: target.bbox.width * zoom,
            height: target.bbox.height * zoom,
          }}
          onClick={() => {
            replace(target);
          }}
        />
      ))}
    </div>
  );
}
