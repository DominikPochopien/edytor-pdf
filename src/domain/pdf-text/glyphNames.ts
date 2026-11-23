import {
  GLYPH_LIST,
  MAC_ROMAN_ENCODING,
  STANDARD_ENCODING,
  WIN_ANSI_ENCODING,
} from './glyphTables.generated';

const HEX_RADIX = 16;
const UNI_GROUP = 4;
const MAX_CODE_POINT = 0x10ffff;
const SURROGATE_START = 0xd800;
const SURROGATE_END = 0xdfff;

let glyphMap: Map<string, string> | null = null;

function glyphList(): Map<string, string> {
  if (glyphMap === null) {
    glyphMap = new Map();
    for (const line of GLYPH_LIST.split('\n')) {
      const [name = '', values = ''] = line.split(';');
      if (!glyphMap.has(name)) {
        glyphMap.set(
          name,
          String.fromCodePoint(...values.split(' ').map((v) => Number.parseInt(v, HEX_RADIX))),
        );
      }
    }
  }
  return glyphMap;
}

function validCodePoint(value: number): boolean {
  return (
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_CODE_POINT &&
    (value < SURROGATE_START || value > SURROGATE_END)
  );
}

function componentToUnicode(component: string): string | null {
  const listed = glyphList().get(component);
  if (listed !== undefined) {
    return listed;
  }
  // uniXXXX[XXXX…]: one or more 4-digit code points.
  const uni = /^uni((?:[0-9A-F]{4})+)$/.exec(component);
  if (uni?.[1] !== undefined) {
    const groups = uni[1].match(new RegExp(`.{${UNI_GROUP}}`, 'g')) ?? [];
    const values = groups.map((g) => Number.parseInt(g, HEX_RADIX));
    return values.every(validCodePoint) ? String.fromCodePoint(...values) : null;
  }
  const u = /^u([0-9A-F]{4,6})$/.exec(component);
  if (u?.[1] !== undefined) {
    const value = Number.parseInt(u[1], HEX_RADIX);
    return validCodePoint(value) ? String.fromCodePoint(value) : null;
  }
  return null;
}

/**
 * Unicode text of a glyph name (Adobe Glyph List specification: suffix after "." ignored,
 * ligature components joined by "_", uniXXXX and uXXXX[XX] forms), extended with TeX names.
 * Returns null for names without a meaning (e.g. "g123", ".notdef").
 */
export function glyphNameToUnicode(name: string): string | null {
  const base = name.split('.')[0] ?? '';
  if (base === '') {
    return null;
  }
  const parts = base.split('_').map(componentToUnicode);
  return parts.every((p): p is string => p !== null) ? parts.join('') : null;
}

/** All glyph names that produce exactly this text (used to find a code for a typed character). */
export function glyphNamesFor(text: string): string[] {
  const names: string[] = [];
  for (const [name, value] of glyphList()) {
    if (value === text) {
      names.push(name);
    }
  }
  const code = text.codePointAt(0);
  if (code !== undefined && String.fromCodePoint(code) === text) {
    const hex = code.toString(HEX_RADIX).toUpperCase().padStart(UNI_GROUP, '0');
    names.push(`uni${hex}`, `u${hex}`);
  }
  return names;
}

function decodeEncoding(packed: string): readonly (string | null)[] {
  return packed.split(' ').map((n) => (n === '-' ? null : n));
}

export type BaseEncodingName =
  'StandardEncoding' | 'WinAnsiEncoding' | 'MacRomanEncoding' | 'MacExpertEncoding';

const encodings = new Map<BaseEncodingName, readonly (string | null)[]>();

/** Glyph names of a predefined encoding, indexed by code (MacExpert is not supported: empty). */
export function baseEncoding(name: BaseEncodingName): readonly (string | null)[] {
  let table = encodings.get(name);
  if (table === undefined) {
    switch (name) {
      case 'StandardEncoding':
        table = decodeEncoding(STANDARD_ENCODING);
        break;
      case 'WinAnsiEncoding':
        table = decodeEncoding(WIN_ANSI_ENCODING);
        break;
      case 'MacRomanEncoding':
        table = decodeEncoding(MAC_ROMAN_ENCODING);
        break;
      case 'MacExpertEncoding':
        table = [];
        break;
    }
    encodings.set(name, table);
  }
  return table;
}
