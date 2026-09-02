import { api } from "../api/tauri";
import type { ConflictOverviewState, RepoOpState } from "../types";
import type { useAppStore } from "../stores/app";
import { loadWorkingTreeSession } from "./changeSession";

type AppStore = ReturnType<typeof useAppStore>;

/** 从 RepoOpState 构造概览数据；非进行中或无冲突文件时返回 null。 */
export function overviewFromOpState(
  projectPath: string,
  state: RepoOpState,
): ConflictOverviewState | null {
  if (state.op === "none") return null;
  if (state.op !== "rebase" && state.op !== "merge" && state.op !== "cherry-pick") {
    return null;
  }
  const files = state.conflictedFiles ?? [];
  // 无冲突文件的 edit/message 停顿不走「冲突概览」
  if (files.length === 0 && state.stopReason !== "conflict" && state.stopReason !== "paused") {
    return null;
  }
  if (files.length === 0 && state.stopReason === "paused") {
    return null;
  }
  if (files.length === 0) return null;

  return {
    projectPath,
    op: state.op,
    stepLabel: state.stepLabel ?? undefined,
    onto: state.onto ?? undefined,
    headName: state.headName ?? undefined,
    currentHash: state.currentHash ?? undefined,
    currentSubject: state.currentSubject ?? undefined,
    conflictedFiles: files,
  };
}

export async function withConflictScan(
  projectPath: string,
  overview: ConflictOverviewState,
): Promise<ConflictOverviewState> {
  try {
    const scan = await api.scanOpConflicts(projectPath);
    if (scan.commits.length) {
      return { ...overview, commits: scan.commits };
    }
  } catch {
    // 扫描失败时仍展示当前停住提交的实况冲突
  }
  return {
    ...overview,
    commits: [
      {
        hash: overview.currentHash ?? "",
        subject: overview.currentSubject ?? "",
        files: overview.conflictedFiles,
        current: true,
      },
    ],
  };
}

/**
 * 进入冲突暂停态：只弹概览，不打开 Changes 嵌入会话。
 * `autoStart` 为 true 时跳过弹层直接进入全屏解决视图。
 */
export async function presentConflictPause(
  store: AppStore,
  opts?: { autoStart?: boolean; infoMessage?: string },
) {
  const project = store.activeProject;
  if (!project) return;

  store.rememberConflictReturnView();
  await store.refreshActiveProject();

  const state = await api.repoOpState(project.path);
  const overview = overviewFromOpState(project.path, state);

  if (!overview) {
    // edit / message 等：直接进全屏解决视图
    if (state.op !== "none") {
      await loadWorkingTreeSession(store, { preferFocusOnConflict: true });
      store.setChangeBrowserMode("focus");
    }
    return;
  }

  // 概览阶段不挂 change session，避免关弹层后落到「变更」里解冲突
  if (store.changeBrowserMode === "focus") {
    store.setChangeBrowserMode("embedded");
  }
  if (store.changeSession?.source.kind === "conflict") {
    store.closeChangeSession();
  }

  store.openConflictOverview(await withConflictScan(project.path, overview));

  if (opts?.autoStart) {
    await startResolvingConflicts(store, overview.conflictedFiles[0]);
  }
}

/** 正在从概览进入全屏解决（供 Modal 忽略关闭回调，避免误 defer）。 */
let enteringConflictResolve = false;

export function isEnteringConflictResolve() {
  return enteringConflictResolve;
}

/** 进入冲突解决视图（全屏专用，不进入 Changes）。 */
export async function startResolvingConflicts(store: AppStore, filePath?: string) {
  const project = store.activeProject;
  if (!project) return;

  enteringConflictResolve = true;
  try {
    store.rememberConflictReturnView();
    store.closeConflictOverview();
    await loadWorkingTreeSession(store, { preferFocusOnConflict: true });

    const session = store.changeSession;
    const conflicts = session?.files.filter((f) => f.conflicted) ?? [];
    const target =
      (filePath && conflicts.find((f) => f.path === filePath)) || conflicts[0];
    if (target) {
      store.selectChangeFile(target.path, target.staged ?? null);
    }
    // loadWorkingTreeSession 已强制 focus；再设一次防止中途被改回
    store.setChangeBrowserMode("focus");
  } finally {
    queueMicrotask(() => {
      enteringConflictResolve = false;
    });
  }
}

/** 稍后处理：退出解决视图，回到项目；可从工具栏再进入。 */
export function deferConflictResolve(store: AppStore) {
  store.setChangeBrowserMode("embedded");
  store.closeChangeSession();
  store.closeConflictOverview({ defer: true });
  store.restoreConflictReturnView();
}

/** 操作彻底结束或中止后，关掉解决视图并回到项目。 */
export function finishConflictFlow(store: AppStore) {
  store.closeConflictOverview();
  store.closeChangeSession();
  store.clearConflictOverviewDeferred();
  store.restoreConflictReturnView();
}

/** Continue / Skip 之后：若仍暂停则再弹概览；完成则回到项目。 */
export async function afterOpAdvance(store: AppStore): Promise<"done" | "paused" | "conflict"> {
  const project = store.activeProject;
  if (!project) return "done";

  const state = await api.repoOpState(project.path);
  if (state.op === "none") {
    finishConflictFlow(store);
    await store.refreshActiveProject();
    return "done";
  }

  await store.refreshActiveProject();

  const overview = overviewFromOpState(project.path, state);
  if (overview) {
    // 下一轮冲突：退出全屏，只留概览；点「开始解决」再进 focus
    store.setChangeBrowserMode("embedded");
    store.closeChangeSession();
    store.openConflictOverview(await withConflictScan(project.path, overview));
    return "conflict";
  }

  // 仍在进行但无冲突文件（edit/message）
  await loadWorkingTreeSession(store, { preferFocusOnConflict: true });
  store.setChangeBrowserMode("focus");
  return "paused";
}
