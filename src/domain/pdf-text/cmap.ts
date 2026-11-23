import { parseContent } from '../pdf-content';
import type { Operand } from '../pdf-content';

/** A range of codes of one byte length (from `begincodespacerange`). */
export interface CodespaceRange {
  readonly length: number;
  readonly low: number;
  readonly high: number;
}

export interface ToUnicodeMap {
  readonly map: ReadonlyMap<number, string>;
  readonly codespace: readonly CodespaceRange[];
}

const UTF16_UNIT_BYTES = 2;
/** bfrange entries: low, high, value. */
const RANGE_ENTRY = 3;
const BYTE_RADIX = 256;

function bytesToNumber(bytes: Uint8Array): number {
  return bytes.reduce((value, byte) => value * BYTE_RADIX + byte, 0);
}

/** ToUnicode values are UTF-16BE. */
function utf16(bytes: Uint8Array): string {
  const units: number[] = [];
  for (let i = 0; i + 1 < bytes.length; i += UTF16_UNIT_BYTES) {
    units.push((bytes[i] ?? 0) * BYTE_RADIX + (bytes[i + 1] ?? 0));
  }
  if (bytes.length % UTF16_UNIT_BYTES === 1) {
    units.push(bytes[bytes.length - 1] ?? 0);
  }
  return String.fromCharCode(...units);
}

/** Next text after `text` (the last UTF-16 unit + n), as used by bfrange with a single value. */
function offsetText(text: string, n: number): string {
  if (text === '') {
    return text;
  }
  const last = text.charCodeAt(text.length - 1);
  return text.slice(0, -1) + String.fromCharCode(last + n);
}

function stringBytes(operand: Operand | undefined): Uint8Array | null {
  return operand?.kind === 'string' ? operand.bytes : null;
}

/** Parses a ToUnicode CMap stream (bfchar, bfrange and codespace ranges). */
export function parseToUnicode(bytes: Uint8Array): ToUnicodeMap {
  const map = new Map<number, string>();
  const codespace: CodespaceRange[] = [];
  // A CMap is PostScript, but its sections tokenize like a content stream: the operands of
  // "endbfchar" are all pairs since "beginbfchar".
  for (const operation of parseContent(bytes).operations) {
    const values = operation.operands;
    switch (operation.operator) {
      case 'endcodespacerange':
        for (let i = 0; i + 1 < values.length; i += 2) {
          const low = stringBytes(values[i]);
          const high = stringBytes(values[i + 1]);
          if (low !== null && high !== null) {
            codespace.push({
              length: low.length,
              low: bytesToNumber(low),
              high: bytesToNumber(high),
            });
          }
        }
        break;
      case 'endbfchar':
        for (let i = 0; i + 1 < values.length; i += 2) {
          const code = stringBytes(values[i]);
          const value = stringBytes(values[i + 1]);
          if (code !== null && value !== null) {
            map.set(bytesToNumber(code), utf16(value));
          }
        }
        break;
      case 'endbfrange':
        for (let i = 0; i + 2 < values.length; i += RANGE_ENTRY) {
          const low = stringBytes(values[i]);
          const high = stringBytes(values[i + 1]);
          const target = values[i + 2];
          if (low === null || high === null || target === undefined) {
            continue;
          }
          const from = bytesToNumber(low);
          const to = bytesToNumber(high);
          if (target.kind === 'array') {
            target.items.forEach((item, k) => {
              const value = stringBytes(item);
              if (value !== null && from + k <= to) {
                map.set(from + k, utf16(value));
              }
            });
          } else {
            const value = stringBytes(target);
            if (value !== null) {
              const base = utf16(value);
              for (let code = from; code <= to; code++) {
                map.set(code, offsetText(base, code - from));
              }
            }
          }
        }
        break;
      default:
        break;
    }
  }
  return { map, codespace };
}
