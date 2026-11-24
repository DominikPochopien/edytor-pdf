import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import * as mupdf from 'mupdf';
import { OCR_TEXT, ocrPdf, samplePdf } from '../tests/fixtures/pdfFactory';
import {
  disableFilePickers,
  dropPdf,
  renderedPage,
  saveAndDownload,
  trackProblems,
} from './helpers';

const SHEET = samplePdf();

function savedText(bytes: Uint8Array): string {
  const doc = new mupdf.PDFDocument(bytes);
  try {
    return doc.loadPage(0).toStructuredText('preserve-whitespace').asText().replace(/\s+/g, '');
  } finally {
    doc.destroy();
  }
}

async function openPdf(page: Page, bytes: Uint8Array, name: string): Promise<void> {
  await disableFilePickers(page);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('./');
  await expect(page.getByTestId('engine-ready')).toBeVisible({ timeout: 30_000 });
  await dropPdf(page, bytes, name);
  await expect(renderedPage(page, 0)).toBeVisible();
  await page.keyboard.press('x');
  await expect(page.getByTestId('text-edit-layer-0').locator('polygon').first()).toBeAttached();
}

function line(page: Page, start: string) {
  return page.getByTestId('text-edit-layer-0').locator(`polygon[data-text^="${start}"]`);
}

/** Clicks a line, then puts the caret before character `index` of its copied text. */
async function caretIn(page: Page, start: string, index: number): Promise<void> {
  const target = line(page, start);
  await target.scrollIntoViewIfNeeded();
  // The start of the line's baseline (view coordinates of the layer).
  const [x = 0, y = 0] = ((await target.getAttribute('data-anchor')) ?? '').split(',').map(Number);
  const layer = await page.getByTestId('text-edit-layer-0').locator('svg').boundingBox();
  if (layer === null) {
    throw new Error(`line "${start}" not shown`);
  }
  await page.mouse.click(layer.x + x + 2, layer.y + y);
  await expect(page.getByTestId('text-edit-input')).toBeFocused();
  await page.keyboard.press('Home');
  for (let i = 0; i < index; i++) {
    await page.keyboard.press('ArrowRight');
  }
}

async function selectRight(page: Page, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await page.keyboard.press('Shift+ArrowRight');
  }
}

/** Remembers the page bitmap; `changedBox` later returns where it differs (page points). */
async function rememberCanvas(page: Page): Promise<void> {
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      '[data-page-index="0"] canvas[data-page-canvas]',
    );
    const context = canvas?.getContext('2d');
    if (canvas && context) {
      (window as unknown as { before: ImageData }).before = context.getImageData(
        0,
        0,
        canvas.width,
        canvas.height,
      );
    }
  });
}

async function changedBox(page: Page) {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      '[data-page-index="0"] canvas[data-page-canvas]',
    );
    const context = canvas?.getContext('2d');
    const before = (window as unknown as { before?: ImageData }).before;
    if (
      canvas === null ||
      context === null ||
      context === undefined ||
      before?.width !== canvas.width
    ) {
      return null;
    }
    const now = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let count = 0;
    for (let i = 0; i < now.length; i += 4) {
      if (
        now[i] !== before.data[i] ||
        now[i + 1] !== before.data[i + 1] ||
        now[i + 2] !== before.data[i + 2]
      ) {
        const p = i / 4;
        const x = p % canvas.width;
        const y = Math.floor(p / canvas.width);
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
        count++;
      }
    }
    // Canvas pixels → page points (the canvas covers the whole page width).
    const scale = canvas.width / 595.276;
    return { count, x0: x0 / scale, y0: y0 / scale, x1: x1 / scale, y1: y1 / scale };
  });
}

test('entering and leaving every line without changes changes nothing', async ({ page }) => {
  const problems = trackProblems(page);
  await openPdf(page, SHEET, 'arkusz.pdf');
  await rememberCanvas(page);
  const texts = await page
    .getByTestId('text-edit-layer-0')
    .locator('polygon[data-testid="text-line"]')
    .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-text') ?? ''));
  expect(texts.length).toBeGreaterThan(15);
  for (const [i] of texts.entries()) {
    const target = page.getByTestId('text-edit-layer-0').locator(`polygon[data-line="${i}"]`);
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    if (box === null) {
      continue;
    }
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    // Every line can be entered.
    await expect(page.getByTestId('text-caret')).toHaveCount(1);
    await page.keyboard.press('Escape');
  }
  await expect(page.getByTestId('text-caret')).toHaveCount(0);
  expect((await changedBox(page))?.count).toBe(0);
  expect(await saveAndDownload(page)).toEqual(SHEET);
  expect(problems).toEqual([]);
});

const CASES = [
  { name: '49 → 50 keeps b²', line: '∆=b²', find: '49', with: '50', expect: 'b2−4ac=50−24=25' },
  {
    name: 'numerator 7 ± 5 → 7 ± 6 keeps the fraction',
    line: '∆=b²',
    find: '±5',
    offset: 1,
    length: 1,
    with: '6',
    expect: '7±6',
  },
  { name: '∛54 → ∛64 keeps the root', line: 'Liczba', find: '54', with: '64', expect: '64' },
  {
    name: 'B. 3 → B. 4 keeps the italic B.',
    line: 'A.',
    find: 'B. 3',
    offset: 3,
    length: 1,
    with: '4',
    expect: 'B.4',
  },
] as const;

