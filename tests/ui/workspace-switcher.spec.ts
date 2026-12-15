import { test, expect } from '@playwright/test';
import { mockDesktop } from './fixture';

test('workspace switcher filters, pins, removes and opens recent workspaces', async ({ page }) => {
  await mockDesktop(page);
  await page.addInitScript(() => {
    const s = (window as any).__settings;
    const day = 86_400_000;
    s.recentWorkspaces = ['/work/dev', '/work/a/api', '/old/api', '/work/infra', '/gone/legacy'];
    s.workspaceMeta = {
      '/work/a/api': { name: 'api', lastOpenedAt: Date.now() - day * 1.5, projectCount: 4, projectNames: [] },
      '/old/api': { name: 'api', lastOpenedAt: Date.now() - day * 20, projectCount: 1, projectNames: [] },
      '/work/infra': { name: 'infra', lastOpenedAt: Date.now() - day * 3, projectCount: 5, projectNames: [] },
    };
    s.pinnedWorkspaces = [];
    (window as any).__missingPaths = ['/gone/legacy'];
  });
  await page.goto('/');
  await page.addStyleTag({ content: '*, *::before, *::after { animation: none !important; transition: none !important; }' });

  await page.getByRole('button', { name: '切换或打开工作区' }).click();
  const dialog = page.getByRole('dialog', { name: '切换工作区' });
  await expect(dialog).toBeVisible();
  const input = dialog.getByRole('combobox');
  await expect(input).toBeFocused();

  // 分组与计数
  await expect(dialog.getByText('已打开 (1)')).toBeVisible();
  await expect(dialog.getByText('最近 (4)')).toBeVisible();
  await expect(dialog.getByRole('option', { name: /开发工作区/ })).toContainText('2 项目');
  await expect(dialog.getByRole('option', { name: /infra/ })).toContainText('5 项目 · 3 天前');
  await expect(dialog.getByRole('option', { name: /legacy/ })).toContainText('已失效');
  await page.screenshot({ path: 'test-results/workspace-switcher.png' });

  // 同名目录用父路径区分，按最近打开时间排序
  await input.fill('api');
  await expect(dialog.getByText('工作区 (2)')).toBeVisible();
  const options = dialog.getByRole('option');
  await expect(options.nth(0)).toContainText('/work/a');
  await expect(options.nth(1)).toContainText('/old');

  // 固定后出现在固定分组
  await input.fill('');
  await dialog.getByRole('button', { name: '固定 infra' }).click();
  await expect(dialog.getByText('固定 (1)')).toBeVisible();
  await expect(dialog.getByText('最近 (3)')).toBeVisible();

  // 移除失效项
  await dialog.getByRole('button', { name: '从最近列表移除 legacy' }).click();
  await expect(dialog.getByRole('option', { name: /legacy/ })).toHaveCount(0);

  // 键盘打开：筛选后 Enter 打开最近工作区
  await input.fill('/old');
  await input.press('Enter');
  await expect(dialog).toBeHidden();
  const scanned = await page.evaluate(() => (window as any).__calls.filter((c: any) => c.cmd === 'scan_workspace').map((c: any) => c.args.rootPath));
  expect(scanned).toContain('/old/api');
});

test('Cmd/Ctrl+K toggles the workspace switcher', async ({ page }) => {
  await mockDesktop(page);
  await page.goto('/');
  await expect(page.getByRole('tab', { name: /开发工作区/ })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByRole('dialog', { name: '切换工作区' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '切换工作区' })).toBeHidden();
});

test('Cmd/Ctrl+Enter opens a recent workspace in the background', async ({ page }) => {
  await mockDesktop(page);
  await page.addInitScript(() => {
    (window as any).__settings.recentWorkspaces = ['/work/dev', '/work/infra'];
  });
  await page.goto('/');
  const current = page.getByRole('tab', { name: /开发工作区/ });
  await expect(current).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ControlOrMeta+k');
  const input = page.getByRole('dialog', { name: '切换工作区' }).getByRole('combobox');
  await input.fill('infra');
  await input.press('ControlOrMeta+Enter');
  await expect(page.getByRole('tab', { name: /infra/ })).toBeVisible();
  await expect(current).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: /infra/ })).toHaveAttribute('aria-selected', 'false');
  const scan = await page.evaluate(() => (window as any).__calls.find((c: any) => c.cmd === 'scan_workspace' && c.args.rootPath === '/work/infra'));
  expect(scan.args.touch).toBe(true);
});

