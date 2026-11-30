import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { GifReader } from 'omggif';

const FIXTURE = fileURLToPath(new URL('./fixtures/tiny.json', import.meta.url));

async function openReadySender(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByTestId('send').click();
  await page.locator('.qrs__settings input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.getByRole('button', { name: /start stream/i })).toBeEnabled();
}

async function downloadGif(page: Page): Promise<Buffer> {
  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('download-gif').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.gif$/);

  const path = await download.path();
  expect(path, 'Playwright did not persist the GIF download').not.toBeNull();
  return readFileSync(path as string);
}

test('the demo centers the GIF export controls in the sender panel', async ({ page }) => {
  await openReadySender(page);

  const section = await page.locator('.app-export').boundingBox();
  const inner = await page.locator('.app-export__inner').boundingBox();
  expect(section).not.toBeNull();
  expect(inner).not.toBeNull();
  expect(inner!.x + inner!.width / 2).toBeCloseTo(section!.x + section!.width / 2, 0);
  expect(await page.locator('.app-export__inner').evaluate((element) => getComputedStyle(element).textAlign)).toBe(
    'center',
  );
});

test('the demo downloads a preview GIF with the current settings', async ({ page }) => {
  await openReadySender(page);

  const bytes = await downloadGif(page);
  expect(bytes.subarray(0, 6).toString()).toBe('GIF89a');

  const reader = new GifReader(bytes);
  expect(reader.width).toBeGreaterThan(0);
  expect(reader.height).toBeGreaterThan(0);
  expect(reader.numFrames()).toBeGreaterThan(0);
  await expect(page.getByTestId('gif-export-status')).toContainText('Downloaded');
});

test('the demo downloads a full-transfer GIF', async ({ page }) => {
  await openReadySender(page);
  await page.getByLabel('GIF mode').selectOption('transfer');

  const bytes = await downloadGif(page);
  expect(bytes.subarray(0, 6).toString()).toBe('GIF89a');
  expect(new GifReader(bytes).numFrames()).toBeGreaterThan(0);
});
