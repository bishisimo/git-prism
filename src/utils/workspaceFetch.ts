/** 同时进行的仓库获取数。同一时刻只跑有限个 git fetch，避免占满网络。 */
export const WORKSPACE_FETCH_CONCURRENCY = 4;

export interface WorkspaceFetchTarget {
  id: string;
  name: string;
  path: string;
  /** 同一仓库的工作区共享对象库，按此去重后只获取一次。 */
  repoKey: string;
}

export type WorkspaceFetchStatus = "pending" | "running" | "done" | "failed";

export interface WorkspaceFetchItem extends WorkspaceFetchTarget {
  status: WorkspaceFetchStatus;
  error?: string;
}

/** 按仓库分组。空的 repoKey 退回路径，避免把无关项目并成一次获取。 */
export function groupFetchTargets(projects: WorkspaceFetchTarget[]): WorkspaceFetchTarget[][] {
  const groups = new Map<string, WorkspaceFetchTarget[]>();
  for (const project of projects) {
    const key = project.repoKey.trim() || project.path;
    const list = groups.get(key);
    if (list) list.push(project);
    else groups.set(key, [project]);
  }
  return [...groups.values()];
}

/**
 * 并行获取工作区里的仓库，并按项目回报进度。
 * 同一仓库的多个工作树只对其中一个路径执行 fetch，完成后这些项目一起变为完成或失败。
 */
export async function runWorkspaceFetch(
  projects: WorkspaceFetchTarget[],
  fetchPath: (path: string) => Promise<unknown>,
  onProgress: (items: WorkspaceFetchItem[]) => void,
  options?: {
    concurrency?: number;
    onGroupSettled?: (group: WorkspaceFetchTarget[]) => Promise<void> | void;
  },
): Promise<WorkspaceFetchItem[]> {
  const items: WorkspaceFetchItem[] = projects.map((project) => ({
    ...project,
    status: "pending",
  }));
  const byId = new Map(items.map((item) => [item.id, item]));
  const groups = groupFetchTargets(projects);
  const concurrency = Math.max(1, options?.concurrency ?? WORKSPACE_FETCH_CONCURRENCY);
  let cursor = 0;

  const publish = () => onProgress(items.map((item) => ({ ...item })));
  publish();
  if (!groups.length) return items;

  async function worker() {
    for (;;) {
      const index = cursor;
      if (index >= groups.length) return;
      cursor = index + 1;
      const group = groups[index];
      if (!group?.length) continue;
      for (const project of group) {
        const item = byId.get(project.id);
        if (item) {
          item.status = "running";
          item.error = undefined;
        }
      }
      publish();
      try {
        await fetchPath(group[0].path);
        for (const project of group) {
          const item = byId.get(project.id);
          if (item) item.status = "done";
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        for (const project of group) {
          const item = byId.get(project.id);
          if (item) {
            item.status = "failed";
            item.error = message;
          }
        }
      }
      publish();
      await options?.onGroupSettled?.(group);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, groups.length) }, () => worker());
  await Promise.all(workers);
  return items.map((item) => ({ ...item }));
}