test('restoring the session and closing a tab report usage correctly', async ({ page }) => {
  await mockDesktop(page);
  await page.goto('/');
  await expect(page.getByRole('tab', { name: /开发工作区/ })).toBeVisible();
  const restore = await page.evaluate(() => (window as any).__calls.find((c: any) => c.cmd === 'scan_workspace'));
  expect(restore.args.touch).toBe(false);
  await page.getByRole('button', { name: '关闭工作区 开发工作区' }).click();
  const used = await page.evaluate(() => (window as any).__calls.find((c: any) => c.cmd === 'record_workspace_used'));
  expect(used.args).toMatchObject({ path: '/work/dev', name: '开发工作区', projectNames: ['git-prism', 'api-service'] });
});

test('searching a project name opens its workspace and selects the project', async ({ page }) => {
  await mockDesktop(page);
  await page.addInitScript(() => {
    const s = (window as any).__settings;
    s.recentWorkspaces = ['/work/dev', '/work/infra'];
    s.workspaceMeta = { '/work/infra': { name: 'infra', lastOpenedAt: Date.now() - 86_400_000 * 3, projectCount: 2, projectNames: ['terraform', 'payment-gateway'] } };
    (window as any).__scanProjects = { '/work/infra': ['terraform', 'payment-gateway'] };
  });
  await page.goto('/');
  await expect(page.getByRole('tab', { name: /开发工作区/ })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  const dialog = page.getByRole('dialog', { name: '切换工作区' });
  const input = dialog.getByRole('combobox');

  // 已打开工作区里的项目也能搜到，并标明所在工作区
  await input.fill('api-ser');
  await expect(dialog.getByText('项目 (1)')).toBeVisible();
  await expect(dialog.getByRole('option', { name: /api-service/ })).toContainText('位于 开发工作区');

  // 未打开工作区里的项目：回车打开工作区并选中项目
  await input.fill('payment');
  await expect(dialog.getByText('工作区 (0)')).toHaveCount(0);
  const option = dialog.getByRole('option', { name: /payment-gateway/ });
  await expect(option).toContainText('位于 infra');
  await page.screenshot({ path: 'test-results/workspace-switcher-projects.png' });
  await input.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('tab', { name: /infra/ })).toHaveAttribute('aria-selected', 'true');
  // 默认会选第一个项目 terraform，这里应选中搜索到的 payment-gateway
  await expect(page.locator('.project-select[aria-current="page"]')).toContainText('payment-gateway');
});

test('opening the switcher backfills metadata only for listed paths that lack it', async ({ page }) => {
  await mockDesktop(page);
  await page.addInitScript(() => {
    const s = (window as any).__settings;
    s.recentWorkspaces = ['/work/dev', '/work/known', '/work/legacy', '/gone/old', '/work/broken'];
    s.workspaceMeta = { '/work/known': { name: 'known', lastOpenedAt: Date.now(), projectCount: 1, projectNames: ['k'] } };
    (window as any).__missingPaths = ['/gone/old'];
    (window as any).__failPaths = ['/work/broken'];
    (window as any).__scanProjects = { '/work/legacy': ['billing-core', 'billing-web'] };
  });
  await page.goto('/');
  await expect(page.getByRole('tab', { name: /开发工作区/ })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  const dialog = page.getByRole('dialog', { name: '切换工作区' });
  await expect(dialog.getByRole('option', { name: /legacy/ })).toContainText('2 项目');

  const calls = () => page.evaluate(() => (window as any).__calls.filter((c: any) => c.cmd === 'backfill_workspace_meta').map((c: any) => c.args.paths));
  expect(await calls()).toEqual([['/work/legacy', '/work/broken']]);

  // 补齐后的项目名可以直接搜到；未知的使用时间不显示
  const input = dialog.getByRole('combobox');
  await input.fill('billing');
  await expect(dialog.getByText('项目 (2)')).toBeVisible();
  await input.fill('');
  await expect(dialog.getByRole('option', { name: /legacy/ })).not.toContainText('前');

  // 再次打开：已补齐的和本会话失败过的都不再补扫
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+k');
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(200);
  expect(await calls()).toHaveLength(1);
});
