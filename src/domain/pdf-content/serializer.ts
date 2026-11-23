import { BYTE } from './lexer';

/** Replace the bytes [start, end) of the original stream with `bytes`. */
export interface Patch {
  readonly start: number;
  readonly end: number;
  readonly bytes: Uint8Array;
}

/**
 * Applies non-overlapping patches to the original bytes. Everything outside the patches stays
 * exactly as it was; with no patches the result equals the input byte for byte.
 */
export function applyPatches(source: Uint8Array, patches: readonly Patch[]): Uint8Array {
  const sorted = [...patches].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < sorted.length; i++) {
    const previous = sorted[i - 1];
    const current = sorted[i];
    if (previous !== undefined && current !== undefined && current.start < previous.end) {
      throw new Error(`Overlapping patches at ${current.start}`);
    }
  }
  const length = sorted.reduce(
    (total, p) => total + p.bytes.length - (p.end - p.start),
    source.length,
  );
  const out = new Uint8Array(length);
  let read = 0;
  let write = 0;
  for (const patch of sorted) {
    out.set(source.subarray(read, patch.start), write);
    write += patch.start - read;
    out.set(patch.bytes, write);
    write += patch.bytes.length;
    read = patch.end;
  }
  out.set(source.subarray(read), write);
  return out;
}

export function asciiBytes(text: string): Uint8Array {
  return Uint8Array.from(Array.from(text, (c) => c.charCodeAt(0)));
}

/** Decimals kept when writing coordinates (1/10000 pt is far below anything visible). */
const NUMBER_DECIMALS = 4;

/** A number as PDF writes it: no exponent, no trailing zeros ("12.5", "-0.25", "3"). */
export function formatNumber(value: number, decimals = NUMBER_DECIMALS): string {
  const fixed = value.toFixed(decimals);
  const trimmed = fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
  return trimmed === '-0' ? '0' : trimmed;
}

const OCTAL_RADIX = 8;
const OCTAL_DIGITS = 3;
const HEX_RADIX = 16;
const HEX_DIGITS = 2;

/** A literal string token: parentheses and backslashes escaped, control/8-bit bytes as \ddd. */
export function encodeLiteralString(bytes: Uint8Array): Uint8Array {
  let text = '(';
  for (const byte of bytes) {
    if (byte === BYTE.LPAREN || byte === BYTE.RPAREN || byte === BYTE.BACKSLASH) {
      text += `\\${String.fromCharCode(byte)}`;
    } else if (byte < BYTE.SPACE || byte >= BYTE.DEL) {
      text += `\\${byte.toString(OCTAL_RADIX).padStart(OCTAL_DIGITS, '0')}`;
    } else {
      text += String.fromCharCode(byte);
    }
  }
  return asciiBytes(`${text})`);
}

export function encodeHexString(bytes: Uint8Array): Uint8Array {
  const digits = Array.from(bytes, (b) => b.toString(HEX_RADIX).padStart(HEX_DIGITS, '0'));
  return asciiBytes(`<${digits.join('').toUpperCase()}>`);
}

/** A string token in the same notation as the one it replaces. */
export function encodeString(bytes: Uint8Array, hex: boolean): Uint8Array {
  return hex ? encodeHexString(bytes) : encodeLiteralString(bytes);
}
