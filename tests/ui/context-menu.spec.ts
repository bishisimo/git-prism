import { test, expect } from '@playwright/test';
import { mockDesktop } from './fixture';

for (const width of [1440, 960]) {
  test(`reset submenu remains reachable near the right edge at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await mockDesktop(page);
    await page.goto('/');
    await page.addStyleTag({ content: '*, *::before, *::after { animation: none !important; transition: none !important; }' });
    await page.getByRole('tab', { name: '分支', exact: true }).click();
    const row = page.locator('.commit-row').first();
    await expect(row).toBeVisible();
    const box = await row.boundingBox();
    await row.click({ button: 'right', position: { x: box!.width - 20, y: box!.height / 2 } });
    await page.getByText('重置当前分支到', { exact: false }).hover();
    for (const mode of ['Soft', 'Mixed', 'Hard']) {
      const option = page.getByText(new RegExp(`^${mode} —`));
      await expect(option).toBeVisible();
      // A clipped element can pass visibility checks; a trial click checks hit testing.
      await option.click({ trial: true });
      const bounds = await option.boundingBox();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    }
    await page.screenshot({ path: `test-results/reset-submenu-${width}.png`, animations: 'disabled' });
    await page.getByText(/^Soft —/).click();
    await expect(page.getByRole('button', { name: '软重置', exact: true })).toBeVisible();
    expect(await page.evaluate(() => (window as any).__calls.some((c: any) => c.cmd === 'reset_to'))).toBe(false);
  });
}
