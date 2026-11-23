import { describe, expect, it } from 'vitest';
import type { PageInfo } from '../../domain/document';
import { frameToDisplay, localToDisplay } from '../../domain/objects';
import { EditorSession } from '../commands';
import { createInk, createLine, createPolygon, DEFAULT_PEN_STYLE, eraseObjects } from './drawing';
import { DEFAULT_SHAPE_STYLE, restyleObject, transformObject } from './objectEditing';

const page: PageInfo = { index: 0, rotation: 90, cropBox: { x: 0, y: 0, width: 595, height: 842 } };
const lookup = (): PageInfo => page;
let n = 0;
const newId = (): string => `o${++n}`;

describe('drawing use cases', () => {
  it('creates a line whose points stay where they were drawn, also on a rotated page', () => {
    const session = new EditorSession();
    session.execute(
      createLine(
        page,
        [
          { x: 100, y: 100 },
          { x: 300, y: 150 },
        ],
        DEFAULT_SHAPE_STYLE,
        true,
        newId,
      )!,
    );
    const line = session.snapshot.model.objects[0]!;
    if (line.kind !== 'line') {
      throw new Error('not a line');
    }
    const shown = localToDisplay(line.points, frameToDisplay(line.frame, page));
    expect(shown[0]!.x).toBeCloseTo(100);
    expect(shown[1]!.y).toBeCloseTo(150);
    expect(line.arrowEnd).toBe(true);
  });

  it('ignores lines that are only a click and polygons with fewer than 3 points', () => {
    expect(
      createLine(
        page,
        [
          { x: 1, y: 1 },
          { x: 1.5, y: 1 },
        ],
        DEFAULT_SHAPE_STYLE,
        false,
        newId,
      ),
    ).toBeNull();
    expect(
      createPolygon(
        page,
        [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
        ],
        DEFAULT_SHAPE_STYLE,
        newId,
      ),
    ).toBeNull();
  });

  it('scales the points of a drawing when its frame is resized, keeping the line width', () => {
    const session = new EditorSession();
    const points = [
      { x: 0, y: 0 },
      { x: 100, y: 50 },
    ];
    session.execute(createInk(page, points, null, DEFAULT_PEN_STYLE, false, newId)!);
    const ink = session.snapshot.model.objects[0]!;
    const display = frameToDisplay(ink.frame, page);
    session.execute(
      transformObject(
        session.snapshot.model,
        ink.id,
        { ...display, width: display.width * 2 - 3 * 2 + 3 * 2 },
        lookup,
        'transform',
      )!,
    );
    const scaled = session.snapshot.model.objects[0]!;
    if (scaled.kind !== 'ink') {
      throw new Error('not ink');
    }
    const xs = scaled.points.map((p) => p.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(150);
    expect(scaled.width).toBe(DEFAULT_PEN_STYLE.width);
  });

  it('changes arrowheads and line style, and erases drawings in one step', () => {
    const session = new EditorSession();
    session.execute(
      createLine(
        page,
        [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
        ],
        DEFAULT_SHAPE_STYLE,
        false,
        newId,
      )!,
    );
    session.execute(
      createInk(
        page,
        [
          { x: 0, y: 0 },
          { x: 10, y: 10 },
        ],
        [0.2, 0.8],
        DEFAULT_PEN_STYLE,
        false,
        newId,
      )!,
    );
    const [line, ink] = session.snapshot.model.objects;
    session.execute(
      restyleObject(
        session.snapshot.model,
        line!.id,
        { arrowStart: true, lineStyle: 'dashed' },
        0,
      )!,
    );
    const updated = session.snapshot.model.objects[0]!;
    expect(updated.kind === 'line' && updated.arrowStart && updated.lineStyle).toBe('dashed');
    session.execute(eraseObjects(session.snapshot.model, [line!.id, ink!.id])!);
    expect(session.snapshot.model.objects).toHaveLength(0);
    expect(session.snapshot.undoLabel).toBe('erase');
    session.undo();
    expect(session.snapshot.model.objects).toHaveLength(2);
  });
});
