/**
 * Lexer for PDF content streams (ISO 32000-1, 7.2 and 7.8). Every token keeps the byte range it
 * came from, so a stream that is not edited is written back byte for byte.
 */

export const BYTE = {
  NUL: 0x00,
  TAB: 0x09,
  LF: 0x0a,
  FF: 0x0c,
  CR: 0x0d,
  SPACE: 0x20,
  PERCENT: 0x25,
  LPAREN: 0x28,
  RPAREN: 0x29,
  PLUS: 0x2b,
  MINUS: 0x2d,
  DOT: 0x2e,
  SLASH: 0x2f,
  ZERO: 0x30,
  NINE: 0x39,
  LT: 0x3c,
  GT: 0x3e,
  LBRACKET: 0x5b,
  BACKSLASH: 0x5c,
  RBRACKET: 0x5d,
  LBRACE: 0x7b,
  RBRACE: 0x7d,
  DEL: 0x7f,
  UPPER_E: 0x45,
  UPPER_I: 0x49,
} as const;

export type TokenKind =
  | 'number'
  | 'name'
  | 'string'
  | 'hex-string'
  | 'array-start'
  | 'array-end'
  | 'dict-start'
  | 'dict-end'
  | 'keyword'
  | 'comment'
  /** Raw bytes of an inline image, between `ID` (and one white-space byte) and `EI`. */
  | 'inline-data';

export interface Token {
  readonly kind: TokenKind;
  /** Byte offset of the first byte. */
  readonly start: number;
  /** Byte offset after the last byte. */
  readonly end: number;
}

export function isWhitespace(byte: number): boolean {
  return (
    byte === BYTE.SPACE ||
    byte === BYTE.LF ||
    byte === BYTE.CR ||
    byte === BYTE.TAB ||
    byte === BYTE.FF ||
    byte === BYTE.NUL
  );
}

export function isDelimiter(byte: number): boolean {
  return (
    byte === BYTE.LPAREN ||
    byte === BYTE.RPAREN ||
    byte === BYTE.LT ||
    byte === BYTE.GT ||
    byte === BYTE.LBRACKET ||
    byte === BYTE.RBRACKET ||
    byte === BYTE.LBRACE ||
    byte === BYTE.RBRACE ||
    byte === BYTE.SLASH ||
    byte === BYTE.PERCENT
  );
}

function isRegular(byte: number): boolean {
  return !isWhitespace(byte) && !isDelimiter(byte);
}

function isNumberStart(byte: number): boolean {
  return (
    (byte >= BYTE.ZERO && byte <= BYTE.NINE) ||
    byte === BYTE.PLUS ||
    byte === BYTE.MINUS ||
    byte === BYTE.DOT
  );
}

const NUMBER = /^[+-]{0,2}(\d+\.?\d*|\.\d+)$/;

/** Bytes after `EI` that look like further content (operators are ASCII). */
const LOOKAHEAD = 16;

export function textOf(bytes: Uint8Array, start: number, end: number): string {
  let text = '';
  for (let i = start; i < end; i++) {
    text += String.fromCharCode(bytes[i] ?? 0);
  }
  return text;
}

/** End of a literal string starting at `start` (the opening parenthesis). */
function literalStringEnd(bytes: Uint8Array, start: number): number {
  let depth = 0;
  let i = start;
  while (i < bytes.length) {
    const byte = bytes[i];
    if (byte === BYTE.BACKSLASH) {
      i += 2;
      continue;
    }
    if (byte === BYTE.LPAREN) {
      depth++;
    } else if (byte === BYTE.RPAREN) {
      depth--;
      if (depth === 0) {
        return i + 1;
      }
    }
    i++;
  }
  // Unterminated: the rest of the stream belongs to the string (readers do the same).
  return bytes.length;
}

function indexOfByte(bytes: Uint8Array, byte: number, from: number): number {
  const at = bytes.indexOf(byte, from);
  return at < 0 ? bytes.length : at + 1;
}

/**
 * Finds the `EI` that ends inline image data starting at `from`: preceded by white space,
 * followed by white space or the end, and followed by bytes that look like content.
 */
export function findInlineImageEnd(bytes: Uint8Array, from: number): number {
  for (let i = from; i + 1 < bytes.length; i++) {
    if (bytes[i] !== BYTE.UPPER_E || bytes[i + 1] !== BYTE.UPPER_I) {
      continue;
    }
    const before = i === from || isWhitespace(bytes[i - 1] ?? BYTE.SPACE);
    const after = i + 2 >= bytes.length || isWhitespace(bytes[i + 2] ?? BYTE.SPACE);
    if (!before || !after) {
      continue;
    }
    let ascii = true;
    for (let j = i + 2; j < Math.min(bytes.length, i + 2 + LOOKAHEAD); j++) {
      const byte = bytes[j] ?? 0;
      if (byte >= BYTE.DEL || (byte < BYTE.SPACE && !isWhitespace(byte))) {
        ascii = false;
        break;
      }
    }
    if (ascii) {
      return i;
    }
  }
  return bytes.length;
}

const COLOR_COMPONENTS: Readonly<Record<string, number>> = {
  G: 1,
  DeviceGray: 1,
  CalGray: 1,
  I: 1,
  Indexed: 1,
  RGB: 3,
  DeviceRGB: 3,
  CalRGB: 3,
  CMYK: 4,
  DeviceCMYK: 4,
};
const BITS_PER_BYTE = 8;

