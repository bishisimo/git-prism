import { test, expect } from '@playwright/test';
import { mockDesktop } from './fixture';

test('stats refresh on HEAD change is debounced and keeps the selected range', async ({ page }) => {
  await mockDesktop(page);
  await page.addInitScript(() => {
    const ipc = (window as any).__TAURI_INTERNALS__;
    const invoke = ipc.invoke;
    const w = window as any;
    w.__statsCalls = [];
    w.__head = null;
    const empty = { totalCommits: 1, additions: 1, deletions: 0, daily: [], recentCommits: [], contributors: [], truncated: false };
    ipc.invoke = async (cmd: string, args: any) => {
      if (cmd === 'commit_stats') { w.__statsCalls.push(args); return empty; }
      const res = await invoke(cmd, args);
      if (cmd === 'project_summary') return { ...res, head: w.__head };
      // 与真实后端一致：每次刷新都返回新生成的 id。
      if (cmd === 'refresh_project') return { ...res, id: crypto.randomUUID(), summary: { ...res.summary, head: w.__head } };
      return res;
    };
  });
  await page.goto('/');
  await page.getByRole('tab', { name: '统计', exact: true }).click();
  const view = page.locator('.stats');
  await expect.poll(() => page.evaluate(() => (window as any).__statsCalls.length)).toBe(1);
  await view.getByRole('radio', { name: '1 年' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__statsCalls.length)).toBe(2);

  const refresh = page.getByTitle('刷新所有项目状态');
  const setHead = (h: string) => page.evaluate((v) => { (window as any).__head = v; }, h);

  // 连续两次 HEAD 变化（间隔小于防抖时间）只触发一次请求。
  await setHead('a'.repeat(40));
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await setHead('b'.repeat(40));
  await refresh.click();
  await expect.poll(() => page.evaluate(() => (window as any).__statsCalls.length), { timeout: 3000 }).toBe(3);
  await page.waitForTimeout(600);
  const calls = await page.evaluate(() => (window as any).__statsCalls);
  expect(calls).toHaveLength(3);
  // 同项目内切分支不重置用户选的范围。
  expect(calls[2]).toMatchObject({ path: '/work/dev/git-prism', days: 365 });

  // HEAD 未变的普通状态刷新不触发统计请求。
  await refresh.click();
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => (window as any).__statsCalls.length)).toBe(3);
});

test('stats tab renders charts and resets options when switching project', async ({ page }) => {
  await mockDesktop(page);
  await page.addInitScript(() => {
    const ipc = (window as any).__TAURI_INTERNALS__;
    const invoke = ipc.invoke;
    const calls: unknown[] = ((window as any).__statsCalls = []);
    const pad = (n: number) => String(n).padStart(2, '0');
    const today = new Date();
    const daily = Array.from({ length: 60 }, (_, i) => {
      const d = new Date(today.getTime() - i * 86_400_000);
      return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, commits: (i % 3) + 1, additions: 40 + ((i * 37) % 300), deletions: 10 + ((i * 53) % 180) };
    }).filter((_, i) => i % 4 !== 1);
    const recentCommits = daily.map((d, i) => ({ hash: String(i % 10).repeat(40), shortHash: `c${pad(i)}abcd`, subject: `<b>提交 ${i}</b> 调整统计页`, author: i % 2 ? 'Bob' : 'Aiden', date: d.date, additions: d.additions, deletions: d.deletions }));
    const sum = (k: 'commits' | 'additions' | 'deletions') => daily.reduce((n, d) => n + d[k], 0);
    ipc.invoke = (cmd: string, args: any) => {
      if (cmd !== 'commit_stats') return invoke(cmd, args);
      calls.push(args);
      return Promise.resolve({
        totalCommits: sum('commits'), additions: sum('additions'), deletions: sum('deletions'), daily: [...daily].reverse(), recentCommits,
        contributors: [
          { name: 'Aiden', email: 'aiden@example.test', commits: 80, additions: 9000, deletions: 3200 },
          { name: 'Bob', email: 'bob@example.test', commits: 23, additions: 2100, deletions: 1400 },
          { name: 'Carol', email: 'carol@example.test', commits: 4, additions: 120, deletions: 30 },
        ],
        truncated: false,
      });
    };
  });

  await page.goto('/');
  await page.getByRole('tab', { name: '统计', exact: true }).click();
  const view = page.locator('.stats');
  await expect(view.locator('.card-value').first()).not.toHaveText('0');
  const canvases = view.locator('canvas');
  await expect(canvases).toHaveCount(2);
  for (const i of [0, 1]) {
    await expect.poll(() => canvases.nth(i).evaluate((c: HTMLCanvasElement) => c.width > 100 && c.height > 100)).toBe(true);
  }

  // 悬停改动趋势图：tooltip 显示区间与累计值，且仓库文本被转义。
  await view.getByRole('radio', { name: '按提交' }).click();
  const trend = view.locator('.trend-chart');
  const box = (await trend.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.3);
  // ECharts tooltip 容器：同时包含区间标题与累计值的最外层节点。
  const tip = trend.locator('div').filter({ hasText: '累计新增' }).filter({ hasText: '点击查看提交' }).last();
  await expect(tip).toBeVisible();
  await expect(tip).toContainText('<b>提交');
  await expect(tip).toContainText('点击查看提交');
  await page.screenshot({ path: 'test-results/commit-stats-commit.png', animations: 'disabled' });

  await view.getByRole('radio', { name: '全部' }).click();
  await view.getByRole('radio', { name: '按周' }).click();
  await page.mouse.move(0, 0);
  await page.screenshot({ path: 'test-results/commit-stats-week.png', animations: 'disabled' });

  // 切换项目后回到默认的 7 天 + 按日，并以默认选项重新请求。
  await page.getByText('api-service', { exact: true }).first().click();
  await expect(view.getByRole('radio', { name: '7 天' })).toHaveAttribute('aria-checked', 'true');
  await expect(view.getByRole('radio', { name: '按日' })).toHaveAttribute('aria-checked', 'true');
  const last = await page.evaluate(() => (window as any).__statsCalls.at(-1));
  expect(last).toMatchObject({ path: '/work/dev/api-service', days: 7, excludeGenerated: true });
  await page.mouse.move(0, 0);
  await page.screenshot({ path: 'test-results/commit-stats-day.png', animations: 'disabled' });
});
