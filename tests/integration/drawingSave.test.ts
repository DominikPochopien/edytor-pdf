import * as mupdf from 'mupdf';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Command } from '../../src/application/commands';
import { EditorSession } from '../../src/application/commands';
import { NO_EXPORT_RESOURCES } from '../../src/application/ports';
import {
  createInk,
  createLine,
  createPolygon,
  createShape,
  DEFAULT_HIGHLIGHTER_STYLE,
  DEFAULT_SHAPE_STYLE,
} from '../../src/application/use-cases';
import type { DocumentInfo } from '../../src/domain/document';
import { MupdfEngine } from '../../src/infrastructure/mupdf/MupdfEngine';
import { polishPdf, rotatedPdf } from '../fixtures/pdfFactory';
import { QPDF_AVAILABLE, qpdfCheck } from './qpdf';

let engine: MupdfEngine;
let n = 0;
const newId = (): string => `d${++n}`;

beforeAll(() => {
  engine = new MupdfEngine(mupdf);
});

function open(bytes: Uint8Array): DocumentInfo {
  const result = engine.open(bytes);
  if (!result.ok || result.value.status !== 'opened') {
    throw new Error(JSON.stringify(result));
  }
  return result.value.document;
}

function saveWith(info: DocumentInfo, commands: (Command | null)[]): DocumentInfo {
  const session = new EditorSession();
  for (const command of commands) {
    if (command === null) {
      throw new Error('command not created');
    }
    session.execute(command);
  }
  const result = engine.exportDocument(
    info.id,
    session.snapshot.model.objects,
    NO_EXPORT_RESOURCES,
  );
  if (!result.ok) {
    throw new Error(result.detail);
  }
  if (QPDF_AVAILABLE) {
    expect(qpdfCheck(result.value).status).toBe(0);
  }
  return open(result.value);
}

function pixel(info: DocumentInfo, pageIndex: number, x: number, y: number): number[] {
  const result = engine.renderPage(info.id, pageIndex, 1);
  if (!result.ok) {
    throw new Error(result.detail);
  }
  const { width, pixels } = result.value;
  const at = (Math.round(y) * width + Math.round(x)) * 4;
  return Array.from(pixels.slice(at, at + 3));
}

const WHITE = [255, 255, 255];
const RED = { ...DEFAULT_SHAPE_STYLE, stroke: '#ff0000', fill: '#ff0000', strokeWidth: 2 };

describe('saving drawings and shapes', () => {
  it('draws an ellipse: filled centre, empty corners', () => {
    const info = open(polishPdf());
    const page = info.pages[0]!;
    const saved = saveWith(info, [
      createShape(
        page,
        { center: { x: 300, y: 500 }, width: 200, height: 100, angle: 0 },
        newId,
        'ellipse',
        RED,
      ),
    ]);
    expect(pixel(saved, 0, 300, 500)).toEqual([255, 0, 0]);
    expect(pixel(saved, 0, 205, 455)).toEqual(WHITE);
  });

  it('draws a line with an arrowhead at the end', () => {
    const info = open(polishPdf());
    const page = info.pages[0]!;
    const style = { ...RED, strokeWidth: 3 };
    const saved = saveWith(info, [
      createLine(
        page,
        [
          { x: 100, y: 600 },
          { x: 400, y: 600 },
        ],
        style,
        true,
        newId,
      ),
    ]);
    expect(pixel(saved, 0, 250, 600)).toEqual([255, 0, 0]);
    // The arrowhead is wider than the line.
    expect(pixel(saved, 0, 392, 603)).toEqual([255, 0, 0]);
    expect(pixel(saved, 0, 250, 604)).toEqual(WHITE);
  });

  it('draws dashed lines with gaps', () => {
    const info = open(polishPdf());
    const page = info.pages[0]!;
    const style = { ...RED, strokeWidth: 4, lineStyle: 'dashed' as const };
    const saved = saveWith(info, [
      createLine(
        page,
        [
          { x: 100, y: 650 },
          { x: 400, y: 650 },
        ],
        style,
        false,
        newId,
      ),
    ]);
    const samples = Array.from({ length: 60 }, (_, i) => pixel(saved, 0, 110 + i * 2, 650)[1]);
    expect(samples.some((g) => g === 0)).toBe(true);
    expect(samples.some((g) => g === 255)).toBe(true);
  });

  it('draws a filled polygon', () => {
    const info = open(polishPdf());
    const page = info.pages[0]!;
    const saved = saveWith(info, [
      createPolygon(
        page,
        [
          { x: 100, y: 700 },
          { x: 200, y: 700 },
          { x: 150, y: 780 },
        ],
        RED,
        newId,
      ),
    ]);
    expect(pixel(saved, 0, 150, 730)).toEqual([255, 0, 0]);
    expect(pixel(saved, 0, 110, 770)).toEqual(WHITE);
  });

  it('draws a pen stroke whose width follows the pressure', () => {
    const info = open(polishPdf());
    const page = info.pages[0]!;
    const points = Array.from({ length: 30 }, (_, i) => ({ x: 100 + i * 10, y: 400 }));
    const pressures = points.map((_, i) => i / 29);
    const style = { color: '#000000', width: 10, opacity: 1 };
    const saved = saveWith(info, [createInk(page, points, pressures, style, false, newId)]);
    const thickness = (x: number): number =>
      Array.from({ length: 21 }, (_, i) => pixel(saved, 0, x, 390 + i)[0]!).filter((v) => v < 128)
        .length;
    expect(thickness(370)).toBeGreaterThan(thickness(130));
    expect(thickness(370)).toBeGreaterThanOrEqual(8);
  });

  it('a highlighter keeps text under it readable (multiply)', () => {
    const info = open(polishPdf());
    const page = info.pages[0]!;
    // Over the Polish sentence (display y ≈ 97).
    const points = [
      { x: 70, y: 97 },
      { x: 400, y: 97 },
    ];
    const saved = saveWith(info, [
      createInk(page, points, null, { ...DEFAULT_HIGHLIGHTER_STYLE, opacity: 1 }, true, newId),
    ]);
    const result = engine.renderPage(saved.id, 0, 1);
    if (!result.ok) {
      throw new Error(result.detail);
    }
    const { width, pixels } = result.value;
    let dark = 0;
    let yellow = 0;
    for (let x = 75; x < 395; x++) {
      for (let y = 90; y < 104; y++) {
        const i = (y * width + x) * 4;
        const [r, g, b] = [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!];
        if (r < 80 && g < 80) {
          dark += 1;
        } else if (r > 200 && g > 160 && b < 80) {
          yellow += 1;
        }
      }
    }
    expect(dark).toBeGreaterThan(50);
    expect(yellow).toBeGreaterThan(500);
    const text = engine.getPageText(saved.id, 0);
    expect(text.ok && text.value).toContain('Zażółć gęślą jaźń');
  });

  it('places drawings correctly on rotated pages', () => {
    const info = open(rotatedPdf());
    const commands = info.pages.map((page) =>
      createShape(
        page,
        { center: { x: 150, y: 120 }, width: 40, height: 40, angle: 0 },
        newId,
        'ellipse',
        RED,
      ),
    );
    const saved = saveWith(info, commands);
    for (const page of saved.pages) {
      expect(pixel(saved, page.index, 150, 120)).toEqual([255, 0, 0]);
    }
  });
});
