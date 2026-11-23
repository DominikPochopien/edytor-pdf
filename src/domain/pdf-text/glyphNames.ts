import {
  GLYPH_LIST,
  TEX_ENCODINGS,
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

/** Pieces of extensible TeX delimiters (Unicode "bracket pieces"). */
const TEX_PIECES: Readonly<Record<string, string>> = {
  parenlefttp: '\u239b',
  parenleftex: '\u239c',
  parenleftbt: '\u239d',
  parenrighttp: '\u239e',
  parenrightex: '\u239f',
  parenrightbt: '\u23a0',
  bracketlefttp: '\u23a1',
  bracketleftex: '\u23a2',
  bracketleftbt: '\u23a3',
  bracketrighttp: '\u23a4',
  bracketrightex: '\u23a5',
  bracketrightbt: '\u23a6',
  bracelefttp: '\u23a7',
  braceleftmid: '\u23a8',
  braceleftbt: '\u23a9',
  braceex: '\u23aa',
  bracerighttp: '\u23ab',
  bracerightmid: '\u23ac',
  bracerightbt: '\u23ad',
  radicalbt: '\u221a',
  hatwide: '\u02c6',
  tildewide: '\u02dc',
  coproducttext: '\u2210',
  unionmultitext: '\u228e',
  unionsqtext: '\u2a06',
  circledottext: '\u2a00',
  circleplustext: '\u2a01',
  circlemultiplytext: '\u2a02',
  contintegraltext: '\u222e',
  logicalandtext: '\u22c0',
  logicalortext: '\u22c1',
  uniontext: '\u22c3',
  intersectiontext: '\u22c2',
  summationtext: '\u2211',
  producttext: '\u220f',
  integraltext: '\u222b',
};

/** Size variants of TeX math glyphs: "parenleftBig", "summationdisplay", "hatwider"… */
const TEX_SIZE_SUFFIX = /(big|Big|bigg|Bigg|display|wider|widest)$/;

function texName(name: string): string | null {
  const piece = TEX_PIECES[name];
  if (piece !== undefined) {
    return piece;
  }
  const base = name.replace(TEX_SIZE_SUFFIX, '');
  if (base !== name) {
    return (
      TEX_PIECES[base] ??
      TEX_PIECES[`${base}text`] ??
      TEX_PIECES[`${base}wide`] ??
      componentToUnicode(base)
    );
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
  const parts = base.split('_').map((part) => componentToUnicode(part) ?? texName(part));
  return parts.every((p): p is string => p !== null) ? parts.join('') : null;
}

/** Blackboard bold letters of msbm (its glyphs are named like plain letters). */
const BLACKBOARD: Readonly<Record<string, string>> = {
  C: '\u2102',
  H: '\u210d',
  N: '\u2115',
  P: '\u2119',
  Q: '\u211a',
  R: '\u211d',
  Z: '\u2124',
};
const DOUBLE_STRUCK_A = 0x1d538;
const LETTER_A = 0x41;

function blackboard(letter: string): string {
  return (
    BLACKBOARD[letter] ??
    String.fromCodePoint(DOUBLE_STRUCK_A + (letter.codePointAt(0) ?? LETTER_A) - LETTER_A)
  );
}

/** TeX font family of a font name (Computer Modern, Latin Modern, AMS symbols), or null. */
export function texFamily(fontName: string): string | null {
  const name = fontName.replace(/^[A-Z]{6}\+/, '').toLowerCase();
  if (/^(cmmi|cmmib|lmmathitalic)/.test(name)) {
    return 'cmmi';
  }
  if (/^(cmsy|cmbsy|lmmathsymbols)/.test(name)) {
    return 'cmsy';
  }
  if (/^(cmex|lmmathextension)/.test(name)) {
    return 'cmex';
  }
  if (name.startsWith('msam')) {
    return 'msam';
  }
  if (name.startsWith('msbm')) {
    return 'msbm';
  }
  if (/^(cmtt|cmitt|cmsltt|lmmono)/.test(name)) {
    return 'cmtt';
  }
  if (/^(cmti|cmbxti)/.test(name)) {
    return 'cmti';
  }
  if (/^(cm[a-z]*\d|lmroman|lmsans)/.test(name)) {
    return 'cmr';
  }
  return null;
}

const texTables = new Map<string, readonly (string | null)[]>();

/**
 * Meaning of a code in a TeX font when the PDF gives no usable mapping (no ToUnicode, glyph
 * names like "a65"): the font's standard TeX encoding (from the AMS Type 1 fonts).
 */
export function texCodeToUnicode(family: string, code: number): string | null {
  let table = texTables.get(family);
  if (table === undefined) {
    table = decodeEncoding(TEX_ENCODINGS[family] ?? '');
    texTables.set(family, table);
  }
  const name = table[code];
  if (name === undefined || name === null) {
    return null;
  }
  if (family === 'msbm' && /^[A-Z]$/.test(name)) {
    return blackboard(name);
  }
  return glyphNameToUnicode(name);
}

/** Whether a TeX font's ASCII letter really means a blackboard letter (msbm "R" = ℝ). */
export function texLetterOverride(family: string | null, text: string): string | null {
  return family === 'msbm' && /^[A-Z]$/.test(text) ? blackboard(text) : null;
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
