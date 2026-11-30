import { expect, test } from '@playwright/test';

test('the payload and GIF art pickers share the first row at equal widths', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('send').click();

  const payload = page.locator('.qrs__settings input[type="file"]:not([accept])');
  const gif = page.locator('.qrs__settings input[accept="image/gif"]');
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
