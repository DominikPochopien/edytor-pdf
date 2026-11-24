import type {
  ClipboardEvent,
  CompositionEvent,
  KeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PageTextView, Quad, TextLineView } from '../../../application/ports';
import type { PageInfo } from '../../../domain/document';
import type { Point } from '../../../domain/geometry';
import { displaySize } from '../../../domain/geometry';
import { useEditorActions } from '../../hooks/useEditorActions';
import { selectedSpans, usePageTextView, useTextEditor } from '../../hooks/useTextEditor';
import type { TextCaret } from '../../store/editorStore';
import { useEditorStore } from '../../store/editorStore';
import { setTextInputFocus } from './textInputFocus';

interface TextEditLayerProps {
  readonly page: PageInfo;
  readonly zoom: number;
}

/** Caret from this far below to this far above the baseline (ems). */
const CARET_BELOW_EM = 0.25;
const CARET_ABOVE_EM = 0.85;
/** A click this close (points) to a line still hits it. */
const HIT_TOLERANCE = 2;

function inQuad(p: Point, quad: Quad, tolerance: number): boolean {
  // The quad is convex: the point is inside when it is on the same side of every edge.
  let sign = 0;
  for (let i = 0; i < quad.length; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % quad.length];
    if (a === undefined || b === undefined) {
      return false;
    }
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const cross = ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / length;
    if (Math.abs(cross) <= tolerance) {
      continue;
    }
    const side = Math.sign(cross);
    if (sign !== 0 && side !== sign) {
      return false;
    }
    sign = side;
  }
  return true;
}

function boundary(line: TextLineView, unit: number): number {
  const units = line.units;
  if (unit < units.length) {
    return units[unit]?.start ?? 0;
  }
  return units[units.length - 1]?.end ?? 0;
}

/** Tangent of the slant of a line's glyphs (0 for upright text). */
function slant(line: TextLineView): number {
  const across = line.side.x * line.up.x + line.side.y * line.up.y;
  return across === 0 ? 0 : (line.side.x * line.along.x + line.side.y * line.along.y) / across;
}

/** The unit boundary of a line nearest to a point (display space). */
function caretAt(line: TextLineView, p: Point): number {
  const dx = p.x - line.origin.x;
  const dy = p.y - line.origin.y;
  // On slanted text, the point is moved along the slant down to the baseline first.
  const height = dx * line.up.x + dy * line.up.y;
  const along = dx * line.along.x + dy * line.along.y - height * slant(line);
  let best = 0;
  let distance = Infinity;
  for (let unit = 0; unit <= line.units.length; unit++) {
    const d = Math.abs(boundary(line, unit) - along);
    if (d < distance) {
      best = unit;
      distance = d;
    }
  }
  return best;
}

/** Middle of the x-height above the baseline (ems): where a click on a line usually lands. */
const LINE_CENTER_EM = 0.3;

/** A point inside the start of a line (view coordinates; used to click it in tests). */
function anchorOf(line: TextLineView, zoom: number): string {
  const across = line.side.x * line.up.x + line.side.y * line.up.y || 1;
  const height = (LINE_CENTER_EM * line.em) / across;
  const x = line.origin.x + line.side.x * height;
  const y = line.origin.y + line.side.y * height;
  return `${x * zoom},${y * zoom}`;
}

/** The line under a point; overlapping boxes (tall radicals) go to the nearest baseline. */
function lineAt(view: PageTextView, p: Point, lines?: readonly number[]): TextLineView | undefined {
  const candidates = (lines === undefined ? view.lines : lines.map((i) => view.lines[i])).filter(
    (l): l is TextLineView => l !== undefined && inQuad(p, l.quad, HIT_TOLERANCE),
  );
  let best: TextLineView | undefined;
  let distance = Infinity;
  for (const line of candidates) {
    const offset = (p.x - line.origin.x) * line.up.x + (p.y - line.origin.y) * line.up.y;
    const d = Math.abs(offset - LINE_CENTER_EM * line.em);
    if (d < distance) {
      best = line;
      distance = d;
    }
  }
  return best;
}

