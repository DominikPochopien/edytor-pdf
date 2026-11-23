import type { Token } from './lexer';
import { BYTE, isWhitespace, textOf, tokenize } from './lexer';

interface Span {
  /** Byte offset of the first byte in the stream. */
  readonly start: number;
  /** Byte offset after the last byte. */
  readonly end: number;
}

export type Operand =
  | (Span & { readonly kind: 'number'; readonly value: number })
  | (Span & { readonly kind: 'name'; readonly value: string })
  | (Span & { readonly kind: 'string'; readonly bytes: Uint8Array; readonly hex: boolean })
  | (Span & { readonly kind: 'array'; readonly items: readonly Operand[] })
  | (Span & {
      readonly kind: 'dict';
      readonly entries: readonly (readonly [string, Operand])[];
    })
  /** true, false, null or a stray word inside an array or dictionary. */
  | (Span & { readonly kind: 'keyword'; readonly value: string })
  /** Raw inline image bytes (operand of the BI operation). */
  | (Span & { readonly kind: 'inline-data' });

export interface Operation extends Span {
  /** Operator keyword, e.g. "Tj"; an inline image is one operation "BI" (BI … ID … EI). */
  readonly operator: string;
  readonly operands: readonly Operand[];
  /** Position in the list of operations. */
  readonly index: number;
}

export interface ParsedContent {
  readonly bytes: Uint8Array;
  readonly operations: readonly Operation[];
}

const OCTAL_RADIX = 8;
const HEX_RADIX = 16;
const MAX_OCTAL_DIGITS = 3;
const NAME_ESCAPE = 0x23; // '#'
const HEX_DIGITS_PER_BYTE = 2;
const BYTE_VALUES = 256;

const ESCAPES: Readonly<Record<number, number>> = {
  0x6e: BYTE.LF, // n
  0x72: BYTE.CR, // r
  0x74: BYTE.TAB, // t
  0x62: 0x08, // b
  0x66: BYTE.FF, // f
  [BYTE.LPAREN]: BYTE.LPAREN,
  [BYTE.RPAREN]: BYTE.RPAREN,
  [BYTE.BACKSLASH]: BYTE.BACKSLASH,
};

function isOctal(byte: number | undefined): byte is number {
  return byte !== undefined && byte >= BYTE.ZERO && byte <= BYTE.ZERO + OCTAL_RADIX - 1;
}

/** Bytes of a literal string token "( … )" after resolving escapes. */
export function decodeLiteralString(bytes: Uint8Array, start: number, end: number): Uint8Array {
  const out: number[] = [];
  // Skip the outer parentheses (an unterminated string has no closing one).
  const last = bytes[end - 1] === BYTE.RPAREN ? end - 1 : end;
  for (let i = start + 1; i < last; i++) {
    const byte = bytes[i] ?? 0;
    if (byte === BYTE.BACKSLASH) {
      const next = bytes[i + 1];
      i++;
      if (next === undefined) {
        break;
      }
      if (isOctal(next)) {
        let value = 0;
        let digits = 0;
        while (digits < MAX_OCTAL_DIGITS && isOctal(bytes[i])) {
          value = value * OCTAL_RADIX + ((bytes[i] ?? 0) - BYTE.ZERO);
          i++;
          digits++;
        }
        i--;
        // Octal escapes above \377 wrap to one byte.
        out.push(value % BYTE_VALUES);
      } else if (next === BYTE.CR) {
        // Backslash + end of line: the line break is not part of the string.
        if (bytes[i + 1] === BYTE.LF) {
          i++;
        }
      } else if (next !== BYTE.LF) {
        out.push(ESCAPES[next] ?? next);
      }
    } else if (byte === BYTE.CR) {
      // An unescaped end of line (CR or CR LF) is read as a single LF.
      out.push(BYTE.LF);
      if (bytes[i + 1] === BYTE.LF) {
        i++;
      }
    } else {
      out.push(byte);
    }
  }
  return Uint8Array.from(out);
}

/** Bytes of a hex string token "< … >". */
export function decodeHexString(bytes: Uint8Array, start: number, end: number): Uint8Array {
  let digits = '';
  for (let i = start + 1; i < end; i++) {
    const byte = bytes[i] ?? 0;
    if (byte === BYTE.GT) {
      break;
    }
    if (!isWhitespace(byte)) {
      digits += String.fromCharCode(byte);
    }
  }
  if (digits.length % HEX_DIGITS_PER_BYTE === 1) {
    digits += '0';
  }
  const out = new Uint8Array(digits.length / HEX_DIGITS_PER_BYTE);
  for (let i = 0; i < out.length; i++) {
    const pair = digits.slice(i * HEX_DIGITS_PER_BYTE, (i + 1) * HEX_DIGITS_PER_BYTE);
    const value = Number.parseInt(pair, HEX_RADIX);
    out[i] = Number.isNaN(value) ? 0 : value;
  }
  return out;
}

/** Name without the slash, with #xx escapes resolved. */
export function decodeName(bytes: Uint8Array, start: number, end: number): string {
  let name = '';
  for (let i = start + 1; i < end; i++) {
    const byte = bytes[i] ?? 0;
    if (byte === NAME_ESCAPE && i + HEX_DIGITS_PER_BYTE < end) {
      const value = Number.parseInt(textOf(bytes, i + 1, i + 1 + HEX_DIGITS_PER_BYTE), HEX_RADIX);
      if (!Number.isNaN(value)) {
        name += String.fromCharCode(value);
        i += HEX_DIGITS_PER_BYTE;
        continue;
      }
    }
    name += String.fromCharCode(byte);
  }
  return name;
}

