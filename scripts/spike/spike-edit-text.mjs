// Stage 5 spike: remove one line of LaTeX text with a single redaction annotation.
import * as mupdf from 'mupdf';
import fs from 'node:fs';
const doc = new mupdf.PDFDocument(fs.readFileSync('public/przyklad.pdf'));
const page = doc.loadPage(0);
const lines = [];
page.toStructuredText('preserve-whitespace').walk({
  beginLine: (bbox) => lines.push({ bbox, text: '', fonts: new Set(), color: null }),
  onChar: (c, origin, font, size, quad, color) => { const l = lines.at(-1); l.text += c; l.fonts.add(font.getName()); l.color ??= color; l.size ??= size; l.origin ??= origin; },
});
const target = lines.find((l) => l.text.startsWith('Rozwiąż'));
console.log('target', target.text, target.bbox, [...target.fonts], target.color, target.size, target.origin);
const [x0, y0, x1, y1] = target.bbox;
const inset = (y1 - y0) * 0.15;
const annot = page.createAnnotation('Redact');
annot.setRect([x0, y0 + inset, x1, y1 - inset]);
annot.applyRedaction(0, 0, 0, 0);
const out = doc.saveToBuffer('garbage=compact,compress').asUint8Array().slice();
const text = new mupdf.PDFDocument(out).loadPage(0).toStructuredText('preserve-whitespace').asText();
console.log('removed', !text.includes('Rozwiąż nierówność'), 'neighbours kept', text.includes('Zadanie 2.') && text.includes('= 49'), 'annots left', new mupdf.PDFDocument(out).loadPage(0).getAnnotations().length);
