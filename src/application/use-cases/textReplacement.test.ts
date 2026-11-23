import { describe, expect, it } from 'vitest';
import type { PageInfo } from '../../domain/document';
import type { EditableLine, TextObject, TextStyle } from '../../domain/objects';
import {
  baselineOffset,
  EMPTY_MODEL,
  frameToDisplay,
  LINE_BOX_FACTOR,
  textBlockHeight,
} from '../../domain/objects';
import { AddObjectsCommand, EditorSession } from '../commands';
import type { TextLayoutEngine } from '../ports';
import { editText } from './textEditing';
import type { ReplacementFont } from './textReplacement';
import {
  buildReplacement,
  displayRectToPdf,
  editWithSubstitute,
  missingCharacters,
  pdfRectToDisplay,
  replaceableLines,
  substituteIfMissing,
} from './textReplacement';

const page: PageInfo = { index: 0, rotation: 0, cropBox: { x: 0, y: 0, width: 595, height: 842 } };
const lookup = (): PageInfo => page;
const CHAR_WIDTH = 0.5;

/** Fake layout: every character is half an em wide; breaks only on width overflow. */
const layout: TextLayoutEngine = {
  layout: (text: string, style: TextStyle, width: number) => {
    const perLine = Math.max(1, Math.floor(width / (style.fontSize * CHAR_WIDTH)));
    const count = Math.max(1, Math.ceil(text.length / perLine));
    const lines = Array.from({ length: count }, (_, i) => {
      const part = text.slice(i * perLine, (i + 1) * perLine);
      return {
        text: part,
        width: part.length * style.fontSize * CHAR_WIDTH,
        endsParagraph: i === count - 1,
      };
    });
    return { lines, height: textBlockHeight(style.fontSize, style.lineHeight, count) };
  },
};

function line(text: string, x: number, baseline: number, size = 10): EditableLine {
  return {
    text,
    bbox: { x, y: baseline - size * 0.8, width: text.length * size * CHAR_WIDTH, height: size },
    origin: { x, y: baseline },
    fontName: 'LMRoman10-Regular',
    fontSize: size,
    color: '#1a1a1a',
    serif: true,
    monospace: false,
    bold: false,
    italic: false,
    mixed: false,
  };
}

const substitute = { family: 'latin-modern', bold: false, italic: false };
const unusable: ReplacementFont = { ...substitute, status: 'unusable', missing: '', substitute };
let counter = 0;
const newId = (): string => `r${++counter}`;

function build(lines: EditableLine[], font: ReplacementFont = unusable): TextObject {
  const object = buildReplacement(
    { page, lines, removal: 'remove', background: '#fafafa', font },
    layout,
    newId,
  );
  if (object === null) {
    throw new Error('no object');
  }
  return object;
}

