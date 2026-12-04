import { test, expect } from '@playwright/test';
import { mockDesktop } from './fixture';

test('external changes update an unselected project without focus or navigation', async ({ page }) => {
  await mockDesktop(page);
  await page.addInitScript(() => {
    const ipc = (window as any).__TAURI_INTERNALS__;
    const invoke = ipc.invoke;
    const callbacks = new Map<number, (event: any) => void>();
    let callbackId = 10;
    let changedHandler = 0;
    ipc.transformCallback = (fn: (event: any) => void) => { callbacks.set(++callbackId, fn); return callbackId; };
    ipc.unregisterCallback = (id: number) => callbacks.delete(id);
    (window as any).__emitProjectChange = () => callbacks.get(changedHandler)?.({ event: 'project-files-changed', id: 1, payload: ['/work/dev/api-service'] });
    (window as any).__externalDirty = false;
    ipc.invoke = async (cmd: string, args: any = {}) => {
      if (cmd === 'plugin:event|listen' && args.event === 'project-files-changed') { changedHandler = args.handler; return 1; }
      if (cmd === 'watch_projects') return;
      const result = await invoke(cmd, args);
      const summary = () => ({ dirty: (window as any).__externalDirty, stagedCount: 0, unstagedCount: (window as any).__externalDirty ? 1 : 0, conflicted: false, ahead: 0, behind: 0, op: 'none', upstream: null, remoteShort: null });
      if (cmd === 'scan_workspace') result.projects.find((p: any) => p.id === 'api-service').summary = summary();
      if (args.path === '/work/dev/api-service') {
        if (cmd === 'refresh_project') return { ...result, summary: summary() };
        if (cmd === 'project_summary') return summary();
      }
      return result;
    };
  });
  await page.goto('/');
  const row = page.locator('.project-row').filter({ hasText: 'api-service' });
  await expect(row.getByText('干净', { exact: true })).toBeVisible();
  await page.waitForTimeout(200);
  await page.evaluate(() => { (window as any).__calls.length = 0; (window as any).__externalDirty = true; (window as any).__emitProjectChange(); });
  await expect(row.getByText('待提交 1', { exact: true })).toBeVisible({ timeout: 10000 });
  expect(await page.evaluate(() => (window as any).__calls.filter((c: any) => c.cmd === 'project_summary').map((c: any) => c.args.path))).toEqual(['/work/dev/api-service']);
  await page.evaluate(() => { (window as any).__externalDirty = false; (window as any).__emitProjectChange(); });
  await expect(row.getByText('干净', { exact: true })).toBeVisible({ timeout: 10000 });
  await page.evaluate(() => { (window as any).__calls.length = 0; });
  await page.waitForTimeout(3500);
  expect(await page.evaluate(() => (window as any).__calls.filter((c: any) => c.cmd === 'project_summary'))).toEqual([]);
});
