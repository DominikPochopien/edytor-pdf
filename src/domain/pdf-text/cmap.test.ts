import { describe, expect, it } from 'vitest';
import { asciiBytes } from '../pdf-content';
import { parseToUnicode } from './cmap';

const CMAP = `%!PS-Adobe-3.0 Resource-CMap
/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo
<< /Registry (TeX)
/Ordering (lmsy10-lm-mathsy)
/Supplement 0
>> def
/CMapName /TeX-lmsy10-lm-mathsy-0 def
1 begincodespacerange
<00> <FF>
endcodespacerange
2 beginbfrange
<08> <0C> <2295>
<41> <43> [<0041> <D835DC00> <00660069>]
endbfrange
2 beginbfchar
<00> <2212>
<70> <221A>
endbfchar
endcmap
CMapName currentdict /CMap defineresource pop
end
end`;

describe('ToUnicode CMap', () => {
  it('reads codespace, bfchar and both bfrange forms', () => {
    const { map, codespace } = parseToUnicode(asciiBytes(CMAP));
    expect(codespace).toEqual([{ length: 1, low: 0, high: 255 }]);
    expect(map.get(0x00)).toBe('−');
    expect(map.get(0x70)).toBe('√');
    expect(map.get(0x08)).toBe('⊕');
    expect(map.get(0x0c)).toBe('⊙');
    expect(map.get(0x41)).toBe('A');
    expect(map.get(0x42)).toBe('𝐀');
    expect(map.get(0x43)).toBe('fi');
  });
});
