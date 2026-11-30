import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const PAYLOAD = fileURLToPath(new URL('./fixtures/tiny.json', import.meta.url));
const GIF = fileURLToPath(new URL('./fixtures/art.gif', import.meta.url));

async function openSender(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByTestId('send').click();
  await expect(page.locator('dialog.app-modal[open]')).toBeVisible();

  await page.addStyleTag({ content: '.qrs__stage { width: 840px !important; }' });
  await page.locator('.qrs__settings input[type="file"]:not([accept])').setInputFiles(PAYLOAD);
  await page.locator('input[accept="image/gif"]').setInputFiles(GIF);
}

async function start(page: Page): Promise<void> {
  const button = page.getByRole('button', { name: /start stream/i });
  await expect(button).toBeEnabled();
  await button.click();
}

async function coloredPixels(page: Page): Promise<number> {
  return page.locator('.qrs__canvas').evaluate((element) => {
    const bitmap = element as HTMLCanvasElement;
    const context = bitmap.getContext('2d');
    if (context === null) return 0;
    const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    let colored = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index] !== data[index + 1] || data[index + 1] !== data[index + 2]) colored += 1;
    }
    return colored;
  });
}

test('the sender renders animated GIF art with ImageDecoder', async ({ page }) => {
  await openSender(page);
  await start(page);

  await expect.poll(() => coloredPixels(page), { timeout: 15_000 }).toBeGreaterThan(0);
  await expect(page.getByText('Static preview', { exact: false })).toHaveCount(0);
});

test('without ImageDecoder the first frame is shown as static art', async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(globalThis, 'ImageDecoder');
  });

  await openSender(page);
  await start(page);

  await expect.poll(() => coloredPixels(page), { timeout: 15_000 }).toBeGreaterThan(0);
  await expect(page.getByText('Static preview', { exact: false })).toBeVisible();
});

test('without either decoder the sender can fall back to the plain code', async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(globalThis, 'ImageDecoder');
    Reflect.deleteProperty(globalThis, 'createImageBitmap');
  });

  await openSender(page);
  await start(page);

  await expect(page.getByRole('alert')).toContainText(/GIF art needs/);
  await page.getByRole('button', { name: 'Remove GIF' }).click();
  await start(page);

  await expect(page.getByRole('button', { name: /stop stream/i })).toBeVisible();
  await expect
    .poll(async () => page.locator('.qrs__canvas').evaluate((element) => (element as HTMLCanvasElement).width))
    .toBeGreaterThan(300);
  expect(await coloredPixels(page)).toBe(0);
});
