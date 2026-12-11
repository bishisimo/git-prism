import { test, expect } from '@playwright/test';
import { mockDesktop } from './fixture';
test.beforeEach(async ({ page }) => { await mockDesktop(page); await page.goto('/'); await expect(page.locator('.commit-bar')).toBeVisible(); });
test('compact chrome, bottom composer, drafts and directory staging', async ({ page }) => {
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await expect(page.locator('.brand-mark path')).toHaveCount(2);
  await expect(page.getByRole('navigation', { name: '工作区导航' })).toContainText('工作区总览');
  await expect(page.locator('.overview-item')).toHaveCount(0);
  const chrome = await page.locator('.chrome-top').boundingBox();
  expect(chrome!.height).toBeLessThan(50);
  const composer = page.locator('.commit-bar');
  const box = await composer.boundingBox();expect(box!.y+box!.height).toBeGreaterThan(890);
  await page.getByRole('textbox',{name:'提交消息',exact:true}).fill('保留我的消息');
  await page.locator('.project-select').filter({hasText:'api-service'}).click();
  await page.locator('.project-select').filter({hasText:'git-prism'}).click();
  await expect(page.getByRole('textbox',{name:'提交消息',exact:true})).toHaveValue('保留我的消息');
  const folder = page.locator('.dir-row').filter({hasText:'components'}).first();
  await folder.click({button:'right'});
  await page.getByText('暂存全部',{exact:true}).click();
  await expect.poll(async()=>page.evaluate(()=> (window as any).__calls.filter((c:any)=>c.cmd==='stage_files').at(-1)?.args.files?.slice().sort())).toEqual(['src/components/ProjectSidebar.vue','src/components/WorkspaceTabBar.vue']);
  await expect(page.locator('.commit-btn')).toContainText('(3)');
  await expect(page.locator('.n-spin-body')).toHaveCount(0);
  await page.screenshot({animations:'disabled',path:'test-results/changes.png'});
  await page.getByRole('button',{name:'提交选项',exact:true}).click();
  await expect(page.getByText('修正上次提交',{exact:true})).toBeVisible();
  await expect(page.getByText('生成提交消息',{exact:true})).toBeVisible();
});
test('same-named remote branch and folder can both be opened', async ({ page }) => {
  await page.getByRole('tab', { name: '分支', exact: true }).click();
  await page.locator('.folder').filter({ has: page.locator('.folder-name', { hasText: /^origin$/ }) }).click();
  const releaseFolder = page.locator('.folder').filter({ has: page.locator('.folder-name', { hasText: /^release$/ }) });
  const releaseBranch = page.locator('.row').filter({ has: page.locator('.name', { hasText: /^release$/ }) });
  await expect(releaseFolder).toBeVisible();
  await expect(releaseBranch).toBeVisible();
  await releaseFolder.click();
  await page.locator('.row').filter({ has: page.locator('.name', { hasText: /^1\.1$/ }) }).click();
  await expect(page.locator('.history-pane .ref')).toContainText('origin/release/1.1');
  await releaseBranch.click();
  await expect(page.locator('.history-pane .ref')).toContainText('origin/release');
});

test('workspace menu, branch folder menu and file tree',async({page})=>{
  await page.getByRole('tab',{name:/开发工作区/}).click({button:'right'});
  await expect(page.getByText('复制工作区路径',{exact:true})).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('tab',{name:'分支',exact:true}).click();
  await expect(page.locator('.folder').filter({hasText:'feat'})).toBeVisible();
  await page.locator('.folder').filter({hasText:'feat'}).click({button:'right'});
  await page.getByText('展开所有子目录',{exact:true}).click();
  await expect(page.locator('.row').filter({hasText:'compact'})).toBeVisible();
  await expect(page.locator('.n-spin-body')).toHaveCount(0);
  await page.screenshot({animations:'disabled',path:'test-results/branches.png'});
  await page.getByRole('tab',{name:'文件',exact:true}).click();
  await page.locator('.node').filter({hasText:'src'}).click();
  await page.locator('.node').filter({hasText:'app.ts'}).click();
  await expect(page.locator('.n-spin-body')).toHaveCount(0);
  await page.screenshot({animations:'disabled',path:'test-results/files.png'});
  for(const width of [1024,760]){await page.setViewportSize({width,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);}
});

test('overview fetches every project and shows progress', async ({ page }) => {
  await page.getByRole('button', { name: '工作区总览 2', exact: true }).click();
  await page.evaluate(() => { (window as any).__holdFetch = true; });
  await page.getByRole('button', { name: '获取全部', exact: true }).click();
  const progress = page.locator('.fetch-summary');
  await expect(progress).toContainText('正在获取远程 0/2');
  await expect(page.getByRole('button', { name: '获取中 0/2' })).toBeVisible();
  for (const name of ['git-prism', 'api-service']) {
    const card = page.locator('.project-card').filter({ hasText: name });
    await expect(card.locator('.fetch-badge.running')).toHaveText('获取中');
  }
  for (const width of [1440, 760]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ animations: 'disabled', path: 'test-results/overview-fetch.png' });
  await page.evaluate(() => {
    (window as any).__holdFetch = false;
    for (const release of (window as any).__fetchWaiters ?? []) release();
  });
  await expect.poll(async () => page.evaluate(() => (window as any).__calls.filter((c: any) => c.cmd === 'git_fetch').map((c: any) => c.args.path).sort())).toEqual(['/work/dev/api-service', '/work/dev/git-prism']);
  await expect(page.locator('.fetch-badge')).toHaveCount(0);
  await expect(progress).toBeHidden();
  await expect(page.getByText('已获取 2 个项目的远程更新')).toBeVisible();
});

test('overview cards filter and retain project navigation',async({page})=>{
  await page.getByRole('button',{name:'工作区总览 2',exact:true}).click();
  await expect(page.locator('.workspace-overview')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.project-card')).toHaveCount(2);
  await page.getByRole('textbox',{name:'搜索项目或分支',exact:true}).fill('api');
  await expect(page.locator('.project-card')).toHaveCount(1);
  await page.screenshot({animations:'disabled',path:'test-results/overview.png'});
  await page.locator('.project-card').click();
  await expect(page.locator('.chrome-top .name')).toHaveText('api-service');
});

test('composer expansion, history and keyboard directory actions', async ({ page }) => {
  const input = page.getByRole('textbox', { name: '提交消息', exact: true });
  await page.getByRole('button', { name: '展开消息', exact: true }).click();
  await expect.poll(async () => (await input.boundingBox())!.height).toBeGreaterThan(80);
  await page.getByRole('button', { name: '历史消息', exact: true }).click();
  await page.getByText('统一工作区选中状态', { exact: true }).click();
  await expect(input).toHaveValue('统一工作区选中状态');
  await page.getByRole('button', { name: '收起消息', exact: true }).click();
  const folder = page.locator('.dir-row').filter({ hasText: 'components' }).first();
  await folder.focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByText('暂存全部', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(folder).toBeFocused();
  await expect(page.getByText('暂存全部', { exact: true })).not.toBeVisible();
  await page.setViewportSize({ width: 1024, height: 768 });
  const title = await page.locator('.diff-pane .title').boundingBox();
  const tools = await page.locator('.diff-pane .header-tools').boundingBox();
  expect(tools!.y).toBeGreaterThanOrEqual(title!.y + title!.height);
  await page.screenshot({ animations: 'disabled', path: 'test-results/changes-narrow.png' });
});
