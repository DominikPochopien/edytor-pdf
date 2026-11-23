import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import * as mupdf from 'mupdf';
import {
  disableFilePickers,
  expectProperty,
  openTestPdf,
  pagePoint,
  propertyValue,
  saveAndDownload,
  trackProblems,
} from './helpers';

async function drag(
  page: Page,
  points: [number, number][],
  options: { shift?: boolean } = {},
): Promise<void> {
  const [first, ...rest] = points;
  if (first === undefined) {
    return;
  }
  const start = await pagePoint(page, ...first);
  await page.mouse.move(start.x, start.y);
  if (options.shift === true) {
    await page.keyboard.down('Shift');
  }
  await page.mouse.down();
  for (const point of rest) {
    const p = await pagePoint(page, ...point);
    await page.mouse.move(p.x, p.y, { steps: 4 });
  }
  await page.mouse.up();
  if (options.shift === true) {
    await page.keyboard.up('Shift');
  }
}

function darkPixels(
  bytes: Uint8Array,
  box: { x0: number; y0: number; x1: number; y1: number },
): number {
  const doc = new mupdf.PDFDocument(bytes);
  const pix = doc.loadPage(0).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false);
  const width = pix.getWidth();
  const pixels = pix.getPixels();
  let count = 0;
  for (let y = box.y0; y < box.y1; y++) {
    for (let x = box.x0; x < box.x1; x++) {
      if ((pixels[(y * width + x) * 3] ?? 255) < 200) {
        count += 1;
      }
    }
  }
  return count;
}

test('draws with the pen and saves the drawing into the PDF', async ({ page }) => {
  const problems = trackProblems(page);
  await disableFilePickers(page);
  await openTestPdf(page);
  await page.keyboard.press('p');
  await expect(page.getByTestId('tool-settings')).toContainText('rysikiem');
  await page.getByTestId('prop-ink-width').fill('4');
  await page.getByTestId('prop-ink-width').press('Enter');
  await page.getByTestId('document-view').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('p');
  await drag(page, [
    [100, 400],
    [150, 430],
    [200, 400],
    [250, 430],
    [300, 400],
  ]);
  await expect(page.getByTestId('undo')).toHaveAttribute('aria-label', 'Cofnij: rysowanie');
  // The pen stays active for the next stroke.
  await expect(page.getByTestId('tool-pen')).toHaveAttribute('aria-pressed', 'true');

  const bytes = await saveAndDownload(page);
  expect(darkPixels(bytes, { x0: 100, y0: 395, x1: 300, y1: 435 })).toBeGreaterThan(300);
  expect(problems).toEqual([]);
});

test('erases own drawings with the eraser, as one undo step', async ({ page }) => {
  await openTestPdf(page);
  await page.keyboard.press('p');
  await drag(page, [
    [100, 400],
    [300, 400],
  ]);
  await drag(page, [
    [100, 500],
    [300, 500],
  ]);
  await page.keyboard.press('e');
  await drag(page, [
    [200, 380],
    [200, 420],
  ]);
  await expect(page.getByTestId('undo')).toHaveAttribute('aria-label', 'Cofnij: wymazanie');
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('undo')).toHaveAttribute('aria-label', 'Cofnij: rysowanie');
});

test('highlighter keeps the text readable and extractable', async ({ page }) => {
  await disableFilePickers(page);
  await openTestPdf(page);
  await page.keyboard.press('h');
  await drag(page, [
    [72, 97],
    [400, 97],
  ]);
  const bytes = await saveAndDownload(page);
  const text = new mupdf.PDFDocument(bytes)
    .loadPage(0)
    .toStructuredText('preserve-whitespace')
    .asText();
  expect(text).toContain('Zażółć gęślą jaźń');
});

test('Shift draws a circle and a horizontal line; arrows and polygons have their own settings', async ({
  page,
}) => {
  await openTestPdf(page);
  await page.keyboard.press('o');
  await drag(
    page,
    [
      [100, 300],
      [220, 360],
    ],
    { shift: true },
  );
  await expect(page.getByTestId('properties-panel')).toContainText('Elipsa');
  const width = await propertyValue(page, 'prop-width');
  await expectProperty(page, 'prop-height', width);

  await page.keyboard.press('l');
  await drag(
    page,
    [
      [100, 500],
      [300, 507],
    ],
    { shift: true },
  );
  await expect(page.getByTestId('properties-panel')).toContainText('Linia');
  const line = await propertyValue(page, 'prop-height');
  // A horizontal line: its frame is only as tall as the line plus the grab margin.
  expect(line).toBeLessThan(10);

  await page.keyboard.press('a');
  await drag(page, [
    [100, 550],
    [300, 600],
  ]);
  await expect(page.getByTestId('properties-panel')).toContainText('Strzałka');
  await expect(page.getByTestId('prop-arrow-end')).toBeChecked();
  await page.getByTestId('prop-line-style').selectOption('dashed');
  await expect(page.getByTestId('prop-line-style')).toHaveValue('dashed');

  await page.keyboard.press('g');
  for (const [x, y] of [
    [350, 400],
    [450, 400],
    [400, 480],
  ] as const) {
    const p = await pagePoint(page, x, y);
    await page.mouse.click(p.x, p.y);
  }
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('properties-panel')).toContainText('Wielokąt');
});

test('objects snap to the page centre while dragging', async ({ page }) => {
  await openTestPdf(page);
  await page.keyboard.press('r');
  await drag(page, [
    [100, 300],
    [200, 350],
  ]);
  await expectProperty(page, 'prop-width', 100);
  // Move the box so its centre lands 3 points from the page centre (297.5).
  await drag(page, [
    [150, 325],
    [250, 330],
    [294.5, 330],
  ]);
  await expectProperty(page, 'prop-x', 297.5 - 50);
});
