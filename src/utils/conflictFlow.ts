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

/**
 * 进入冲突暂停态：弹出概览（不切到 Changes）。
 * `autoStart` 为 true 时跳过弹层直接进入冲突解决视图。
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
  await loadWorkingTreeSession(store, { preferFocusOnConflict: false });
  store.setChangeBrowserMode("embedded");

  const overview = overviewFromOpState(project.path, state);
  if (!overview) {
    // edit / message 等：专用解决视图
    if (state.op !== "none") {
      store.setChangeBrowserMode("focus");
    }
    return;
  }

  store.openConflictOverview(overview);

  if (opts?.autoStart) {
    await startResolvingConflicts(store, overview.conflictedFiles[0]);
  }
}

/** 进入冲突解决视图（全屏专用，不进入 Changes）。 */
export async function startResolvingConflicts(store: AppStore, filePath?: string) {
  const project = store.activeProject;
  if (!project) return;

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
  store.setChangeBrowserMode("focus");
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

  await loadWorkingTreeSession(store, { preferFocusOnConflict: false });
  await store.refreshActiveProject();

  const overview = overviewFromOpState(project.path, state);
  if (overview) {
    store.setChangeBrowserMode("embedded");
    store.openConflictOverview(overview);
    return "conflict";
  }

  // 仍在进行但无冲突文件（edit/message）
  store.setChangeBrowserMode("focus");
  return "paused";
}
