import { describe, expect, it } from 'vitest';
import { hasUncommittedChanges, projectStatuses } from './projectStatus';
import type { ProjectGitSummary } from '../types';
const clean: ProjectGitSummary = { dirty: false, stagedCount: 0, unstagedCount: 0, conflicted: false, ahead: 0, behind: 0, op: 'none', upstream: null, remoteShort: null };
describe('project submission status', () => {
  it('never labels a failed read as clean', () => {
    expect(projectStatuses({ ...clean, error: 'permission denied' }).map(s => s.tone)).toEqual(['unknown']);
  });
  it('distinguishes staged, unstaged and dirty changes from clean projects', () => {
    for (const patch of [{ stagedCount: 2 }, { unstagedCount: 3 }, { dirty: true }, { conflicted: true }]) {
      const summary = { ...clean, ...patch };
      expect(hasUncommittedChanges(summary)).toBe(true);
      expect(projectStatuses(summary).some(s => s.tone === 'clean')).toBe(false);
      expect(projectStatuses(summary).some(s => s.short.startsWith('待提交'))).toBe(true);
    }
    expect(projectStatuses(clean)[0].short).toBe('干净');
  });
  it('keeps unpushed commits distinct from uncommitted changes', () => {
    expect(projectStatuses({ ...clean, ahead: 2 })).toEqual([{ tone: 'outgoing', label: '待推送 2', short: '↑2' }]);
    expect(projectStatuses({ ...clean, dirty: true, stagedCount: 1, unstagedCount: 2, ahead: 2 }).map(s => s.short)).toEqual(['待提交 3', '↑2']);
  });
});
