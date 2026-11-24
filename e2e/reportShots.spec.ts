import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { samplePdf } from '../tests/fixtures/pdfFactory';
import { disableFilePickers, dropPdf, renderedPage } from './helpers';

/** Screenshots for the stage report: REPORT_DIR=/some/dir npx playwright test reportShots. */
const OUT = process.env.REPORT_DIR;
const KIERUNKI = new Uint8Array(readFileSync('tests/fixtures/latex/kierunki.pdf'));

interface Shot {
  readonly name: string;
  readonly file: Uint8Array;
  readonly line: string;
  readonly find: string;
  readonly offset?: number;
  readonly count: number;
  readonly text: string;
  readonly margin?: number;
}

const SHOTS: Shot[] = [
  { name: 'poziomo', file: KIERUNKI, line: 'Poziomo', find: 'wynik', count: 5, text: 'rezultat' },
  { name: 'obrot-90', file: KIERUNKI, line: 'Pionowo 90', find: '123', count: 3, text: '4567' },
  { name: 'ukos-45', file: KIERUNKI, line: 'Ukos 45', find: '49', count: 2, text: '4950' },
  { name: 'pochylony', file: KIERUNKI, line: 'Pochylony', find: '2024', count: 4, text: '2025' },
  {
    name: 'wzor-pierwiastek',
    file: samplePdf(),
    line: 'Liczba',
    find: '54',
    count: 2,
    text: '540',
  },
  {
    name: 'wzor-ulamek',
    file: samplePdf(),
    line: '∆=b²',
    find: '±5',
    offset: 1,
    count: 1,
    text: '15',
  },
  {
    name: 'wzor-potega',
    file: samplePdf(),
    line: '∆=b²',
    find: 'b2',
    offset: 1,
    count: 1,
    text: '3',
  },
];

async function lineBox(page: Page, start: string) {
  const line = page.getByTestId('text-edit-layer-0').locator(`polygon[data-text^="${start}"]`);
  await line.scrollIntoViewIfNeeded();
  const box = await line.boundingBox();
  if (box === null) {
    throw new Error(start);
  }
  return { line, box };
}

for (const shot of SHOTS) {
  test(`report: ${shot.name}`, async ({ page }) => {
    test.skip(OUT === undefined, 'only for the stage report');
    await disableFilePickers(page);
    await page.setViewportSize({ width: 1500, height: 1100 });
    await page.goto('./');
    await expect(page.getByTestId('engine-ready')).toBeVisible({ timeout: 30_000 });
    await dropPdf(page, shot.file, 'plik.pdf');
    await expect(renderedPage(page, 0)).toBeVisible();
    await page.getByRole('button', { name: /Powiększenie/ }).click();
    await page.getByRole('menuitem', { name: '200%' }).click();
    await page.waitForTimeout(800);
    await page.keyboard.press('x');
    const { line, box } = await lineBox(page, shot.line);
    const margin = 30;
    const clip = {
      x: Math.max(0, box.x - margin),
      y: Math.max(0, box.y - margin),
      width: Math.min(box.width + 2 * margin, 1150 - Math.max(0, box.x - margin)),
      height: box.height + 2 * margin,
    };
    await page.keyboard.press('v');
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${OUT}/${shot.name}-1-przed.png`, clip });
    await page.keyboard.press('x');
    const units = (await line.getAttribute('data-units')) ?? '';
    const [ax = 0, ay = 0] = ((await line.getAttribute('data-anchor')) ?? '')
      .split(',')
      .map(Number);
    const svg = await page.getByTestId('text-edit-layer-0').locator('svg').boundingBox();
    // The anchor is the start of the baseline; move a little along the line into the text.
    await page.mouse.click(svg!.x + ax + 1, svg!.y + ay);
    await expect(page.getByTestId('text-edit-input')).toBeFocused();
    await page.keyboard.press('Home');
    const at = Array.from(units.slice(0, units.indexOf(shot.find))).length + (shot.offset ?? 0);
    for (let i = 0; i < at; i++) {
      await page.keyboard.press('ArrowRight');
    }
    for (let i = 0; i < shot.count; i++) {
      await page.keyboard.press('Shift+ArrowRight');
    }
    await page.screenshot({ path: `${OUT}/${shot.name}-2-zaznaczenie.png`, clip });
    await page.keyboard.type(shot.text);
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${OUT}/${shot.name}-3-edycja.png`, clip });
    await page.keyboard.press('Escape');
    await page.keyboard.press('v');
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${OUT}/${shot.name}-4-po.png`, clip });
  });
}
