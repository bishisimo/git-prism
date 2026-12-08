import { api } from "../api/tauri";
import type {
  ChangeFileEntry,
  ChangeSessionMeta,
  ChangeSource,
  CommitItem,
} from "../types";
import type { useAppStore } from "../stores/app";

type AppStore = ReturnType<typeof useAppStore>;

function opSessionTitle(source: Extract<ChangeSource, { kind: "conflict" }>): string {
  const reason = source.stopReason;
  if (source.op === "rebase") {
    if (reason === "edit") return "变基 · 编辑停顿";
    if (reason === "message") return "变基 · 编辑说明";
    if (reason === "conflict") return "变基 · 处理冲突";
    return "变基进行中";
  }
  if (reason === "edit") return `${source.op} · 编辑停顿`;
  if (reason === "message") return `${source.op} · 编辑说明`;
  if (reason === "conflict") return `${source.op} · 处理冲突`;
  if (reason === "paused") return `${source.op} 暂停`;
  return `${source.op} 进行中`;
}

function opSessionSubtitle(
  source: Extract<ChangeSource, { kind: "conflict" }>,
  conflictCount: number,
): string {
  const parts: string[] = [];
  if (source.headName && source.onto) {
    parts.push(`${source.headName} → ${source.onto}`);
  } else if (source.onto) {
    parts.push(`onto ${source.onto}`);
  }
  if (source.stepLabel) parts.push(source.stepLabel);
  if (source.currentHash) {
    const subj = source.currentSubject ? ` ${source.currentSubject}` : "";
    parts.push(`${source.currentHash}${subj}`);
  }
  if (source.stopReason === "edit") {
    parts.push("修改后继续");
  } else if (source.stopReason === "message") {
    parts.push("填写说明后继续");
  } else if (conflictCount > 0) {
    parts.push(`${conflictCount} 个冲突 · 解决后继续`);
  } else {
    parts.push("可继续 / 中止");
  }
  return parts.join(" · ");
}

function mapWorkingFiles(
  files: {
    path: string;
    status: string;
    staged: boolean;
    isDir?: boolean;
    conflicted?: boolean;
    oldPath?: string;
  }[],
  ignored: typeof files = [],
): ChangeFileEntry[] {
  const out: ChangeFileEntry[] = [];
  for (const f of files) {
    if (f.conflicted) {
      out.push({
        path: f.path,
        status: f.status,
        staged: false,
        isDir: f.isDir,
        conflicted: true,
        oldPath: f.oldPath,
        section: "conflicts",
      });
      continue;
    }
    let section: ChangeFileEntry["section"] = "unstaged";
    if (f.staged) section = "staged";
    else if (f.status === "U") section = "untracked";
    out.push({
      path: f.path,
      status: f.status,
      staged: f.staged,
      isDir: f.isDir,
      conflicted: false,
      oldPath: f.oldPath,
      section,
    });
  }
  for (const f of ignored) {
    out.push({
      path: f.path,
      status: f.status,
      staged: false,
      isDir: f.isDir,
      conflicted: false,
      section: "ignored",
    });
  }
  return out;
}

/**
 * 冲突解决会话的文件列表：只含本步未解决冲突，以及本步内已处理、仍需对照的文件。
 * 不带入工作区里其它暂存 / 未跟踪 / 忽略项。
 */
export function conflictSessionFiles(
  all: ChangeFileEntry[],
  prev: { source: ChangeSource; files: ChangeFileEntry[] } | null,
  step: { currentHash?: string | null; stepLabel?: string | null },
): ChangeFileEntry[] {
  const live = all
    .filter((f) => f.conflicted)
    .map((f) => ({ ...f, section: "conflicts" as const }));
  const livePaths = new Set(live.map((f) => f.path));

  const sameStep =
    prev?.source.kind === "conflict" &&
    (prev.source.currentHash ?? "") === (step.currentHash ?? "") &&
    (prev.source.stepLabel ?? "") === (step.stepLabel ?? "");
  if (!sameStep) return live;

  const kept: ChangeFileEntry[] = [];
  for (const f of prev.files) {
    if (livePaths.has(f.path)) continue;
    kept.push({
      ...f,
      conflicted: false,
      staged: true,
      section: "resolved",
    });
  }
  return [...live, ...kept];
}

const workingTreeRequests = new WeakMap<AppStore, number>();

/** 加载工作区（或冲突态）到 ChangeSession。 */
export async function loadWorkingTreeSession(
  store: AppStore,
  opts?: { includeIgnored?: boolean; preferFocusOnConflict?: boolean },
) {
  const project = store.activeProject;
  if (!project) return;

  const request = (workingTreeRequests.get(store) ?? 0) + 1;
  workingTreeRequests.set(store, request);
  const previousSession = store.changeSession;
  const includeIgnored = opts?.includeIgnored ?? false;
  const prevIgnore = store.changeSession?.ignoreWhitespace ?? false;
  const [payload, op] = await Promise.all([
    api.getChanges(project.path, includeIgnored),
    api.repoOpState(project.path),
  ]);

  if (workingTreeRequests.get(store) !== request || store.activeProject?.path !== project.path || store.changeSession !== previousSession) return;
  const allFiles = mapWorkingFiles(payload.files, payload.ignored ?? []);
  const conflictCount = allFiles.filter((f) => f.conflicted).length;

  if (op.op !== "none") {
    const source: ChangeSource = {
      kind: "conflict",
      op: op.op as "rebase" | "merge" | "cherry-pick",
      stepLabel: op.stepLabel ?? undefined,
      onto: op.onto ?? undefined,
      headName: op.headName ?? undefined,
      currentHash: op.currentHash ?? undefined,
      currentSubject: op.currentSubject ?? undefined,
      stopReason: op.stopReason ?? undefined,
    };
    const files = conflictSessionFiles(allFiles, store.changeSession, {
      currentHash: op.currentHash,
      stepLabel: op.stepLabel,
    });
    const meta: ChangeSessionMeta = {
      title: opSessionTitle(source),
      subtitle: opSessionSubtitle(source, conflictCount),
      conflictCount,
    };
    // 冲突 / 变基停顿一律全屏，禁止落在 Changes 嵌入里解
    store.openChangeSession(source, meta, files, {
      mode: "focus",
      selectedPath: store.changeSession?.selectedPath,
      selectedStaged: store.changeSession?.selectedStaged,
      ignoreWhitespace: prevIgnore,
    });
    return;
  }

  const meta: ChangeSessionMeta = {
    title: payload.branch ? `Working tree · ${payload.branch}` : "Working tree",
    subtitle:
      conflictCount > 0
        ? `${conflictCount} 个冲突`
        : `${allFiles.filter((f) => f.section !== "ignored").length} 个变更`,
    conflictCount,
  };
  store.openChangeSession({ kind: "workingTree" }, meta, allFiles, {
    mode: store.changeBrowserMode === "focus" ? "focus" : "embedded",
    selectedPath: store.changeSession?.selectedPath,
    selectedStaged: store.changeSession?.selectedStaged,
    ignoreWhitespace: prevIgnore,
  });
}