function points(quad: Quad, zoom: number): string {
  return quad.map((p) => `${p.x * zoom},${p.y * zoom}`).join(' ');
}

function caretPoints(line: TextLineView, unit: number): [Point, Point] {
  const a = boundary(line, unit);
  const base = { x: line.origin.x + line.along.x * a, y: line.origin.y + line.along.y * a };
  return [
    {
      x: base.x - line.up.x * CARET_BELOW_EM * line.em,
      y: base.y - line.up.y * CARET_BELOW_EM * line.em,
    },
    {
      x: base.x + line.up.x * CARET_ABOVE_EM * line.em,
      y: base.y + line.up.y * CARET_ABOVE_EM * line.em,
    },
  ];
}

/**
 * The "edit text" tool over one page: lines of the PDF's own text can be clicked; the block then
 * gets a caret and a selection, and keys edit the glyphs in place (the page bitmap shows the
 * real result, rendered by the engine).
 */
export function TextEditLayer({ page, zoom }: TextEditLayerProps) {
  const { t } = useTranslation();
  const view = usePageTextView(page.index, true);
  const editing = useEditorStore((s) =>
    s.textEditing?.pageIndex === page.index ? s.textEditing : null,
  );
  const editor = useTextEditor();
  const actions = useEditorActions();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [dragging, setDragging] = useState(false);
  const composingRef = useRef(false);
  const size = useMemo(() => displaySize(page.cropBox, page.rotation), [page]);

  const toDisplay = (clientX: number, clientY: number): Point => {
    const rect = svgRef.current?.getBoundingClientRect();
    return rect === undefined
      ? { x: 0, y: 0 }
      : { x: (clientX - rect.left) / zoom, y: (clientY - rect.top) / zoom };
  };

  useEffect(() => {
    if (editing !== null) {
      setTextInputFocus(() => inputRef.current?.focus({ preventScroll: true }));
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [editing]);

  // Typed text arrives as native "beforeinput" (React's onBeforeInput is a different event
  // without inputType); AltGr letters, IME results and mobile keyboards all come this way.
  const editingNow = editing !== null;
  useEffect(() => {
    const input = inputRef.current;
    if (!editingNow || input === null) {
      return undefined;
    }
    const onBeforeInput = (event: InputEvent): void => {
      if (event.isComposing || composingRef.current) {
        return;
      }
      event.preventDefault();
      switch (event.inputType) {
        case 'insertText':
        case 'insertReplacementText':
          if (event.data !== null && event.data !== '') {
            void editor.insert(event.data);
          }
          break;
        case 'deleteContentBackward':
          void editor.deleteBackward(false);
          break;
        case 'deleteContentForward':
          void editor.deleteForward(false);
          break;
        case 'deleteWordBackward':
          void editor.deleteBackward(true);
          break;
        case 'deleteWordForward':
          void editor.deleteForward(true);
          break;
        default:
          break;
      }
    };
    input.addEventListener('beforeinput', onBeforeInput);
    return () => {
      input.removeEventListener('beforeinput', onBeforeInput);
    };
  }, [editingNow, editor]);

  // A click outside the page text, the panel and the field ends editing.
  useEffect(() => {
    if (editing === null) {
      return undefined;
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Element | null;
      if (target?.closest('[data-text-edit-layer],[data-testid="properties-panel"]') === null) {
        editor.exit();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [editing, editor]);

  if (view === null) {
    return null;
  }
  const block = editing === null ? undefined : view.blocks[editing.block];
  const blockLines = block?.lines ?? [];
  const caretLine = editing === null ? undefined : view.lines[editing.caret.line];

  const startAt = (event: ReactPointerEvent<SVGSVGElement>): void => {
    const p = toDisplay(event.clientX, event.clientY);
    if (editing !== null) {
      const line = lineAt(view, p, blockLines);
      if (line !== undefined) {
        event.preventDefault();
        editor.moveCaret({ line: line.index, unit: caretAt(line, p) }, event.shiftKey);
        svgRef.current?.setPointerCapture(event.pointerId);
        setDragging(true);
        inputRef.current?.focus({ preventScroll: true });
        return;
      }
    }
    const line = lineAt(view, p);
    if (line === undefined) {
      if (editing !== null) {
        editor.exit();
      }
      return;
    }
    event.preventDefault();
    if (line.invisible) {
      // Letters of a scan: the OCR text cannot be edited in place (the picture would stay).
      void actions.replaceOcrLine(page.index, line);
      return;
    }
    void editor.enter(page.index, line.index, caretAt(line, p));
  };

  const dragTo = (event: ReactPointerEvent<SVGSVGElement>): void => {
    if (!dragging || editing === null) {
      return;
    }
    const p = toDisplay(event.clientX, event.clientY);
    const line = lineAt(view, p, blockLines) ?? caretLine;
    if (line !== undefined) {
      editor.moveCaret({ line: line.index, unit: caretAt(line, p) }, true);
    }
  };

  const selectWord = (event: ReactPointerEvent<SVGSVGElement>): void => {
    if (editing === null || caretLine === undefined) {
      return;
    }
    const p = toDisplay(event.clientX, event.clientY);
    const unit = caretAt(caretLine, p);
    const units = caretLine.units;
    let from = unit;
    let to = unit;
    while (from > 0 && units[from - 1]?.text !== ' ') {
      from--;
    }
    while (to < units.length && units[to]?.text !== ' ') {
      to++;
    }
    editor.moveCaret({ line: caretLine.index, unit: from }, false);
    editor.moveCaret({ line: caretLine.index, unit: to }, true);
  };

  const moveTo = (caret: TextCaret, extend: boolean): void => {
    editor.moveCaret(caret, extend);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (editing === null || caretLine === undefined || composingRef.current) {
      return;
    }
    const ctrl = event.ctrlKey || event.metaKey;
    const { caret } = editing;
    const units = caretLine.units;
    const order = blockLines;
    const position = order.indexOf(caret.line);
    const wordMove = (direction: -1 | 1): number => {
      let unit = caret.unit + direction;
      while (
        unit > 0 &&
        unit < units.length &&
        units[direction < 0 ? unit - 1 : unit]?.text !== ' '
      ) {
        unit += direction;
      }
      return Math.max(0, Math.min(units.length, unit));
    };
    const verticalMove = (direction: -1 | 1): TextCaret | null => {
      const target = view.lines[order[position + direction] ?? -1];
      if (target === undefined) {
        return null;
      }
      const [bottom] = caretPoints(caretLine, caret.unit);
      return { line: target.index, unit: caretAt(target, bottom) };
    };
    let handled = true;
    switch (event.key) {
      case 'ArrowLeft':
        moveTo(
          { line: caret.line, unit: ctrl ? wordMove(-1) : Math.max(0, caret.unit - 1) },
          event.shiftKey,
        );
        break;
      case 'ArrowRight':
        moveTo(
          { line: caret.line, unit: ctrl ? wordMove(1) : Math.min(units.length, caret.unit + 1) },
          event.shiftKey,
        );
        break;
      case 'ArrowUp':
      case 'ArrowDown': {
        const next = verticalMove(event.key === 'ArrowUp' ? -1 : 1);
        if (next !== null) {
          moveTo(next, event.shiftKey);
        }
        break;
      }
      case 'Home':
        moveTo({ line: caret.line, unit: 0 }, event.shiftKey);
        break;
      case 'End':
        moveTo({ line: caret.line, unit: units.length }, event.shiftKey);
        break;
      case 'Backspace':
        void editor.deleteBackward(ctrl);
        break;
      case 'Delete':
        void editor.deleteForward(ctrl);
        break;
      case 'Escape':
        editor.exit();
        break;
      case 'Enter':
        // In-place editing keeps the lines where they are.
        break;
      default:
        handled = false;
    }
    if (!handled && ctrl) {
      handled = true;
      const key = event.key.toLowerCase();
      if (key === 'a') {
        editor.selectAll();
      } else if (key === 'z' && !event.shiftKey) {
        actions.undo();
      } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
        actions.redo();
      } else {
        handled = false;
      }
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const onCompositionEnd = (event: CompositionEvent<HTMLTextAreaElement>): void => {
    composingRef.current = false;
    if (inputRef.current !== null) {
      inputRef.current.value = '';
    }
    if (event.data !== '') {
      void editor.insert(event.data);
    }
  };

  const onCopy = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    event.preventDefault();
    event.clipboardData.setData('text/plain', editor.selectedText());
  };

  const onCut = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    onCopy(event);
    void editor.deleteBackward(false);
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain').replace(/\s*[\r\n]+\s*/g, ' ');
    if (text !== '') {
      void editor.insert(text);
    }
  };

  const selection = editing === null ? [] : selectedSpans(editing, view);
  const caret =
    editing === null || caretLine === undefined ? null : caretPoints(caretLine, editing.caret.unit);

  return (
    <div
      className="pointer-events-none absolute inset-0"
      data-text-edit-layer
      data-testid={`text-edit-layer-${page.index}`}
      data-ready="true"
    >
      <svg
        ref={svgRef}
        width={size.width * zoom}
        height={size.height * zoom}
        className="pointer-events-auto absolute inset-0 cursor-text"
        style={{ pointerEvents: 'none' }}
        onPointerDown={startAt}
        onPointerMove={dragTo}
        onPointerUp={() => {
          setDragging(false);
        }}
        onDoubleClick={selectWord}
      >
        {view.lines.map((line) => {
          const inBlock = blockLines.includes(line.index);
          return (
            <polygon
              key={line.index}
              points={points(line.quad, zoom)}
              data-testid="text-line"
              data-line={line.index}
              data-text={line.text}
              data-units={line.units.map((u) => u.text).join('')}
              data-anchor={anchorOf(line, zoom)}
              data-invisible={line.invisible}
              aria-label={t('editText.target', { text: line.text })}
              className={
                inBlock
                  ? 'fill-transparent'
                  : line.invisible
                    ? 'fill-amber-400/0 stroke-amber-500/60 hover:fill-amber-400/10'
                    : 'fill-accent-500/0 stroke-accent-500/30 hover:fill-accent-500/10 hover:stroke-accent-600'
              }
              style={{ pointerEvents: 'all', strokeDasharray: inBlock ? undefined : '3 2' }}
              strokeWidth={1}
            />
          );
        })}
        {block !== undefined && (
          <polygon
            points={points(block.quad, zoom)}
            data-testid="text-edit-block"
            className="fill-none stroke-accent-600"
            strokeWidth={1.5}
            style={{ pointerEvents: 'none' }}
          />
        )}
        {selection.flatMap(({ line, from, to }) =>
          line.units
            .slice(from, to)
            .map((unit, i) => (
              <polygon
                key={`${line.index}:${from + i}`}
                points={points(unit.quad, zoom)}
                data-testid="text-selection"
                className="fill-accent-500/30"
                style={{ pointerEvents: 'none' }}
              />
            )),
        )}
        {caret !== null && (
          <line
            x1={caret[0].x * zoom}
            y1={caret[0].y * zoom}
            x2={caret[1].x * zoom}
            y2={caret[1].y * zoom}
            data-testid="text-caret"
            className="text-caret stroke-accent-700"
            strokeWidth={1.5}
            style={{ pointerEvents: 'none' }}
          />
        )}
      </svg>
      {editing !== null && caret !== null && (
        <textarea
          ref={inputRef}
          aria-label={t('editText.input')}
          data-testid="text-edit-input"
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          className="pointer-events-auto absolute size-px resize-none overflow-hidden border-0 p-0 opacity-0 outline-none"
          style={{ left: caret[1].x * zoom, top: caret[1].y * zoom }}
          onKeyDown={onKeyDown}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={onCompositionEnd}
          onCopy={onCopy}
          onCut={onCut}
          onPaste={onPaste}
        />
      )}
    </div>
  );
}
