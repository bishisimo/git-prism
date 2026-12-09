import { test, expect } from '@playwright/test';
import { mockDesktop } from './fixture';

test.beforeEach(async ({ page }) => {
  await mockDesktop(page);
  await page.goto('/');
  await page.addStyleTag({ content: '*, *::before, *::after { animation: none !important; transition: none !important; }' });
});

test('commands tab sits after files and uses the 4th shortcut', async ({ page }) => {
  const tabs = page.getByRole('tablist', { name: '项目工作视图' }).locator('.label');
  await expect(tabs).toHaveText(['变更', '分支', '文件', '命令', '引用日志', '统计']);
  await page.keyboard.press('ControlOrMeta+4');
  await expect(page.getByRole('tab', { name: '命令', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('还没有命令')).toBeVisible();
});

test('add a repo-level command, run it and read its log', async ({ page }) => {
  await page.getByRole('tab', { name: '命令', exact: true }).click();
  await page.getByRole('button', { name: '新增命令' }).click();
  await page.getByPlaceholder('部署').fill('部署');
  await page.getByPlaceholder('make deploy').fill('make deploy');
  await page.getByRole('button', { name: '保存', exact: true }).click();

  const row = page.getByRole('option', { name: /部署/ });
  await expect(row).toBeVisible();
  const saved = await page.evaluate(() => (window as any).__calls.find((c: any) => c.cmd === 'save_project_commands').args);
  expect(saved).toEqual({ repoKey: 'git-prism', commands: [{ id: '', name: '部署', command: 'make deploy', cwd: null, confirm: false }] });

  await page.getByRole('button', { name: '运行', exact: true }).last().click();
  await expect(page.getByRole('log')).toContainText('deploying…');
  await expect(page.getByRole('log')).toContainText('warning: cache miss');
  await expect(page.locator('.log-pane .badge')).toHaveText('成功');
  const check = page.getByRole('log').locator('span', { hasText: '✔' });
  await expect(check).toHaveCSS('font-weight', '700');
  await expect(page.getByRole('log').locator('span', { hasText: 'step 2/3' })).toHaveCSS('color', 'rgb(255, 175, 0)');
  await expect(page.getByRole('log')).not.toContainText('[1;32m');
  const run = await page.evaluate(() => (window as any).__calls.find((c: any) => c.cmd === 'run_project_command').args);
  expect(run).toEqual({ repoKey: 'git-prism', projectPath: '/work/dev/git-prism', commandId: 'cmd-1' });
  await page.screenshot({ path: 'test-results/project-commands.png', animations: 'disabled' });
});

test('running command shows a live tail and keeps its spinner inside the list row', async ({ page }) => {
  await page.addInitScript(() => {
    const ipc = (window as any).__TAURI_INTERNALS__;
    const orig = ipc.invoke;
    (window as any).__projectCommands = { 'git-prism': [{ id: 'c1', name: 'CICD', command: 'ascli build temporary --wait', confirm: false }] };
    const run = { runId: 'r1', projectPath: '/work/dev/git-prism', commandId: 'c1', commandName: 'CICD', command: 'ascli build temporary --wait', cwd: '/work/dev/git-prism', status: 'running', startedAt: Date.now() - 5000 };
    ipc.invoke = async (cmd: string, args: any) => {
      if (cmd === 'list_tasks') return [run];
      if (cmd === 'get_task_log') return { run, firstSeq: 1, lines: Array.from({ length: 60 }, (_, i) => ({ seq: i + 1, stream: 'out', text: 'line ' + i })) };
      return orig(cmd, args);
    };
  });
  await page.reload();
  await page.getByRole('tab', { name: '命令', exact: true }).click();
  const live = page.getByRole('log').getByRole('status');
  await expect(live).toContainText('运行中 · 已运行');
  await expect(live).toBeInViewport();
  const row = await page.getByRole('option', { name: /CICD/ }).boundingBox();
  const spin = await page.locator('.row .spinner').boundingBox();
  expect(spin!.x).toBeGreaterThanOrEqual(row!.x);
  expect(spin!.x + spin!.width).toBeLessThanOrEqual(row!.x + row!.width);
  expect(spin!.y).toBeGreaterThanOrEqual(row!.y);
  expect(spin!.y + spin!.height).toBeLessThanOrEqual(row!.y + row!.height);
  await page.screenshot({ path: 'test-results/project-commands-running.png', animations: 'disabled' });
});
