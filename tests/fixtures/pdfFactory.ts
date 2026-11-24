/**
 * Test PDFs generated in code with MuPDF (no binary fixtures in the repository).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as mupdf from 'mupdf';

export const POLISH_SENTENCE = 'Zażółć gęślą jaźń – ĄĆĘŁŃÓŚŹŻ ąćęłńóśźż';
export const A4: [number, number, number, number] = [0, 0, 595, 842];

const FONT_PATH = fileURLToPath(
  new URL('../../public/fonts/noto-sans/NotoSans-regular.ttf', import.meta.url),
);
const SAMPLE_PATH = fileURLToPath(new URL('../../public/przyklad.pdf', import.meta.url));

export function samplePdf(): Uint8Array {
  return new Uint8Array(readFileSync(SAMPLE_PATH));
}

interface TextRun {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly size?: number;
  /** Invisible text (render mode 3), like the OCR layer of a scan. */
  readonly invisible?: boolean;
  /** Linear part of the text matrix (rotation, skew, mirror); default upright. */
  readonly matrix?: readonly [number, number, number, number];
}

/** Builds a document whose pages contain the given text runs (PDF coordinates, Y up). */
class PdfBuilder {
  readonly doc = new mupdf.PDFDocument();
  private readonly font = new mupdf.Font('NotoSans', readFileSync(FONT_PATH));
  private readonly fontRef = this.doc.addFont(this.font);

  addPage(
    runs: readonly TextRun[],
    options: {
      mediaBox?: [number, number, number, number];
      rotate?: mupdf.Rotate;
      cropBox?: number[];
      /** Content drawn before the text (e.g. a picture of letters). */
      before?: string;
    } = {},
  ): this {
    const content = [options.before ?? '', ...runs.map((run) => this.textOperator(run))].join('\n');
    const resources = this.doc.addObject({ Font: { F1: this.fontRef } });
    const page = this.doc.addPage(options.mediaBox ?? A4, options.rotate ?? 0, resources, content);
    if (options.cropBox !== undefined) {
      page.put('CropBox', options.cropBox);
    }
    this.doc.insertPage(-1, page);
    return this;
  }

  save(options = 'compress', subset = true): Uint8Array {
    if (subset) {
      this.doc.subsetFonts();
    }
    return this.doc.saveToBuffer(options).asUint8Array().slice();
  }

  /** The text as a hex string of glyph codes of the page font (F1). */
  encode(text: string): string {
    let hex = '';
    for (const char of text) {
      hex += this.font
        .encodeCharacter(char.codePointAt(0) ?? 0)
        .toString(16)
        .padStart(4, '0');
    }
    return `<${hex}>`;
  }

  private textOperator(run: TextRun): string {
    const hex = this.encode(run.text).slice(1, -1);
    const mode = run.invisible === true ? '3 Tr ' : '';
    const [a, b, c, d] = run.matrix ?? [1, 0, 0, 1];
    return `BT ${mode}/F1 ${run.size ?? 14} Tf ${a} ${b} ${c} ${d} ${run.x} ${run.y} Tm <${hex}> Tj ET`;
  }
}

export function polishPdf(): Uint8Array {
  return new PdfBuilder()
    .addPage([
      { text: 'Arkusz testowy', x: 72, y: 780, size: 20 },
      { text: POLISH_SENTENCE, x: 72, y: 740 },
      { text: 'Druga linia: gęślą jaźń raz jeszcze', x: 72, y: 700 },
    ])
    .addPage([{ text: 'Strona druga – źdźbło', x: 72, y: 780 }])
    .save();
}

/** Like polishPdf, but the whole font file is embedded (not a subset). */
export function fullFontPdf(): Uint8Array {
  return new PdfBuilder()
    .addPage([
      { text: 'Pełny font w pliku', x: 72, y: 780, size: 20 },
      { text: POLISH_SENTENCE, x: 72, y: 740 },
    ])
    .save('compress', false);
}

/** A paragraph of three lines followed by a separate line far below. */
export const PARAGRAPH_LINES = [
  'Pierwsza linia akapitu, która ma',
  'kilka wierszy wyrównanych do lewej',
  'i kończy się tutaj.',
] as const;

export function paragraphPdf(): Uint8Array {
  return new PdfBuilder()
    .addPage([
      ...PARAGRAPH_LINES.map((text, i) => ({ text, x: 72, y: 700 - i * 18, size: 12 })),
      { text: 'Osobna linia pod akapitem', x: 72, y: 500, size: 12 },
    ])
    .save();
}

