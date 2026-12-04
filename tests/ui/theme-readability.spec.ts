import { test, expect } from '@playwright/test';
import { mockDesktop } from './fixture';

// Exercise rendered colors: the original regression only appeared on hover.
async function contrast(locator: import('@playwright/test').Locator) {
  return locator.evaluate(el => {
    const style = getComputedStyle(el);
    const luminance = (color: string) => {
      const rgb = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(v => {
        v /= 255;
        return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
      });
      return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
    };
    const a = luminance(style.color), b = luminance(style.backgroundColor);
    return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  });
}

for (const theme of ['light', 'dark'] as const) {
  for (const colorScheme of ['sky', 'vermilion', 'bamboo'] as const) {
    test(`${theme} ${colorScheme}: readable controls and wrapping toolbar`, async ({ page }) => {
      await mockDesktop(page);
      await page.goto('/');
      await expect(page.locator('.commit-bar')).toBeVisible();
      await page.evaluate(async ({ theme, colorScheme }) => {
        const modulePath = '/src/theme/appearance.ts';
        const { applyAppearance } = await import(/* @vite-ignore */ modulePath);
        applyAppearance({ theme, colorScheme, uiFont: 'system', fontSize: 13 });
      }, { theme, colorScheme });
      await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
      await page.getByRole('button', { name: '提交选项', exact: true }).click();
      const generate = page.getByRole('button', { name: '生成提交消息', exact: true });
      await expect(generate).toBeEnabled();
      expect(await contrast(generate)).toBeGreaterThanOrEqual(4.5);
      await generate.hover();
      expect(await contrast(generate)).toBeGreaterThanOrEqual(4.5);
      await generate.focus();
      expect(await contrast(generate)).toBeGreaterThanOrEqual(4.5);
      if (colorScheme === 'sky') await page.screenshot({ path: `test-results/readability-${theme}.png`, animations: 'disabled' });
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: '提交选项', exact: true }).click();
      // Ordinary buttons must retain a neutral, legible hover surface as well.
      const normal = page.locator('.pane-toolbar .n-button').first();
      await normal.hover();
      expect(await contrast(normal)).toBeGreaterThanOrEqual(4.5);
      const search = page.getByRole('textbox', { name: '搜索文件', exact: true });
      await search.fill('no-such-file');
      await expect(page.getByText('无匹配文件', { exact: true })).toBeVisible();
      await search.clear();
      // Drag to the supported minimum width; no clipped toolbar controls.
      const splitter = page.locator('.change-browser .splitter').first();
      const handle = await splitter.boundingBox();
      if (!handle) throw new Error('Missing file pane splitter');
      await page.mouse.move(handle.x + 1, handle.y + 100);
      await page.mouse.down();
      await page.mouse.move(handle.x - 120, handle.y + 100);
      await page.mouse.up();
      const toolbar = page.locator('.pane-toolbar').first();
      expect(await toolbar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      for (const name of await page.locator('.file-pane .row .path').all()) {
        expect((await name.boundingBox())!.width).toBeGreaterThan(24);
      }
      await page.setViewportSize({ width: 760, height: 900 });
      expect(await toolbar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      if (colorScheme === 'sky') await page.screenshot({ path: `test-results/readability-${theme}-narrow.png`, animations: 'disabled' });
    });
  }
}