/** 打开单 commit 变更浏览。 */
export async function openCommitSession(
  store: AppStore,
  commit: CommitItem,
  opts?: {
    mode?: "embedded" | "focus";
    commitQueue?: CommitItem[];
    /** 打开后选中的文件（如从 Files 历史进入）。 */
    selectedPath?: string | null;
    returnToRange?: NonNullable<
      import("../types").ChangeSession["returnToRange"]
    >;
  },
) {
  const project = store.activeProject;
  if (!project) return;
  const prevIgnore = store.changeSession?.ignoreWhitespace ?? false;
  const files = await api.listCommitFiles(project.path, commit.hash, 0);
  const entries: ChangeFileEntry[] = files.map((f) => ({
    ...f,
    section: "changed" as const,
  }));
  const queue = opts?.commitQueue ?? [];
  const idx = queue.findIndex((c) => c.hash === commit.hash);
  store.openChangeSession(
    { kind: "commit", hash: commit.hash, parentIndex: 0 },
    {
      title: `${commit.shortHash} · ${commit.subject}`,
      subtitle: `${commit.author} · ${commit.relativeTime} · ${entries.length} files`,
    },
    entries,
    {
      mode: opts?.mode ?? "focus",
      ignoreWhitespace: prevIgnore,
      selectedPath: opts?.selectedPath,
      commitQueue: queue,
      commitQueueIndex: idx >= 0 ? idx : 0,
      returnToRange: opts?.returnToRange ?? null,
    },
  );
}

/** 打开 base...head 总和变更（类 MR）。 */
export async function openRangeSession(
  store: AppStore,
  base: string,
  head: string,
  opts?: { mode?: "embedded" | "focus"; title?: string },
) {
  const project = store.activeProject;
  if (!project) return;
  const prevIgnore = store.changeSession?.ignoreWhitespace ?? false;
  const [payload, commits] = await Promise.all([
    api.listRangeFiles(project.path, base, head),
    api.listRangeCommits(project.path, base, head),
  ]);
  const entries: ChangeFileEntry[] = payload.files.map((f) => ({
    ...f,
    section: "changed" as const,
  }));
  const title = opts?.title ?? `${base}...${head}`;
  const meta: ChangeSessionMeta = {
    title,
    subtitle: `${payload.commitCount} commits · ${entries.length} files`,
    commitCount: payload.commitCount,
  };
  store.openChangeSession(
    { kind: "range", base, head },
    meta,
    entries,
    {
      mode: opts?.mode ?? "focus",
      ignoreWhitespace: prevIgnore,
      rangeCommits: commits,
      commitQueue: commits,
    },
  );
}

/** 从 range 下钻到某个 commit，保留返回快照。 */
export async function drillRangeCommit(store: AppStore, commit: CommitItem) {
  const s = store.changeSession;
  if (!s || s.source.kind !== "range") {
    await openCommitSession(store, commit, { mode: "focus" });
    return;
  }
  const src = s.source;
  await openCommitSession(store, commit, {
    mode: "focus",
    commitQueue: s.rangeCommits.length ? s.rangeCommits : s.commitQueue,
    returnToRange: {
      base: src.base,
      head: src.head,
      title: s.meta.title,
      files: s.files,
      meta: s.meta,
      rangeCommits: s.rangeCommits,
    },
  });
}

/** 从下钻的 commit 返回 range。 */
export function returnToRangeSession(store: AppStore) {
  const snap = store.changeSession?.returnToRange;
  if (!snap) return;
  const prevIgnore = store.changeSession?.ignoreWhitespace ?? false;
  store.openChangeSession(
    { kind: "range", base: snap.base, head: snap.head },
    snap.meta,
    snap.files,
    {
      mode: "focus",
      ignoreWhitespace: prevIgnore,
      rangeCommits: snap.rangeCommits,
      commitQueue: snap.rangeCommits,
    },
  );
}

/** 播放队列中的相邻 commit。 */
export async function openQueuedCommit(store: AppStore, delta: number) {
  const s = store.changeSession;
  if (!s?.commitQueue.length) return;
  const next = s.commitQueueIndex + delta;
  if (next < 0 || next >= s.commitQueue.length) return;
  const commit = s.commitQueue[next]!;
  await openCommitSession(store, commit, {
    mode: store.changeBrowserMode,
    commitQueue: s.commitQueue,
    selectedPath: s.selectedPath,
    returnToRange: s.returnToRange ?? undefined,
  });
}
