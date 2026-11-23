import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import * as mupdf from 'mupdf';
import { ocrPdf, OCR_TEXT, POLISH_SENTENCE } from '../tests/fixtures/pdfFactory';
import {
  disableFilePickers,
  dropPdf,
  openTestPdf,
  renderedPage,
  saveAndDownload,
  trackProblems,
} from './helpers';

function savedText(bytes: Uint8Array): string {
  const doc = new mupdf.PDFDocument(bytes);
  try {
    return doc.loadPage(0).toStructuredText('preserve-whitespace').asText();
  } finally {
    doc.destroy();
  }
}

/** The replaced line opens for typing once its font is ready (Fabric's hidden textarea). */
async function waitForTyping(page: Page): Promise<void> {
  await expect(page.locator('textarea[data-fabric="textarea"]')).toBeFocused();
}

async function chooseEditTool(page: Page): Promise<void> {
  await page.keyboard.press('x');
  await expect(page.getByTestId('tool-edit-text')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('editable-text-0')).toHaveAttribute('data-ready', 'true');
}

test('edits a line of the PDF: the old text disappears, the new one takes its place', async ({
  page,
}) => {
  const problems = trackProblems(page);
  await disableFilePickers(page);
  await openTestPdf(page);
  await chooseEditTool(page);

  await page
    .getByRole('button', { name: 'Edytuj tekst: „Druga linia: gęślą jaźń raz jeszcze”' })
    .click();
  // The text box gets the cursor at the end of the line.
  await waitForTyping(page);
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Poprawione: źdźbło ŻÓŁĆ');
  await page.keyboard.press('Escape');

  const note = page.getByTestId('replacement-note');
  await expect(note).toBeVisible();
  await expect(page.getByTestId('replacement-removal')).toHaveAttribute('data-removal', 'remove');
  // The test PDF embeds a font subset: Polish capitals and other letters are missing in it.
  await expect(page.getByTestId('replacement-font')).toHaveAttribute('data-font', 'missing-glyphs');
  await expect(page.getByTestId('replacement-font')).toContainText('Noto Sans');
  await expect(page.getByTestId('replacement-cover')).toHaveCount(1);

  const text = savedText(await saveAndDownload(page));
  expect(text).toContain('Poprawione: źdźbło ŻÓŁĆ');
  expect(text).not.toContain('Druga linia');
  expect(text).toContain(POLISH_SENTENCE);
  expect(text).toContain('Arkusz testowy');
  expect(problems).toEqual([]);
});

test('undo brings the original line back and makes it editable again', async ({ page }) => {
  await openTestPdf(page);
  await chooseEditTool(page);
  const line = page.getByRole('button', { name: /Edytuj tekst: „Arkusz testowy”/ });
  await line.click();
  await waitForTyping(page);
  await page.keyboard.type(' (zmiana)');
  await page.keyboard.press('Escape');
  await expect(line).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('replacement-cover')).toHaveCount(0);
  await expect(line).toHaveCount(1);
});

test('a paragraph can be picked as a whole', async ({ page }) => {
  await openTestPdf(page);
  await chooseEditTool(page);
  await page.getByTestId('edit-text-scope-paragraph').click();
  await expect(page.getByTestId('edit-text-scope-paragraph')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  const lines = page.getByTestId('editable-text-0').getByTestId('editable-line');
  // Page 1 of the test PDF has three lines; MuPDF may group them in one or more paragraphs.
  const count = await lines.count();
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThanOrEqual(3);
});

test('text that cannot be removed is covered, and the user is told so', async ({ page }) => {
  await disableFilePickers(page);
  await page.goto('./');
  await expect(page.getByTestId('engine-ready')).toBeVisible({ timeout: 30_000 });
  await dropPdf(page, ocrPdf(), 'skan.pdf');
  await expect(renderedPage(page, 0)).toBeVisible();
  await chooseEditTool(page);
  await page.getByRole('button', { name: `Edytuj tekst: „${OCR_TEXT}”` }).click();
  await waitForTyping(page);
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Nowy tekst');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('replacement-removal')).toHaveAttribute('data-removal', 'cover');
  await expect(page.getByTestId('replacement-removal')).toContainText('nie da się usunąć');
  const text = savedText(await saveAndDownload(page));
  expect(text).toContain('Nowy tekst');
});
