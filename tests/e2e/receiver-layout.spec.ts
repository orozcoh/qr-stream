import { expect, test } from '@playwright/test';

test('the camera picker matches the receiver input width', async ({ page }) => {
  await page.addInitScript(() => {
    const devices = [
      {
        deviceId: 'cam1',
        groupId: 'group1',
        kind: 'videoinput',
        label: 'Back camera',
        toJSON: () => ({}),
      },
      {
        deviceId: 'cam2',
        groupId: 'group2',
        kind: 'videoinput',
        label: 'Front camera',
        toJSON: () => ({}),
      },
    ];
    navigator.mediaDevices.enumerateDevices = async () => devices as MediaDeviceInfo[];
  });

  await page.goto('/');
  await page.getByTestId('receive').click();

  const dialog = page.locator('dialog.app-modal[open]');
  const camera = dialog.getByLabel('Camera');
  const password = dialog.locator('input[type="password"]');
  await expect(camera).toBeVisible();
  await expect(password).toBeVisible();

  const cameraBox = await camera.boundingBox();
  const passwordBox = await password.boundingBox();
  expect(cameraBox).not.toBeNull();
  expect(passwordBox).not.toBeNull();
  expect(cameraBox!.width).toBeCloseTo(passwordBox!.width, 0);
});