/** Number value of a number token; doubled signs ("--5") are read as readers do (one sign). */
function numberValue(text: string): number {
  const cleaned = text.replace(/^([+-])[+-]/, '$1');
  const value = Number(cleaned.endsWith('.') ? cleaned.slice(0, -1) : cleaned);
  return Number.isFinite(value) ? value : 0;
}

class Parser {
  private position = 0;

  constructor(
    private readonly bytes: Uint8Array,
    private readonly tokens: readonly Token[],
  ) {}

  parse(): Operation[] {
    const operations: Operation[] = [];
    let operands: Operand[] = [];
    while (this.position < this.tokens.length) {
      const token = this.tokens[this.position];
      if (token === undefined) {
        break;
      }
      if (token.kind === 'comment') {
        this.position++;
        continue;
      }
      if (token.kind === 'keyword') {
        const word = this.text(token);
        if (word === 'true' || word === 'false' || word === 'null') {
          operands.push({ kind: 'keyword', value: word, start: token.start, end: token.end });
          this.position++;
          continue;
        }
        if (word === 'BI') {
          operations.push(this.inlineImage(token, operations.length));
          operands = [];
          continue;
        }
        operations.push({
          operator: word,
          operands,
          start: operands[0]?.start ?? token.start,
          end: token.end,
          index: operations.length,
        });
        operands = [];
        this.position++;
        continue;
      }
      operands.push(this.operand());
    }
    // Operands without an operator at the end of the stream are ignored by readers; their
    // bytes are still part of the stream and are written back unchanged.
    return operations;
  }

  private text(token: Token): string {
    return textOf(this.bytes, token.start, token.end);
  }

  private operand(): Operand {
    const token = this.tokens[this.position];
    if (token === undefined) {
      throw new Error('Unexpected end of tokens');
    }
    this.position++;
    const { start, end } = token;
    switch (token.kind) {
      case 'number':
        return { kind: 'number', value: numberValue(this.text(token)), start, end };
      case 'name':
        return { kind: 'name', value: decodeName(this.bytes, start, end), start, end };
      case 'string':
        return {
          kind: 'string',
          bytes: decodeLiteralString(this.bytes, start, end),
          hex: false,
          start,
          end,
        };
      case 'hex-string':
        return {
          kind: 'string',
          bytes: decodeHexString(this.bytes, start, end),
          hex: true,
          start,
          end,
        };
      case 'array-start':
        return this.array(start);
      case 'dict-start':
        return this.dict(start, 'dict-end');
      case 'inline-data':
        return { kind: 'inline-data', start, end };
      case 'array-end':
      case 'dict-end':
      case 'keyword':
      case 'comment':
        return { kind: 'keyword', value: this.text(token), start, end };
    }
  }

  private array(start: number): Operand {
    const items: Operand[] = [];
    let end = start + 1;
    while (this.position < this.tokens.length) {
      const token = this.tokens[this.position];
      if (token?.kind === 'array-end') {
        this.position++;
        end = token.end;
        return { kind: 'array', items, start, end };
      }
      if (token?.kind === 'comment') {
        this.position++;
        continue;
      }
      const item = this.operand();
      items.push(item);
      end = item.end;
    }
    return { kind: 'array', items, start, end };
  }

  /** Dictionary until `close` (">>", or the ID keyword of an inline image). */
  private dict(start: number, close: 'dict-end' | 'ID'): Operand {
    const entries: [string, Operand][] = [];
    let end = start + 2;
    let key: string | null = null;
    while (this.position < this.tokens.length) {
      const token = this.tokens[this.position];
      if (token === undefined) {
        break;
      }
      const closing =
        close === 'dict-end'
          ? token.kind === 'dict-end'
          : token.kind === 'keyword' && this.text(token) === 'ID';
      if (closing) {
        if (close === 'dict-end') {
          this.position++;
          end = token.end;
        }
        return { kind: 'dict', entries, start, end };
      }
      if (token.kind === 'comment') {
        this.position++;
        continue;
      }
      const value = this.operand();
      end = value.end;
      if (key === null) {
        key = value.kind === 'name' ? value.value : '';
      } else {
        entries.push([key, value]);
        key = null;
      }
    }
    return { kind: 'dict', entries, start, end };
  }

  /** BI <parameters> ID <data> EI as one operation. */
  private inlineImage(bi: Token, index: number): Operation {
    this.position++;
    const parameters = this.dict(bi.end, 'ID');
    const operands: Operand[] = [parameters];
    let end = parameters.end;
    // Skip the ID keyword.
    const id = this.tokens[this.position];
    if (id?.kind === 'keyword') {
      end = id.end;
      this.position++;
    }
    const data = this.tokens[this.position];
    if (data?.kind === 'inline-data') {
      operands.push({ kind: 'inline-data', start: data.start, end: data.end });
      end = data.end;
      this.position++;
    }
    const ei = this.tokens[this.position];
    if (ei?.kind === 'keyword' && this.text(ei) === 'EI') {
      end = ei.end;
      this.position++;
    }
    return { operator: 'BI', operands, start: bi.start, end, index };
  }
}

/** Parses a (decoded) content stream into operations that remember their bytes. */
export function parseContent(bytes: Uint8Array): ParsedContent {
  return { bytes, operations: new Parser(bytes, tokenize(bytes)).parse() };
}
