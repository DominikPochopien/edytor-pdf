import type { FontFamilyId } from './fonts';

/** What the PDF says about the font of a piece of text. */
export interface PdfFontInfo {
  /** Font name from the PDF, possibly with a subset prefix ("ABCDEF+LMRoman10-Bold"). */
  readonly name: string;
  readonly serif: boolean;
  readonly monospace: boolean;
  readonly bold: boolean;
  readonly italic: boolean;
}

export interface FontMatch {
  readonly family: FontFamilyId;
  readonly bold: boolean;
  readonly italic: boolean;
}

const SUBSET_PREFIX = /^[A-Z]{6}\+/;

/** Font name without the subset prefix: "ABCDEF+LMRoman10-Bold" → "LMRoman10-Bold". */
export function cleanFontName(name: string): string {
  return name.replace(SUBSET_PREFIX, '');
}

/** Bundled family most similar to a PDF font, checked in this order. */
const FAMILY_PATTERNS: readonly (readonly [RegExp, FontFamilyId])[] = [
  // TeX: Latin Modern and Computer Modern (cmr10, cmbx12, cmti10, SFRM1000…).
  [/^(lm|latinmodern|cm[a-z]*\d|sf[a-z]{2}\d|cmu)/i, 'latin-modern'],
  [/roboto/i, 'roboto'],
  [/lato/i, 'lato'],
  [/open ?sans/i, 'open-sans'],
  [/noto ?serif/i, 'noto-serif'],
  [/noto ?sans/i, 'noto-sans'],
  [
    /times|termes|nimbus ?rom|georgia|garamond|cambria|book ?antiqua|palatino|pagella|serif/i,
    'noto-serif',
  ],
  [
    /arial|helvetica|nimbus ?san|liberation ?sans|dejavu ?sans|verdana|tahoma|segoe|calibri|heros/i,
    'noto-sans',
  ],
];

const BOLD = /bold|black|heavy|semibold|demi|cmbx|cmb\d|\bbd\b|-bd/i;
const ITALIC = /italic|oblique|cmti|cmsl|\bit\b|-it\b/i;

/** Picks the bundled font closest to a font found in the PDF. */
export function matchFont(font: PdfFontInfo): FontMatch {
  const name = cleanFontName(font.name);
  const byName = FAMILY_PATTERNS.find(([pattern]) => pattern.test(name))?.[1];
  const family = byName ?? (font.serif && !font.monospace ? 'noto-serif' : 'noto-sans');
  return {
    family,
    bold: font.bold || BOLD.test(name),
    italic: font.italic || ITALIC.test(name),
  };
}
