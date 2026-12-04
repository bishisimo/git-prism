import { test, expect } from '@playwright/test';
import { mockDesktop } from './fixture';

test('appearance palette previews immediately and is saved', async ({ page }) => {
  await mockDesktop(page);
  await page.goto('/');
  await page.getByRole('button', { name: '设置' }).click();
  await page.getByText('外观', { exact: true }).click();

  const palette = page.getByRole('button', { name: /朱砂宣纸/ });
  await expect(palette).toBeVisible();
  await palette.click();
  await expect(palette).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'vermilion');
  await expect.poll(() => page.locator('html').evaluate((el) => getComputedStyle(el).getPropertyValue('--accent').trim())).toBe('#e49a89');
  await page.screenshot({ path: 'test-results/settings-appearance-desktop.png', animations: 'disabled' });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/settings-appearance-mobile.png', animations: 'disabled' });

  await page.getByRole('button', { name: '保存' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__calls.some((c: any) =>
    c.cmd === 'save_settings' && c.args.settings.appearance.colorScheme === 'vermilion'))).toBe(true);
});