/** A "scan": letters drawn as graphics with an invisible OCR text layer over them. */
export const OCR_TEXT = 'Tekst ze skanu';

export function ocrPdf(): Uint8Array {
  return new PdfBuilder()
    .addPage([{ text: OCR_TEXT, x: 72, y: 700, size: 14, invisible: true }], {
      // Dark bars where the letters of the scan are.
      before: '0.1 g 72 698 90 10 re f',
    })
    .save();
}

export function rotatedPdf(): Uint8Array {
  const builder = new PdfBuilder();
  for (const rotate of [0, 90, 180, 270] as const) {
    builder.addPage([{ text: `Obrót ${rotate}`, x: 72, y: 780 }], {
      rotate,
      cropBox: [20, 40, 520, 800],
    });
  }
  return builder.save();
}

export function encryptedPdf(password: string): Uint8Array {
  return new PdfBuilder()
    .addPage([{ text: 'Tajny dokument – ściśle poufne', x: 72, y: 780 }])
    .save(`compress,encrypt=aes-256,user-password=${password},owner-password=${password}`);
}

export function longPdf(pageCount: number): Uint8Array {
  const builder = new PdfBuilder();
  for (let i = 1; i <= pageCount; i++) {
    builder.addPage([
      { text: `Strona ${i} z ${pageCount}`, x: 72, y: 780 },
      { text: POLISH_SENTENCE, x: 72, y: 740, size: 11 },
    ]);
  }
  return builder.save();
}

export const EXTERNAL_LINK = 'https://example.com/matura';

export function linkPdf(): Uint8Array {
  const builder = new PdfBuilder()
    .addPage([{ text: 'Link zewnętrzny i wewnętrzny', x: 72, y: 780 }])
    .addPage([{ text: 'Cel linku', x: 72, y: 780 }]);
  const page = builder.doc.loadPage(0);
  page.createLink([72, 100, 300, 130], EXTERNAL_LINK);
  page.createLink([72, 150, 300, 180], '#page=2');
  return builder.save();
}

export function notPdfBytes(): Uint8Array {
  return new TextEncoder().encode('To nie jest PDF, tylko zwykły tekst.');
}

export function corruptedPdf(): Uint8Array {
  const valid = polishPdf();
  // Keep the header and destroy most of the body, including the cross-reference table.
  const broken = valid.slice(0, 200);
  broken.fill(0x41, 20);
  return broken;
}

/** A page with a sticky note made by "another program", to check that saving keeps it. */
export function annotatedPdf(): Uint8Array {
  const builder = new PdfBuilder().addPage([{ text: 'Strona z notatką', x: 72, y: 780 }]);
  const page = builder.doc.loadPage(0);
  const note = page.createAnnotation('Text');
  note.setRect([400, 100, 420, 120]);
  note.setContents('Notatka recenzenta');
  note.update();
  return builder.save();
}

const DEGREE = Math.PI / 180;

function rotation(degrees: number): [number, number, number, number] {
  const c = Math.round(Math.cos(degrees * DEGREE) * 1e6) / 1e6;
  const s = Math.round(Math.sin(degrees * DEGREE) * 1e6) / 1e6;
  return [c, s, -s, c];
}

/** Text under 0°, 45°, 90°, 180° and 270°, skewed and mirrored (text matrix, CID font). */
export const DIRECTION_LINES = [
  { text: 'Kierunek 0 stopni: zażółć', x: 60, y: 780, matrix: rotation(0) },
  { text: 'Ukos 45 stopni 49', x: 120, y: 420, matrix: rotation(45) },
  { text: 'Pionowo 90 stopni', x: 520, y: 300, matrix: rotation(90) },
  { text: 'Odwrotnie 180 stopni', x: 400, y: 260, matrix: rotation(180) },
  { text: 'Obrót 270 stopni', x: 80, y: 700, matrix: rotation(270) },
  { text: 'Pochylony tekst 2024', x: 200, y: 160, matrix: [1, 0, 0.4, 1] as const },
  { text: 'Odbity tekst lustrzany', x: 400, y: 100, matrix: [-1, 0, 0, 1] as const },
] as const;

export function directionsPdf(): Uint8Array {
  return new PdfBuilder().addPage(DIRECTION_LINES.map((line) => ({ ...line, size: 16 }))).save();
}