describe('replacing a line', () => {
  it('puts the first baseline exactly where the original one was', () => {
    const object = build([line('Rozwiąż nierówność', 72, 200, 12)]);
    const display = frameToDisplay(object.frame, page);
    const top = display.center.y - display.height / 2;
    expect(top + baselineOffset(12, object.style.lineHeight, 0)).toBeCloseTo(200, 6);
    expect(display.center.x - display.width / 2).toBeCloseTo(72, 6);
    expect(object.text).toBe('Rozwiąż nierówność');
    expect(object.style).toMatchObject({
      fontSize: 12,
      color: '#1a1a1a',
      fontFamily: 'latin-modern',
    });
  });

  it('makes a single line wide enough not to wrap', () => {
    const original = line('krótki tekst', 72, 200);
    const object = build([original]);
    const display = frameToDisplay(object.frame, page);
    expect(display.width).toBeGreaterThan(original.bbox.width);
    expect(layout.layout(object.text, object.style, display.width).lines).toHaveLength(1);
  });

  it('records what it replaces (PDF space) and how', () => {
    const original = line('tekst', 72, 200);
    const object = build([original]);
    expect(object.replaces).toMatchObject({
      originalText: 'tekst',
      originalFont: 'LMRoman10-Regular',
      removal: 'remove',
      background: '#fafafa',
      font: 'unusable',
    });
    const [rect] = object.replaces?.rects ?? [];
    expect(rect).toBeDefined();
    const back = pdfRectToDisplay(rect!, page);
    expect(back.x).toBeCloseTo(original.bbox.x, 6);
    expect(back.y).toBeCloseTo(original.bbox.y, 6);
    expect(rect!.y).toBeCloseTo(842 - original.bbox.y - original.bbox.height, 6);
  });

  it('joins a paragraph, undoes hyphenation and keeps its line spacing', () => {
    const lines = [line('Pierwsza linia przy-', 72, 100), line('kładowa i dalej', 72, 114)];
    const object = build(lines);
    expect(object.text).toBe('Pierwsza linia przykładowa i dalej');
    expect(object.style.lineHeight).toBeCloseTo(14 / (10 * LINE_BOX_FACTOR), 6);
    expect(object.replaces?.rects).toHaveLength(2);
  });

  it('converts rectangles between display and PDF space on rotated pages', () => {
    const rotated: PageInfo = { ...page, rotation: 90 };
    const rect = { x: 10, y: 20, width: 30, height: 5 };
    const back = pdfRectToDisplay(displayRectToPdf(rect, rotated), rotated);
    expect(back.x).toBeCloseTo(rect.x, 6);
    expect(back.width).toBeCloseTo(rect.width, 6);
  });
});

describe('fonts of replaced text', () => {
  const embedded: ReplacementFont = {
    family: 'embedded-1',
    bold: false,
    italic: false,
    status: 'embedded',
    missing: '',
    embeddedCharacters: 'abcdeąę ',
    substitute,
  };

  it('lists characters missing from a font', () => {
    expect(missingCharacters('abc żółw', 'abcż ')).toBe('ółw');
    expect(missingCharacters('a b\nc', 'abc')).toBe('');
  });

  it('switches to the substitute font when a typed letter is missing', () => {
    const object = build([line('abc', 72, 200)], embedded);
    expect(substituteIfMissing(object, 'ace ą')).toBeNull();
    const switched = substituteIfMissing(object, 'abc ż');
    expect(switched?.style.fontFamily).toBe('latin-modern');
    expect(switched?.replaces).toMatchObject({ font: 'missing-glyphs', missing: 'ż' });
  });

  it('finishes such an edit with the new text, font and height in one step', () => {
    const editor = new EditorSession();
    const object = build([line('abc', 72, 200)], embedded);
    editor.execute(new AddObjectsCommand([object]));
    const command = editWithSubstitute(editor.snapshot.model, object.id, 'abcż', lookup, layout);
    expect(command).not.toBeNull();
    editor.execute(command!);
    const [edited] = editor.snapshot.model.objects;
    expect(edited).toMatchObject({ text: 'abcż', style: { fontFamily: 'latin-modern' } });
    editor.undo();
    expect(editor.snapshot.model.objects[0]).toEqual(object);
  });
});

describe('editing replaced text', () => {
  it('keeps an emptied replacement, so the original line stays deleted', () => {
    const object = build([line('abc', 72, 200)]);
    const model = { ...EMPTY_MODEL, objects: [object] };
    const display = frameToDisplay(object.frame, page);
    const command = editText(model, object.id, '', display, lookup);
    expect(command?.apply(model).objects[0]).toMatchObject({ id: object.id, text: '' });
  });

  it('hides lines that are already replaced from the picker', () => {
    const first = line('pierwsza', 72, 100);
    const second = line('druga', 72, 130);
    const object = build([first]);
    expect(replaceableLines([first, second], [object], page)).toEqual([second]);
    expect(replaceableLines([first, second], [{ ...object, pageIndex: 1 }], page)).toHaveLength(2);
  });
});
