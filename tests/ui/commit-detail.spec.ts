import { test, expect } from '@playwright/test';
import { mockDesktop } from './fixture';

test('commit drawer shows exact file counts in a collapsible tree', async ({ page }) => {
  await mockDesktop(page);
  await page.addInitScript(() => {
    const ipc = (window as any).__TAURI_INTERNALS__;
    const invoke = ipc.invoke;
    ipc.invoke = (cmd: string, args: unknown) => cmd === 'show_commit'
      ? Promise.resolve('commit ' + '1'.repeat(40) + '\nAuthor: Aiden\nAuthorDate: Mon Nov 30 10:00:00 2026 +0800\n\n    优化工作区导航\n\n120\t8\tsrc/components/WorkspaceTabBar.vue\0' + '3\t1\tsrc/components/这是一个非常长的文件名用于验证抽屉截断显示.vue\0-\t-\tassets/icon.png\0' + '0\t0\t\0old.md\0README.md\0 4 files changed, 123 insertions(+), 9 deletions(-)\n')
      : invoke(cmd, args);
  });
  await page.goto('/');
  await page.getByRole('tab', { name: '分支', exact: true }).click();
  await page.locator('.commit-row').first().click();
  const detail = page.locator('.commit-detail');
  await expect(detail.locator('.summary-chips')).toContainText('123');
  const row = detail.locator('.file-row').filter({ hasText: 'WorkspaceTabBar.vue' });
  await expect(row).toContainText('+120');
  await expect(row).toContainText('−8');
  await expect(detail.locator('.binary')).toHaveText('二进制');
  await detail.locator('summary[title="src"]').click();
  await expect(row).toBeHidden();
  await detail.locator('summary[title="src"]').click();
  await expect(row).toBeVisible();
  for (const width of [1440, 760]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => detail.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: `test-results/commit-detail-${width}.png`, animations: 'disabled' });
  }
});
