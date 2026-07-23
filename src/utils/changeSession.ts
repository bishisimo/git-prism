import { api } from "../api/tauri";
import type {
  ChangeFileEntry,
  ChangeSessionMeta,
  ChangeSource,
  CommitItem,
} from "../types";
import type { useAppStore } from "../stores/app";

type AppStore = ReturnType<typeof useAppStore>;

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

/** 加载工作区（或冲突态）到 ChangeSession。 */
export async function loadWorkingTreeSession(
  store: AppStore,
  opts?: { includeIgnored?: boolean; preferFocusOnConflict?: boolean },
) {
  const project = store.activeProject;
  if (!project) return;

  const includeIgnored = opts?.includeIgnored ?? false;
  const prevIgnore = store.changeSession?.ignoreWhitespace ?? false;
  const [payload, op] = await Promise.all([
    api.getChanges(project.path, includeIgnored),
    api.repoOpState(project.path),
  ]);

  const files = mapWorkingFiles(payload.files, payload.ignored ?? []);
  const conflictCount = files.filter((f) => f.conflicted).length;

  if (op.op !== "none") {
    const source: ChangeSource = {
      kind: "conflict",
      op: op.op as "rebase" | "merge" | "cherry-pick",
      stepLabel: op.stepLabel ?? undefined,
    };
    const meta: ChangeSessionMeta = {
      title: `${op.op} 冲突`,
      subtitle: op.stepLabel
        ? `${op.stepLabel} · ${conflictCount} 个冲突`
        : `${conflictCount} 个冲突文件 · 解决后 Continue`,
      conflictCount,
    };
    const mode =
      opts?.preferFocusOnConflict && conflictCount > 0 ? "focus" : undefined;
    store.openChangeSession(source, meta, files, {
      mode: mode ?? store.changeBrowserMode,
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
        : `${files.filter((f) => f.section !== "ignored").length} 个变更`,
    conflictCount,
  };
  store.openChangeSession({ kind: "workingTree" }, meta, files, {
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
    returnToRange: s.returnToRange ?? undefined,
  });
}