for (const testCase of CASES) {
  test(`sheet: ${testCase.name}; undo gives the original file`, async ({ page }) => {
    const problems = trackProblems(page);
    await openPdf(page, SHEET, 'arkusz.pdf');
    const text = (await line(page, testCase.line).getAttribute('data-units')) ?? '';
    const offset = 'offset' in testCase ? testCase.offset : 0;
    const length = 'length' in testCase ? testCase.length : Array.from(testCase.find).length;
    const at = Array.from(text.slice(0, text.indexOf(testCase.find))).length + offset;
    await rememberCanvas(page);
    await caretIn(page, testCase.line, at);
    const selected = await page.getByTestId('text-selection').count();
    expect(selected).toBe(0);
    await selectRight(page, length);
    // The selection covers the glyphs to replace.
    await expect(page.getByTestId('text-selection')).toHaveCount(length);
    const selection = await page.getByTestId('text-selection').evaluateAll((nodes) =>
      nodes.map((n) => {
        const b = (n as SVGGraphicsElement).getBBox();
        return { x: b.x, y: b.y, width: b.width, height: b.height };
      }),
    );
    await page.keyboard.type(testCase.with);
    await expect.poll(async () => (await changedBox(page))?.count ?? 0).toBeGreaterThan(0);

    // Visual regression: only the edited glyphs (and their neighbourhood) changed.
    const zoom = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>(
        '[data-page-index="0"] canvas[data-page-canvas]',
      );
      return (canvas?.getBoundingClientRect().width ?? 1) / 595.276;
    });
    const box = await changedBox(page);
    const x0 = Math.min(...selection.map((b) => b.x)) / zoom;
    const x1 = Math.max(...selection.map((b) => b.x + b.width)) / zoom;
    const y0 = Math.min(...selection.map((b) => b.y)) / zoom;
    const y1 = Math.max(...selection.map((b) => b.y + b.height)) / zoom;
    expect(box!.x0).toBeGreaterThanOrEqual(x0 - 2);
    expect(box!.x1).toBeLessThanOrEqual(x1 + 2);
    expect(box!.y0).toBeGreaterThanOrEqual(y0 - 4);
    expect(box!.y1).toBeLessThanOrEqual(y1 + 4);

    const saved = await saveAndDownload(page);
    expect(savedText(saved)).toContain(testCase.expect);
    await page.keyboard.press('Escape');
    for (const char of Array.from(testCase.with)) {
      expect(char).not.toBe('');
      await page.keyboard.press('Control+z');
    }
    await expect.poll(async () => (await changedBox(page))?.count ?? -1).toBe(0);
    expect(await saveAndDownload(page)).toEqual(SHEET);
    expect(problems).toEqual([]);
  });
}

test('copying keeps scripts as Unicode (b²−4ac, x₁,₂)', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openPdf(page, SHEET, 'arkusz.pdf');
  await caretIn(page, '∆=b²', 0);
  await page.keyboard.press('Shift+End');
  await page.keyboard.press('Control+c');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('∆=b²−4ac=49−24=25');
  expect(copied).toContain('x₁,₂');
});

test('x² makes typed text a superscript; a missing letter uses a fallback font and says so', async ({
  page,
}) => {
  await openPdf(page, SHEET, 'arkusz.pdf');
  const text = (await line(page, '∆=b²').getAttribute('data-units')) ?? '';
  await caretIn(page, '∆=b²', Array.from(text.slice(0, text.indexOf('4ac') + 3)).length);
  await page.getByTestId('text-script-superscript').click();
  await expect(page.getByTestId('text-script-superscript')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.type('2');
  await expect(line(page, '∆=b²')).toHaveAttribute('data-text', /4ac²=49/);
  await page.getByTestId('text-script-superscript').click();
  await page.keyboard.type('Q');
  await expect(page.getByTestId('text-edit-fallback')).toContainText('„Q”');
  const saved = savedText(await saveAndDownload(page));
  expect(saved).toContain('4ac2Q=49');
});

test('Polish letters typed into the text stay in the original font', async ({ page }) => {
  await openPdf(page, SHEET, 'arkusz.pdf');
  const text = (await line(page, 'Liczba').getAttribute('data-units')) ?? '';
  await caretIn(page, 'Liczba', Array.from(text.slice(0, text.indexOf('równa'))).length);
  await selectRight(page, 5);
  await page.keyboard.type('żółć');
  await expect(line(page, 'Liczba')).toHaveAttribute('data-text', /jest żółć/);
  await expect(page.getByTestId('text-edit-fallback')).toHaveCount(0);
  expect(savedText(await saveAndDownload(page))).toContain('jestżółć');
});

test('letters of a scan are covered and replaced, and the user is told so', async ({ page }) => {
  await openPdf(page, ocrPdf(), 'skan.pdf');
  const target = page.getByTestId('text-edit-layer-0').locator('polygon[data-invisible="true"]');
  await expect(target).toHaveAttribute('data-text', OCR_TEXT);
  const box = (await target.boundingBox())!;
  await page.mouse.click(box.x + 3, box.y + box.height / 2);
  await expect(page.locator('textarea[data-fabric="textarea"]')).toBeFocused();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Nowy tekst');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('replacement-removal')).toContainText('skan');
  expect(savedText(await saveAndDownload(page))).toContain('Nowytekst');
});
