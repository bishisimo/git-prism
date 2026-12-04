import { test, expect } from '@playwright/test';
import { mockDesktop } from './fixture';
test('sidebar makes pending changes visible and clears them after commit', async ({ page }) => {
  await mockDesktop(page);
  await page.goto('/');
  const row = page.locator('.project-row').filter({ has: page.locator('.p-name', { hasText: /^git-prism$/ }) });
  await expect(row).toHaveClass(/changed/);
  await expect(row.getByText('待提交 4', { exact: true })).toBeVisible();
  await page.locator('.project-select').filter({ hasText: 'api-service' }).click();
  await expect(row).not.toHaveClass(/active/);
  await expect(row.getByText('待提交 4', { exact: true })).toBeVisible();
  await row.locator('.project-select').click();
  const folder = page.locator('.dir-row').filter({ hasText: 'src' }).last();
  await folder.click({ button: 'right' });
  await page.getByText('暂存全部', { exact: true }).click();
  // README is outside src and remains an unstaged change after submitting src.
  await page.getByRole('textbox', { name: '提交消息', exact: true }).fill('test');
  await page.locator('.commit-btn').click();
  await expect(row.getByText('待提交 1', { exact: true })).toBeVisible();
  await expect(row).toHaveClass(/changed/);
  await expect(page.locator('.n-spin-body')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/project-change-status.png', animations: 'disabled' });
  await page.locator('.file-pane .row').filter({ hasText: 'README.md' }).getByRole('checkbox').click();
  await page.getByRole('textbox', { name: '提交消息', exact: true }).fill('remaining change');
  await page.locator('.commit-btn').click();
  await expect(row).not.toHaveClass(/changed/);
  await expect(row.locator('.changed')).toHaveCount(0);
  await expect(row.locator('.outgoing')).toBeVisible();
});
