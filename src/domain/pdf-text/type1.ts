/**
 * Just enough of the Type 1 font format (Adobe Type 1 Font Format, ch. 7) to know which glyphs a
 * font program contains and what its built-in encoding is. Used for embedded Type 1 subsets, so
 * that a typed character is only written with the original font when its glyph is really there.
 */

export interface Type1Program {
  /** Code → glyph name from the program's /Encoding (null: StandardEncoding). */
  readonly builtinEncoding: ReadonlyMap<number, string> | null;
  /** Names of the glyphs in /CharStrings. */
  readonly glyphNames: ReadonlySet<string>;
}

const EEXEC_KEY = 55665;
const C1 = 52845;
const C2 = 22719;
const KEY_MASK = 0xffff;
const BYTE_SHIFT = 8;
const EEXEC_SEED_BYTES = 4;
const PFB_MARKER = 0x80;
const PFB_HEADER = 6;
const PFB_LENGTH_BYTES = 4;
const BYTE_RADIX = 256;
const HEX_RADIX = 16;

function latin1(bytes: Uint8Array): string {
  let text = '';
  const CHUNK = 8192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    text += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return text;
}

/** PFB files wrap the parts in 6-byte segment headers; PDF embeds the raw parts. */
function stripPfb(bytes: Uint8Array): Uint8Array {
  if (bytes[0] !== PFB_MARKER) {
    return bytes;
  }
  const parts: Uint8Array[] = [];
  let i = 0;
  while (i + PFB_HEADER <= bytes.length && bytes[i] === PFB_MARKER) {
    let length = 0;
    for (let k = PFB_LENGTH_BYTES - 1; k >= 0; k--) {
      length = length * BYTE_RADIX + (bytes[i + 2 + k] ?? 0);
    }
    parts.push(bytes.subarray(i + PFB_HEADER, i + PFB_HEADER + length));
    i += PFB_HEADER + length;
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** eexec decryption (the first 4 plain bytes are random and dropped). */
export function decryptEexec(cipher: Uint8Array, key = EEXEC_KEY): Uint8Array {
  const plain = new Uint8Array(cipher.length);
  let r = key;
  for (let i = 0; i < cipher.length; i++) {
    const c = cipher[i] ?? 0;
    plain[i] = c ^ (r >> BYTE_SHIFT);
    r = ((c + r) * C1 + C2) & KEY_MASK;
  }
  return plain.subarray(EEXEC_SEED_BYTES);
}

function hexToBytes(text: string): Uint8Array {
  const digits = text.replace(/[^0-9A-Fa-f]/g, '');
  const out = new Uint8Array(Math.floor(digits.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(digits.slice(2 * i, 2 * i + 2), HEX_RADIX);
  }
  return out;
}

function parseEncoding(clear: string): ReadonlyMap<number, string> | null {
  if (/\/Encoding\s+StandardEncoding\s+def/.test(clear)) {
    return null;
  }
  const map = new Map<number, string>();
  for (const match of clear.matchAll(/dup\s+(\d+)\s*\/([^\s/[\]{}()<>%]+)\s+put/g)) {
    map.set(Number(match[1]), match[2] ?? '');
  }
  return map;
}

function isSpace(char: string | undefined): boolean {
  return char === ' ' || char === '\n' || char === '\r' || char === '\t';
}

function parseCharStrings(text: string): Set<string> {
  const names = new Set<string>();
  const start = text.search(/\/CharStrings\s+\d+\s+dict/);
  if (start < 0) {
    return names;
  }
  let i = text.indexOf('begin', start);
  if (i < 0) {
    return names;
  }
  i += 'begin'.length;
  while (i < text.length) {
    while (isSpace(text[i])) {
      i++;
    }
    if (text[i] !== '/') {
      break;
    }
    let end = i + 1;
    while (end < text.length && !isSpace(text[end])) {
      end++;
    }
    const name = text.slice(i + 1, end);
    i = end;
    while (isSpace(text[i])) {
      i++;
    }
    let digits = '';
    while (i < text.length && /\d/.test(text[i] ?? '')) {
      digits += text[i] ?? '';
      i++;
    }
    if (digits === '') {
      break;
    }
    while (isSpace(text[i])) {
      i++;
    }
    // RD or -| followed by exactly one space, then the binary charstring.
    while (i < text.length && !isSpace(text[i])) {
      i++;
    }
    i += 1 + Number(digits);
    names.add(name);
    // Skip the terminator (ND, |- or "noaccess def") up to the next glyph name or "end".
    for (;;) {
      while (isSpace(text[i])) {
        i++;
      }
      if (i >= text.length || text[i] === '/' || text.startsWith('end', i)) {
        break;
      }
      while (i < text.length && !isSpace(text[i])) {
        i++;
      }
    }
  }
  return names;
}

/** Reads a Type 1 font program (FontFile stream, or a .pfb/.pfa file); null if it is not one. */
export function parseType1(fontFile: Uint8Array): Type1Program | null {
  const bytes = stripPfb(fontFile);
  const text = latin1(bytes);
  const eexec = text.indexOf('eexec');
  if (eexec < 0) {
    return null;
  }
  const clear = text.slice(0, eexec);
  let binaryStart = eexec + 'eexec'.length;
  while (isSpace(text[binaryStart])) {
    binaryStart++;
  }
  const head = text.slice(binaryStart, binaryStart + EEXEC_SEED_BYTES);
  const isHex = head.length === EEXEC_SEED_BYTES && /^[0-9A-Fa-f]+$/.test(head);
  const cipher = isHex ? hexToBytes(text.slice(binaryStart)) : bytes.subarray(binaryStart);
  const privateText = latin1(decryptEexec(cipher));
  return { builtinEncoding: parseEncoding(clear), glyphNames: parseCharStrings(privateText) };
}
