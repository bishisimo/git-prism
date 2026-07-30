import type { BranchWatch, ProjectRef, WatchEvent } from "../types";

/** 订阅 tip 缓存键：`remoteKey::branch`。 */
export function watchTipKey(remoteKey: string, branch: string): string {
  return `${remoteKey}::${branch}`;
}

/** 从远程分支全名（如 `origin/main`）拆出 remote 名与分支短名。 */
export function splitRemoteBranch(full: string): { remote: string; branch: string } | null {
  const i = full.indexOf("/");
  if (i <= 0 || i >= full.length - 1) return null;
  return { remote: full.slice(0, i), branch: full.slice(i + 1) };
}

/** 判断是否已订阅同一远程基线。 */
export function isBaselineWatched(
  watches: BranchWatch[],
  remoteKey: string,
  branch: string,
): boolean {
  return watches.some((w) => w.remoteKey === remoteKey && w.branch === branch);
}

/** 在已打开的 workspace 中查找映射到某 remoteKey 的本地项目。 */
export function projectsForRemoteKey(
  projects: ProjectRef[],
  remoteKey: string,
): ProjectRef[] {
  return projects.filter((p) => p.remoteKey === remoteKey);
}

/** 每个 remote+branch 最新一条的 id；可选限定某远程。 */
export function latestWatchEventIds(
  events: WatchEvent[],
  remoteKey?: string,
): Set<string> {
  const latestIds = new Set<string>();
  const seen = new Set<string>();
  const sorted = [...events].sort((a, b) => b.detectedAt - a.detectedAt);
  for (const e of sorted) {
    if (remoteKey && e.remoteKey !== remoteKey) continue;
    const k = `${e.remoteKey}::${e.branch}`;
    if (seen.has(k)) continue;
    seen.add(k);
    latestIds.add(e.id);
  }
  return latestIds;
}

/**
 * 按远程分组可见通知：未读全部保留；已读仅保留每分支最新一条。
 * 组内新→旧。
 */
export function groupWatchEventsByRemote(events: WatchEvent[]): {
  remoteKey: string;
  label: string;
  events: WatchEvent[];
}[] {
  const latestIds = latestWatchEventIds(events);
  const visible = events.filter((e) => !e.read || latestIds.has(e.id));
  const order: string[] = [];
  const map = new Map<string, { remoteKey: string; label: string; events: WatchEvent[] }>();
  for (const ev of visible) {
    let g = map.get(ev.remoteKey);
    if (!g) {
      g = { remoteKey: ev.remoteKey, label: ev.label || ev.remoteKey, events: [] };
      map.set(ev.remoteKey, g);
      order.push(ev.remoteKey);
    }
    g.events.push(ev);
  }
  for (const g of map.values()) {
    g.events.sort((a, b) => b.detectedAt - a.detectedAt);
  }
  return order.map((k) => map.get(k)!).filter((g) => g.events.length > 0);
}

/** 是否为该远程+分支下最新一条（可提供更新/变基；与是否已读无关）。 */
export function isLatestWatchEvent(events: WatchEvent[], ev: WatchEvent): boolean {
  let best: WatchEvent | null = null;
  for (const e of events) {
    if (e.remoteKey !== ev.remoteKey || e.branch !== ev.branch) continue;
    if (!best || e.detectedAt > best.detectedAt) best = e;
  }
  return !!best && best.id === ev.id;
}

/**
 * 清理非最新通知：每个 remote+branch 只保留最新一条。
 * 传入 `remoteKey` 时仅处理该远程；否则处理全部。
 */
export function pruneNonLatestWatchEvents(
  events: WatchEvent[],
  remoteKey?: string,
): WatchEvent[] {
  const latestIds = latestWatchEventIds(events, remoteKey);
  return events.filter((e) => {
    if (remoteKey && e.remoteKey !== remoteKey) return true;
    return latestIds.has(e.id);
  });
}

export function shortOid(oid: string, n = 7): string {
  return oid.length > n ? oid.slice(0, n) : oid;
}
