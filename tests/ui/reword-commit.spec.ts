import { test, expect } from '@playwright/test';
import { mockDesktop } from './fixture';

test.beforeEach(async ({ page }) => {
  await mockDesktop(page);
  await page.goto('/');
  await page.addStyleTag({ content: '*, *::before, *::after { animation: none !important; transition: none !important; }' });
  await page.getByRole('tab', { name: '分支', exact: true }).click();
  await expect(page.locator('.commit-row').first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__calls.some((c: any) => c.cmd === 'compare_refs'))).toBe(true);
});

test('edit full HEAD message without submitting staged files', async ({ page }) => {
  await page.locator('.commit-row').first().click({ button: 'right' });
  await page.getByText('修改提交说明…', { exact: true }).click();
  const input = page.getByRole('textbox', { name: '提交说明', exact: true });
  await expect(input).toHaveValue('优化工作区导航\n\n保留完整的提交正文\n第二行正文');
  await expect(page.getByText(/若该提交已推送/)).toBeVisible();
  const save = page.getByRole('button', { name: '保存说明', exact: true });
  await expect(save).toBeDisabled();
  await input.fill('   ');
  await expect(save).toBeDisabled();
  await input.fill('修改后的标题\n\n修改后的完整正文');
  await page.screenshot({ path: 'test-results/reword-commit.png', animations: 'disabled' });
  await save.click();
  await expect(input).not.toBeVisible();
  const calls = await page.evaluate(() => (window as any).__calls);
  expect(calls.find((c: any) => c.cmd === 'reword_head_commit').args).toEqual({
    path: '/work/dev/git-prism', expectedHead: '1'.repeat(40), branch: 'main', message: '修改后的标题\n\n修改后的完整正文',
  });
  expect(calls.some((c: any) => ['commit', 'stage_files', 'unstage_files'].includes(c.cmd))).toBe(false);
  await expect.poll(() => page.evaluate(() => (window as any).__calls.filter((c: any) => c.cmd === 'list_commits').length)).toBeGreaterThan(1);
});

test('older commits do not offer reword, and failed saves retain the draft', async ({ page }) => {
  await page.locator('.commit-row').nth(1).click({ button: 'right' });
  await expect(page.getByText('查看变更 2222222')).toBeVisible();
  await expect(page.getByText('修改提交说明…', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByText('查看变更 2222222')).not.toBeVisible();
  await page.locator('.commit-row').first().click({ button: 'right' });
  await page.getByText('修改提交说明…', { exact: true }).click();
  const input = page.getByRole('textbox', { name: '提交说明', exact: true });
  await expect(input).toBeEnabled();
  await input.fill('保留失败后的草稿');
  await page.evaluate(() => { (window as any).__rewordError = true; });
  await page.getByRole('button', { name: '保存说明', exact: true }).click();
  await expect(input).toHaveValue('保留失败后的草稿');
  await expect(page.getByText(/当前分支或最新提交已变化/).first()).toBeVisible();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(input).not.toBeVisible();
});
