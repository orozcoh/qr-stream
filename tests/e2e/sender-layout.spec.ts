import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const PAYLOAD = fileURLToPath(new URL('./fixtures/tiny.json', import.meta.url));
const GIF = fileURLToPath(new URL('./fixtures/art.gif', import.meta.url));

test('the payload and GIF art pickers share the first row at equal widths', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('send').click();

  const payload = page.getByTestId('file-picker');
  const gif = page.getByTestId('gif-picker');
  await expect(payload).toBeVisible();
  await expect(gif).toBeVisible();
  await expect(page.locator('.qrs__fields--pair')).toHaveCount(1);

  const payloadBox = await payload.boundingBox();
  const gifBox = await gif.boundingBox();
  expect(payloadBox).not.toBeNull();
  expect(gifBox).not.toBeNull();
  expect(payloadBox!.y).toBeCloseTo(gifBox!.y, 0);
  expect(payloadBox!.width).toBeCloseTo(gifBox!.width, 0);
  expect(payloadBox!.x).toBeLessThan(gifBox!.x);
});

test('the file pickers show selection state and filenames', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('send').click();

  const payload = page.getByTestId('file-picker');
  const gif = page.getByTestId('gif-picker');
  await expect(payload).toContainText('❌');
  await expect(gif).toContainText('❌');

  await page.locator('.qrs__settings input[type="file"]:not([accept])').setInputFiles(PAYLOAD);
  await page.locator('input[accept="image/gif"]').setInputFiles(GIF);

  await expect(payload).toContainText('✅');
  await expect(gif).toContainText('✅');
  await expect(page.locator('.qrs__filename')).toHaveCount(2);
  await expect(page.locator('.qrs__filename').filter({ hasText: 'tiny.json' })).toBeVisible();
  await expect(page.locator('.qrs__filename').filter({ hasText: 'art.gif' })).toBeVisible();
});

test('the idle sender hides the stage and starts at 60% duotone', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('send').click();

  const stage = page.locator('.qrs__stage');
  await expect(stage).toBeHidden();
  await expect(page.locator('.qrs__art input[type="range"]')).toHaveValue('60');
  await expect(page.locator('.qrs__art input[type="checkbox"]').first()).toBeChecked();

  await page.locator('.qrs__settings input[type="file"]:not([accept])').setInputFiles(PAYLOAD);
  const start = page.getByRole('button', { name: /start stream/i });
  await expect(start).toBeEnabled();
  await start.click();
  await expect(stage).toBeVisible();
});
