import { expect, test } from '@playwright/test';
import * as mupdf from 'mupdf';
import { samplePdf } from '../tests/fixtures/pdfFactory';
import { saveAndDownload, trackProblems } from './helpers';
import { block, drag, edgeOf, openSheet, screen } from './textBlocks';

const SHEET = samplePdf();
const LINE = 'Miejsce na obliczenia';
const FORMULA = 'A. ';

function glyphOrigins(bytes: Uint8Array, start: string): { x: number; y: number } {
  const doc = new mupdf.PDFDocument(bytes);
  try {
    const json = JSON.parse(doc.loadPage(0).toStructuredText('preserve-whitespace').asJSON()) as {
      blocks: { lines?: { text: string; x: number; y: number }[] }[];
    };
    const line = json.blocks.flatMap((b) => b.lines ?? []).find((l) => l.text.startsWith(start));
    if (line === undefined) {
      throw new Error(`no line ${start}`);
    }
    return { x: line.x, y: line.y };
  } finally {
    doc.destroy();
  }
}

test.describe('tekst z PDF jak blok: zaznaczanie i przesuwanie', () => {
  test('klik zaznacza linię arkusza, przeciągnięcie przesuwa ją w pliku, cofnięcie przywraca plik', async ({
    page,
  }) => {
    const problems = trackProblems(page);
    await openSheet(page, SHEET);
    const before = await block(page, LINE);
    const at = await edgeOf(page, before);
    await page.mouse.click(at.x, at.y);
    const panel = page.getByTestId('properties-panel');
    await expect(panel).toContainText('Tekst z PDF');
    await expect(page.getByTestId('text-block-source')).toContainText('font oryginalny: LMRoman10');

    await drag(page, at, 50, -30);
    await expect
      .poll(async () => {
        const now = await block(page, LINE);
        return [Math.round(now.x - before.x), Math.round(now.y - before.y)];
      })
      .toEqual([50, -30]);

    const saved = await saveAndDownload(page);
    const original = glyphOrigins(SHEET, 'Miejsce');
    const moved = glyphOrigins(saved, 'Miejsce');
    // MuPDF's structured text is in display space (y down).
    expect(moved.x - original.x).toBeCloseTo(50, 0);
    expect(moved.y - original.y).toBeCloseTo(-30, 0);

    await page.getByTestId('document-view').focus();
    await page.keyboard.press('Control+z');
    await expect
      .poll(async () => {
        const now = await block(page, LINE);
        return [Math.round(now.x - before.x), Math.round(now.y - before.y)];
      })
      .toEqual([0, 0]);
    const undone = await saveAndDownload(page);
    expect(Buffer.from(undone).equals(Buffer.from(SHEET))).toBe(true);
    expect(problems).toEqual([]);
  });

  test('strzałki przesuwają o 1 pt, z Shift o 10 pt; pole X w panelu', async ({ page }) => {
    await openSheet(page, SHEET);
    const before = await block(page, FORMULA);
    const at = await edgeOf(page, before);
    await page.mouse.click(at.x, at.y);
    await expect(page.getByTestId('properties-panel')).toContainText('Tekst z PDF');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowDown');
    await expect
      .poll(async () => {
        const now = await block(page, FORMULA);
        return [Math.round(now.x - before.x), Math.round(now.y - before.y)];
      })
      .toEqual([1, 10]);
    const x = page.getByTestId('prop-x');
    await x.fill(String(Math.round(before.x - before.w / 2 + 40)));
    await x.press('Enter');
    await expect
      .poll(async () => Math.round((await block(page, FORMULA)).x - before.x))
      .toBeCloseTo(40, 0);
  });

  test('Shift+klik i ramka zaznaczają kilka bloków; przeciągnięcie przesuwa wszystkie', async ({
    page,
  }) => {
    await openSheet(page, SHEET);
    const first = await block(page, 'Zadanie 1.');
    const second = await block(page, 'Zadanie 2.');
    const a = await edgeOf(page, first);
    await page.mouse.click(a.x, a.y);
    const b = await edgeOf(page, second);
    await page.keyboard.down('Shift');
    await page.mouse.click(b.x, b.y);
    await page.keyboard.up('Shift');
    await expect(page.getByTestId('selection-summary')).toContainText('2');
    await drag(page, b, 20, 0);
    await expect
      .poll(async () => [
        Math.round((await block(page, 'Zadanie 1.')).x - first.x),
        Math.round((await block(page, 'Zadanie 2.')).x - second.x),
      ])
      .toEqual([20, 20]);

    // A selection frame from empty paper around both "A." and "Liczba" lines.
    await page.keyboard.press('Escape');
    const liczba = await block(page, 'Liczba');
    const answers = await block(page, FORMULA);
    const from = await screen(page, 40, liczba.y - liczba.h / 2 - 3);
    const to = { x: from.x + 520, y: from.y + (answers.y - liczba.y) + answers.h + 3 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
    await expect(page.getByTestId('selection-summary')).toContainText('2');
  });

  test('dwuklik wchodzi w edycję znaków, Esc wychodzi z edycji, drugi Esc odznacza', async ({
    page,
  }) => {
    await openSheet(page, SHEET);
    const target = await block(page, 'Zadanie 3.');
    const inside = await screen(page, target.x, target.y);
    await page.mouse.dblclick(inside.x, inside.y);
    await expect(page.getByTestId('text-edit-input')).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await expect.poll(async () => (await block(page, 'Zadanie 3.')).text).toContain('(0–1)!');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('text-edit-input')).toHaveCount(0);
    await expect(page.getByTestId('properties-panel')).toContainText('Tekst z PDF');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('properties-panel')).toContainText('Zaznacz obiekt');
  });
});
