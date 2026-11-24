import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { disableFilePickers, dropPdf, renderedPage } from './helpers';

/** Helpers for PDF text blocks in the select tool (frames listed by the layer's data). */
export interface BlockInfo {
  readonly id: string;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export async function openSheet(page: Page, file: Uint8Array): Promise<void> {
  await disableFilePickers(page);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('./');
  await expect(page.getByTestId('engine-ready')).toBeVisible({ timeout: 30_000 });
  await dropPdf(page, file, 'arkusz.pdf');
  await expect(renderedPage(page, 0)).toBeVisible();
  await page.getByRole('button', { name: /Powiększenie/ }).click();
  await page.getByRole('menuitem', { name: '100%' }).click();
  await expect(page.getByTestId('zoom-value')).toHaveText('100%');
  await expect.poll(async () => (await blocks(page)).length).toBeGreaterThan(5);
}

export async function blocks(page: Page): Promise<BlockInfo[]> {
  const data = await page.getByTestId('object-layer-0').getAttribute('data-text-blocks');
  return JSON.parse(data ?? '[]') as BlockInfo[];
}

export async function block(page: Page, start: string): Promise<BlockInfo> {
  const found = (await blocks(page)).find((b) => b.text.startsWith(start));
  if (found === undefined) {
    throw new Error(`no block "${start}"`);
  }
  return found;
}

/** Screen point of a point of the page (display points, zoom 100%). */
export async function screen(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  const element = page.locator('[data-page-index="0"]');
  await element.evaluate((e, top) => {
    const scroller = e.closest('[data-testid="document-view"]');
    scroller?.scrollTo({ top: Math.max(0, (e as HTMLElement).offsetTop + top - 300) });
  }, y);
  const box = await element.boundingBox();
  if (box === null) {
    throw new Error('page not visible');
  }
  return { x: box.x + x, y: box.y + y };
}

/** A point on the left edge of the block (the cursor there moves the block). */
export async function edgeOf(page: Page, b: BlockInfo) {
  return screen(page, b.x - b.w / 2 + 2, b.y);
}

/** Drags with Alt held: no snapping to guides, so the move is exactly (dx, dy). */
export async function drag(page: Page, from: { x: number; y: number }, dx: number, dy: number) {
  await page.mouse.move(from.x, from.y);
  await page.keyboard.down('Alt');
  await page.mouse.down();
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(from.x + (dx * i) / steps, from.y + (dy * i) / steps);
  }
  await page.mouse.up();
  await page.keyboard.up('Alt');
}
