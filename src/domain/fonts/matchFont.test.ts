import { describe, expect, it } from 'vitest';
import { cleanFontName, matchFont } from './matchFont';

const plain = { serif: false, monospace: false, bold: false, italic: false };

describe('matchFont', () => {
  it('removes the subset prefix', () => {
    expect(cleanFontName('ABCDEF+LMRoman10-Regular')).toBe('LMRoman10-Regular');
    expect(cleanFontName('Arial')).toBe('Arial');
  });

  it.each([
    ['YZEBMK+LMRoman10-Regular', 'latin-modern', false, false],
    ['VBETWO+LMRoman10-Bold', 'latin-modern', true, false],
    ['XKQJTM+LMRoman10-Italic', 'latin-modern', false, true],
    ['ABCDEF+CMBX12', 'latin-modern', true, false],
    ['ABCDEF+CMTI10', 'latin-modern', false, true],
    ['TimesNewRomanPS-BoldMT', 'noto-serif', true, false],
    ['ArialMT', 'noto-sans', false, false],
    ['Helvetica-Oblique', 'noto-sans', false, true],
    ['Calibri-Bold', 'noto-sans', true, false],
    ['Roboto-Regular', 'roboto', false, false],
    ['OpenSans-SemiBold', 'open-sans', true, false],
  ])('%s → %s', (name, family, bold, italic) => {
    expect(matchFont({ ...plain, name })).toEqual({ family, bold, italic });
  });

  it('falls back on the font flags', () => {
    expect(matchFont({ ...plain, name: 'F12', serif: true }).family).toBe('noto-serif');
    expect(matchFont({ ...plain, name: 'F12', bold: true })).toEqual({
      family: 'noto-sans',
      bold: true,
      italic: false,
    });
  });
});
