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
    if (
      store.changeSession?.source.kind === "conflict" ||
      !store.changeSession ||
      store.changeSession.source.kind === "workingTree"
    ) {
      store.openChangeSession(source, meta, files, {
        mode: mode ?? store.changeBrowserMode,
        selectedPath: store.changeSession?.selectedPath,
      });
    } else {
      store.updateChangeSessionFiles(files, meta);
    }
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
  const source: ChangeSource = { kind: "workingTree" };

  if (
    !store.changeSession ||
    store.changeSession.source.kind === "workingTree" ||
    store.changeSession.source.kind === "conflict"
  ) {
    store.openChangeSession(source, meta, files, {
      mode: store.changeBrowserMode === "focus" ? "focus" : "embedded",
      selectedPath: store.changeSession?.selectedPath,
    });
  } else {
    // 正在看 commit/range 时不抢 session（Changes tab 会显式覆盖）
    store.openChangeSession(source, meta, files, { mode: "embedded" });
  }
}

/** 打开单 commit 变更浏览。 */
export async function openCommitSession(
  store: AppStore,
  commit: CommitItem,
  opts?: { mode?: "embedded" | "focus" },
) {
  const project = store.activeProject;
  if (!project) return;
  const files = await api.listCommitFiles(project.path, commit.hash, 0);
  const entries: ChangeFileEntry[] = files.map((f) => ({
    ...f,
    section: "changed" as const,
  }));
  store.openChangeSession(
    { kind: "commit", hash: commit.hash, parentIndex: 0 },
    {
      title: `${commit.shortHash} · ${commit.subject}`,
      subtitle: `${commit.author} · ${commit.relativeTime} · ${entries.length} files`,
    },
    entries,
    { mode: opts?.mode ?? "focus" },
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
  const payload = await api.listRangeFiles(project.path, base, head);
  const entries: ChangeFileEntry[] = payload.files.map((f) => ({
    ...f,
    section: "changed" as const,
  }));
  store.openChangeSession(
    { kind: "range", base, head },
    {
      title: opts?.title ?? `${base}...${head}`,
      subtitle: `${payload.commitCount} commits · ${entries.length} files`,
      commitCount: payload.commitCount,
    },
    entries,
    { mode: opts?.mode ?? "focus" },
  );
}
