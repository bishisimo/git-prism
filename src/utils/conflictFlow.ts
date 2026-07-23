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
 * 进入冲突暂停态：刷新 session，弹出概览（不 toast 报错）。
 * `autoFocusFirst` 为 true 时跳过弹层直接开始解决（一般不用）。
 */
export async function presentConflictPause(
  store: AppStore,
  opts?: { autoStart?: boolean; infoMessage?: string },
) {
  const project = store.activeProject;
  if (!project) return;

  await store.refreshActiveProject();
  store.setMainView("changes");

  const state = await api.repoOpState(project.path);
  await loadWorkingTreeSession(store, { preferFocusOnConflict: false });

  const overview = overviewFromOpState(project.path, state);
  if (!overview) {
    // edit / message 等：直接进 session
    if (state.op !== "none") {
      store.setChangeBrowserMode("focus");
    }
    return;
  }

  store.openConflictOverview(overview);

  if (opts?.infoMessage) {
    // 由调用方用 message.info；此处不强制
  }

  if (opts?.autoStart) {
    await startResolvingConflicts(store, overview.conflictedFiles[0]);
  }
}

/** 从概览进入逐文件解决。 */
export async function startResolvingConflicts(store: AppStore, filePath?: string) {
  const project = store.activeProject;
  if (!project) return;

  store.closeConflictOverview();
  store.setMainView("changes");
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

/** Continue / Skip 之后：若仍暂停则再弹概览。 */
export async function afterOpAdvance(store: AppStore): Promise<"done" | "paused" | "conflict"> {
  const project = store.activeProject;
  if (!project) return "done";

  const state = await api.repoOpState(project.path);
  if (state.op === "none") {
    store.closeConflictOverview();
    store.closeChangeSession();
    store.setMainView("changes");
    await store.refreshActiveProject();
    return "done";
  }

  await loadWorkingTreeSession(store, { preferFocusOnConflict: false });
  await store.refreshActiveProject();

  const overview = overviewFromOpState(project.path, state);
  if (overview) {
    store.openConflictOverview(overview);
    store.setChangeBrowserMode("embedded");
    return "conflict";
  }

  // 仍在进行但无冲突文件（edit/message）
  store.setChangeBrowserMode("focus");
  return "paused";
}