/**
 * Exact length of uncompressed inline image data, from the parameters between BI and ID (null
 * when the data is filtered or the colour space is a named resource: then EI is searched for).
 */
export function inlineImageLength(bytes: Uint8Array, parameters: readonly Token[]): number | null {
  const values = new Map<string, string>();
  for (let k = 0; k + 1 < parameters.length; k += 2) {
    const key = parameters[k];
    const value = parameters[k + 1];
    if (key?.kind !== 'name' || value === undefined) {
      return null;
    }
    if (value.kind === 'array-start') {
      // Only an Indexed colour space is written as an array: [/I base hival lookup].
      values.set(textOf(bytes, key.start + 1, key.end), '/I');
      let depth = 0;
      let j = k + 1;
      for (; j < parameters.length; j++) {
        const t = parameters[j];
        depth += t?.kind === 'array-start' ? 1 : t?.kind === 'array-end' ? -1 : 0;
        if (depth === 0) {
          break;
        }
      }
      k = j - 1;
      continue;
    }
    values.set(textOf(bytes, key.start + 1, key.end), textOf(bytes, value.start, value.end));
  }
  const get = (short: string, long: string): string | undefined =>
    values.get(short) ?? values.get(long);
  if (get('F', 'Filter') !== undefined) {
    return null;
  }
  const width = Number(get('W', 'Width'));
  const height = Number(get('H', 'Height'));
  const mask = get('IM', 'ImageMask') === 'true';
  const bpc = mask ? 1 : Number(get('BPC', 'BitsPerComponent'));
  const space = (get('CS', 'ColorSpace') ?? '/G').replace('/', '');
  const components = mask ? 1 : COLOR_COMPONENTS[space];
  if (
    components === undefined ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    !Number.isInteger(bpc)
  ) {
    return null;
  }
  return Math.ceil((width * components * bpc) / BITS_PER_BYTE) * height;
}

/** True when only white space separates `at` from an `EI` keyword. */
function followedByEI(bytes: Uint8Array, at: number): boolean {
  let i = at;
  while (i < bytes.length && isWhitespace(bytes[i] ?? 0)) {
    i++;
  }
  return (
    bytes[i] === BYTE.UPPER_E &&
    bytes[i + 1] === BYTE.UPPER_I &&
    (i + 2 >= bytes.length || !isRegular(bytes[i + 2] ?? 0))
  );
}

/** Splits a content stream into tokens (white space between tokens is not a token). */
export function tokenize(bytes: Uint8Array): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const push = (kind: TokenKind, start: number, end: number): void => {
    tokens.push({ kind, start, end });
    i = end;
  };
  while (i < bytes.length) {
    const byte = bytes[i] ?? 0;
    if (isWhitespace(byte)) {
      i++;
      continue;
    }
    const start = i;
    switch (byte) {
      case BYTE.PERCENT: {
        let end = i;
        while (end < bytes.length && bytes[end] !== BYTE.LF && bytes[end] !== BYTE.CR) {
          end++;
        }
        push('comment', start, end);
        continue;
      }
      case BYTE.LPAREN:
        push('string', start, literalStringEnd(bytes, start));
        continue;
      case BYTE.LT:
        if (bytes[i + 1] === BYTE.LT) {
          push('dict-start', start, start + 2);
        } else {
          push('hex-string', start, indexOfByte(bytes, BYTE.GT, start + 1));
        }
        continue;
      case BYTE.GT:
        // ">>" ends a dictionary; a lone ">" is an error and is kept as a keyword.
        if (bytes[i + 1] === BYTE.GT) {
          push('dict-end', start, start + 2);
        } else {
          push('keyword', start, start + 1);
        }
        continue;
      case BYTE.LBRACKET:
        push('array-start', start, start + 1);
        continue;
      case BYTE.RBRACKET:
        push('array-end', start, start + 1);
        continue;
      case BYTE.LBRACE:
      case BYTE.RBRACE:
      case BYTE.RPAREN:
        // Not valid in content streams; kept so that the bytes survive.
        push('keyword', start, start + 1);
        continue;
      case BYTE.SLASH: {
        let end = i + 1;
        while (end < bytes.length && isRegular(bytes[end] ?? 0)) {
          end++;
        }
        push('name', start, end);
        continue;
      }
      default:
        break;
    }
    let end = i;
    while (end < bytes.length && isRegular(bytes[end] ?? 0)) {
      end++;
    }
    const word = textOf(bytes, start, end);
    if (isNumberStart(byte) && NUMBER.test(word)) {
      push('number', start, end);
      continue;
    }
    push('keyword', start, end);
    if (word === 'ID') {
      // One white-space byte separates ID from the binary data.
      const dataStart = Math.min(bytes.length, end + 1);
      const imageStart = tokens.findLastIndex(
        (t) => t.kind === 'keyword' && textOf(bytes, t.start, t.end) === 'BI',
      );
      const exact =
        imageStart < 0 ? null : inlineImageLength(bytes, tokens.slice(imageStart + 1, -1));
      const measured = exact === null ? null : dataStart + exact;
      const dataEnd =
        measured !== null && followedByEI(bytes, measured)
          ? measured
          : findInlineImageEnd(bytes, dataStart);
      // The white space before EI is not part of the data.
      let trimmed = dataEnd;
      if (dataEnd !== measured) {
        while (trimmed > dataStart && isWhitespace(bytes[trimmed - 1] ?? 0)) {
          trimmed--;
        }
      }
      push('inline-data', dataStart, trimmed);
      i = dataEnd;
    }
  }
  return tokens;
}
