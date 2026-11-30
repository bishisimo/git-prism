import type { ProjectGitSummary } from '../types';

export function projectStatuses(s: ProjectGitSummary) {
  const items: { tone: string; label: string; short: string }[] = [];
  if (s.conflicted) items.push({ tone: 'conflict', label: '有冲突', short: '!' });
  else if (s.op && s.op !== 'none') items.push({ tone: 'changed', label: ({ rebase: '变基中', merge: '合并中', 'cherry-pick': '摘取中' } as Record<string, string>)[s.op] ?? s.op, short: '…' });
  if (s.dirty) items.push({ tone: 'changed', label: `${s.stagedCount + s.unstagedCount} 个变更`, short: '●' });
  if (s.ahead) items.push({ tone: 'outgoing', label: `待推送 ${s.ahead}`, short: `↑${s.ahead}` });
  if (s.behind) items.push({ tone: 'incoming', label: `待拉取 ${s.behind}`, short: `↓${s.behind}` });
  if (!items.length) items.push({ tone: 'clean', label: '工作区干净', short: '●' });
  return items;
}
