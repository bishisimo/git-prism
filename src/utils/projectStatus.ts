import type { ProjectGitSummary } from '../types';

export function hasUncommittedChanges(s: ProjectGitSummary): boolean {
  return s.dirty || s.stagedCount > 0 || s.unstagedCount > 0 || s.conflicted;
}

export function projectStatuses(s: ProjectGitSummary) {
  if (s.error) return [{ tone: 'unknown', label: `状态读取失败：${s.error}`, short: '状态过期' }];
  const items: { tone: string; label: string; short: string }[] = [];
  if (s.conflicted) items.push({ tone: 'conflict', label: '有冲突', short: '冲突' });
  else if (s.op && s.op !== 'none') items.push({ tone: 'changed', label: ({ rebase: '变基中', merge: '合并中', 'cherry-pick': '摘取中' } as Record<string, string>)[s.op] ?? s.op, short: '…' });
  if (hasUncommittedChanges(s)) {
    const count = s.stagedCount + s.unstagedCount;
    items.push({ tone: 'changed', label: count ? `待提交 · ${count} 项变更` : '有未提交改动', short: count ? `待提交 ${count}` : '待提交' });
  }
  if (s.ahead) items.push({ tone: 'outgoing', label: `待推送 ${s.ahead}`, short: `↑${s.ahead}` });
  if (s.behind) items.push({ tone: 'incoming', label: `待拉取 ${s.behind}`, short: `↓${s.behind}` });
  if (!items.length) items.push({ tone: 'clean', label: '工作区干净', short: '干净' });
  return items;
}
