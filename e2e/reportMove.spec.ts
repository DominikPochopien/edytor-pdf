import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { samplePdf } from '../tests/fixtures/pdfFactory';
import type { BlockInfo } from './textBlocks';
import { block, edgeOf, openSheet, screen } from './textBlocks';

/** Screenshots for the stage 5c report: REPORT_DIR=/some/dir npx playwright test reportMove. */
const OUT = process.env.REPORT_DIR;
const SHEET = samplePdf();
/** Time for the new page bitmap to be rendered and drawn. */
const RENDER_WAIT_MS = 1200;

interface MoveShot {
  readonly name: string;
  readonly start: string;
  readonly dx: number;
  readonly dy: number;
  /** Area of the shot around the block (display points). */
  readonly area: {
    readonly left: number;
    readonly right: number;
    readonly above: number;
    readonly below: number;
  };
}

const SHOTS: MoveShot[] = [
  {
    name: 'linia-arkusza',
    start: 'Miejsce na obliczenia',
    dx: 50,
    dy: -30,
    area: { left: 30, right: 560, above: 60, below: 25 },
  },
  {
    name: 'wzor-ulamek',
    start: '∆=b',
    dx: 40,
    dy: 12,
    area: { left: 150, right: 520, above: 45, below: 55 },
  },
  {
    name: 'wzor-pierwiastki',
    start: 'A. ',
    dx: 90,
    dy: -10,
    area: { left: 40, right: 560, above: 50, below: 30 },
  },
];

async function shoot(page: Page, b: BlockInfo, shot: MoveShot, file: string): Promise<void> {
  const { area } = shot;
  // No scrolling here: a drag may be in progress.
  const box = await page.locator('[data-page-index="0"]').boundingBox();
  const topLeft = { x: (box?.x ?? 0) + area.left, y: (box?.y ?? 0) + b.y - area.above };
  await page.screenshot({
    path: join(OUT ?? '', file),
    clip: {
      x: topLeft.x,
      y: topLeft.y,
      width: area.right - area.left,
      height: area.above + area.below,
    },
  });
}

test.describe('report: przesuwanie tekstu PDF', () => {
  test.skip(OUT === undefined, 'REPORT_DIR not set');
  test.use({ deviceScaleFactor: 2 });

  for (const shot of SHOTS) {
    test(shot.name, async ({ page }) => {
      await openSheet(page, SHEET);
      const before = await block(page, shot.start);
      await screen(page, before.x, before.y);
      const at = await edgeOf(page, before);
      await page.mouse.click(at.x, at.y);
      await expect(page.getByTestId('properties-panel')).toContainText('Tekst z PDF');
      await shoot(page, before, shot, `5c-${shot.name}-przed.png`);

      // Halfway through the drag: the frame shows the text it carries.
      await page.mouse.move(at.x, at.y);
      await page.keyboard.down('Alt');
      await page.mouse.down();
      const steps = 6;
      for (let i = 1; i <= steps; i++) {
        await page.mouse.move(at.x + (shot.dx * i) / steps, at.y + (shot.dy * i) / steps);
      }
      await shoot(page, before, shot, `5c-${shot.name}-w-trakcie.png`);
      await page.mouse.up();
      await page.keyboard.up('Alt');
      await expect
        .poll(async () => {
          const now = await block(page, shot.start);
          return [Math.round(now.x - before.x), Math.round(now.y - before.y)];
        })
        .toEqual([shot.dx, shot.dy]);
      await page.waitForTimeout(RENDER_WAIT_MS);
      await shoot(page, before, shot, `5c-${shot.name}-po.png`);
    });
  }
});
