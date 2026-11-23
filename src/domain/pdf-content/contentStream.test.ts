import { describe, expect, it } from 'vitest';
import type { Operand } from './parser';
import { decodeLiteralString, parseContent } from './parser';
import { tokenize } from './lexer';
import {
  applyPatches,
  asciiBytes,
  encodeHexString,
  encodeLiteralString,
  formatNumber,
} from './serializer';

const bytes = (text: string): Uint8Array => asciiBytes(text);
const text = (data: Uint8Array): string => String.fromCharCode(...data);

function operands(source: string): readonly Operand[] {
  const [operation] = parseContent(bytes(source)).operations;
  return operation?.operands ?? [];
}

describe('content stream lexer', () => {
  it('reads numbers, names, operators and keeps byte ranges', () => {
    const source = '/F1 10.5 Tf -.5 +3 4. Td';
    const tokens = tokenize(bytes(source));
    expect(tokens.map((t) => [t.kind, source.slice(t.start, t.end)])).toEqual([
      ['name', '/F1'],
      ['number', '10.5'],
      ['keyword', 'Tf'],
      ['number', '-.5'],
      ['number', '+3'],
      ['number', '4.'],
      ['keyword', 'Td'],
    ]);
  });

  it('keeps nested and escaped parentheses inside one string', () => {
    const source = String.raw`(a(b)c\)d\\) Tj`;
    const [string] = tokenize(bytes(source));
    expect(source.slice(string!.start, string!.end)).toBe(String.raw`(a(b)c\)d\\)`);
  });

  it('skips comments but not "%" inside strings', () => {
    const source = '% comment\n(100%) Tj % end';
    expect(tokenize(bytes(source)).map((t) => t.kind)).toEqual([
      'comment',
      'string',
      'keyword',
      'comment',
    ]);
  });

  it('reads an uncompressed inline image by its size, even when the data contains "EI"', () => {
    // 2×2 pixels, 8 bits, gray: 4 bytes of data, two of them spell "EI".
    const source = 'q BI /W 2 /H 2 /BPC 8 /CS /G ID E I EI Q';
    const parsed = parseContent(bytes(source));
    expect(parsed.operations.map((o) => o.operator)).toEqual(['q', 'BI', 'Q']);
    const image = parsed.operations[1]!;
    expect(source.slice(image.start, image.end)).toBe('BI /W 2 /H 2 /BPC 8 /CS /G ID E I EI');
    const data = image.operands[1]!;
    expect(source.slice(data.start, data.end)).toBe('E I ');
  });

  it('finds the end of compressed inline image data by looking for EI', () => {
    const source = 'BI /W 4 /H 4 /F /Fl ID \u0001ÿEIx\u0002 EI Q';
    const parsed = parseContent(bytes(source));
    expect(parsed.operations.map((o) => o.operator)).toEqual(['BI', 'Q']);
  });
});

describe('content stream parser', () => {
  it('decodes string escapes, octal codes and line continuations', () => {
    const source = '(a\\n\\(\\101\\0617\\\nb\r\nc\\q)';
    expect(Array.from(decodeLiteralString(bytes(source), 0, source.length))).toEqual([
      0x61, 0x0a, 0x28, 0x41, 0x31, 0x37, 0x62, 0x0a, 0x63, 0x71,
    ]);
  });

  it('reads TJ arrays with strings and kerning numbers', () => {
    const [array] = operands('[(Zadanie)-375(2.)] TJ');
    expect(array?.kind).toBe('array');
    if (array?.kind !== 'array') {
      return;
    }
    expect(array.items.map((item) => item.kind)).toEqual(['string', 'number', 'string']);
    expect(array.items[1]).toMatchObject({ value: -375 });
  });

  it('reads hex strings (with spaces and an odd digit count) and escaped names', () => {
    const [name, string] = operands('/A#20B <00 4 1 4> Tj');
    expect(name).toMatchObject({ kind: 'name', value: 'A B' });
    expect(string).toMatchObject({ kind: 'string', hex: true });
    expect(Array.from(string?.kind === 'string' ? string.bytes : [])).toEqual([0x00, 0x41, 0x40]);
  });

  it('reads dictionaries of marked content', () => {
    const [tag, dict] = operands('/Span <</ActualText (x²) /MCID 3>> BDC');
    expect(tag).toMatchObject({ value: 'Span' });
    expect(dict?.kind === 'dict' ? dict.entries.map(([key]) => key) : []).toEqual([
      'ActualText',
      'MCID',
    ]);
  });

  it('gives each operation the bytes from its first operand to its operator', () => {
    const source = 'BT\n/F1 12 Tf 72 700 Td [(A)-20(B)]TJ ET';
    const parsed = parseContent(bytes(source));
    expect(parsed.operations.map((o) => source.slice(o.start, o.end))).toEqual([
      'BT',
      '/F1 12 Tf',
      '72 700 Td',
      '[(A)-20(B)]TJ',
      'ET',
    ]);
  });
});

describe('content stream serializer', () => {
  it('gives back the same bytes when nothing changes', () => {
    const source = bytes('BT /F1 12 Tf (x) Tj ET');
    expect(applyPatches(source, [])).toEqual(source);
  });

  it('replaces only the patched bytes', () => {
    const source = '[(49)-278(=)]TJ';
    const patched = applyPatches(bytes(source), [
      { start: 1, end: 5, bytes: encodeLiteralString(bytes('50')) },
    ]);
    expect(text(patched)).toBe('[(50)-278(=)]TJ');
  });

  it('refuses overlapping patches', () => {
    const empty = new Uint8Array();
    expect(() =>
      applyPatches(bytes('abcdef'), [
        { start: 0, end: 3, bytes: empty },
        { start: 2, end: 4, bytes: empty },
      ]),
    ).toThrow();
  });

  it('writes strings that read back to the same bytes', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    const literal = encodeLiteralString(all);
    expect(decodeLiteralString(literal, 0, literal.length)).toEqual(all);
    expect(text(encodeHexString(bytes('AB')))).toBe('<4142>');
  });

  it('formats numbers without exponents or trailing zeros', () => {
    expect(formatNumber(10.909)).toBe('10.909');
    expect(formatNumber(16.36360001)).toBe('16.3636');
    expect(formatNumber(-0.00001)).toBe('0');
    expect(formatNumber(1e-7)).toBe('0');
    expect(formatNumber(1234567)).toBe('1234567');
  });
});