/** A page with /Rotate 90 (the text is upright in PDF space). */
export function rotatedPagePdf(): Uint8Array {
  return new PdfBuilder()
    .addPage([{ text: 'Strona z Rotate 90: wynik 49', x: 72, y: 500 }], { rotate: 90 })
    .save();
}

/** Vertical writing (WMode 1): the CID font with Identity-V. */
export function verticalPdf(): Uint8Array {
  const builder = new PdfBuilder().addPage([{ text: 'PIONOWO 123', x: 300, y: 700, size: 20 }]);
  const font = builder.doc.findPage(0).getInheritable('Resources').get('Font').get('F1').resolve();
  font.put('Encoding', builder.doc.newName('Identity-V'));
  return builder.save();
}

/** A Type 3 font whose glyphs ("a", "b", "c") are drawn boxes of different widths. */
export function type3Pdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const proc = (width: number): mupdf.PDFObject =>
    doc.addStream(`${width} 0 0 0 ${width} 700 d1 0 0 ${width - 50} 700 re f`, {});
  const font = doc.addObject({
    Type: doc.newName('Font'),
    Subtype: doc.newName('Type3'),
    FontBBox: [0, 0, 900, 700],
    FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    CharProcs: { a: proc(500), b: proc(700), c: proc(900) },
    Encoding: {
      Type: doc.newName('Encoding'),
      Differences: [97, doc.newName('a'), doc.newName('b'), doc.newName('c')],
    },
    FirstChar: 97,
    LastChar: 99,
    Widths: [500, 700, 900],
    Resources: {},
  });
  const page = doc.addPage(
    A4,
    0,
    doc.addObject({ Font: { T3: font } }),
    'BT /T3 20 Tf 72 700 Td (abcab ca) Tj ET',
  );
  doc.insertPage(-1, page);
  return doc.saveToBuffer('compress').asUint8Array().slice();
}

/** A simple TrueType font (WinAnsi encoding) with an embedded program. */
export function trueTypePdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const ttf = doc.addSimpleFont(new mupdf.Font('NotoSans', readFileSync(FONT_PATH)), 'Latin');
  const page = doc.addPage(
    A4,
    0,
    doc.addObject({ Font: { TT: ttf } }),
    'BT /TT 18 Tf 72 700 Td (Simple TrueType 49 text) Tj ET',
  );
  doc.insertPage(-1, page);
  return doc.saveToBuffer('compress').asUint8Array().slice();
}

/** Geometry of tablePdf: a header row with a gray background, cell borders, two body rows. */
export const TABLE = {
  left: 72,
  right: 372,
  rows: [620, 600, 580, 560],
  columns: [72, 172, 272, 372],
  header: ['Imię', 'Nazwisko', 'Wynik'],
  body: [
    ['Anna', 'Nowak', '5'],
    ['Łukasz', 'Żak', '4'],
  ],
} as const;

/**
 * A table as generators write it: gray header background (re f), each border one stroked line,
 * and all cell texts in one BT positioned by relative Td (moving the header moves the rows unless
 * that is compensated). Without the header the text of the header row is left out.
 */
export function tablePdf(withHeader = true): Uint8Array {
  const builder = new PdfBuilder();
  const { left, right, rows, columns } = TABLE;
  const [top, headerBottom] = rows;
  const bottom = rows[rows.length - 1] ?? 0;
  const lines = [
    ...rows.map((y) => `${left} ${y} m ${right} ${y} l S`),
    ...columns.map((x) => `${x} ${bottom} m ${x} ${top} l S`),
  ];
  const cell = 100;
  const rowStep = 20;
  const textRows = [...(withHeader ? [TABLE.header] : []), ...TABLE.body];
  const firstY = withHeader ? headerBottom + 6 : headerBottom - rowStep + 6;
  const text = textRows
    .map((row, r) =>
      row
        .map((t, c) => {
          const move =
            c === 0
              ? r === 0
                ? `${left + 6} ${firstY} Td`
                : `${-2 * cell} ${-rowStep} Td`
              : `${cell} 0 Td`;
          return `${move} ${builder.encode(t)} Tj`;
        })
        .join(' '),
    )
    .join(' ');
  const content = [
    `q 0.85 g ${left} ${headerBottom} ${right - left} ${top - headerBottom} re f Q`,
    `0.5 w ${lines.join(' ')}`,
    `BT /F1 11 Tf ${text} ET`,
  ].join('\n');
  return builder.addPage([], { before: content }).save();
}
