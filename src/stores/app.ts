import { createRefreshScheduler } from "../utils/refreshScheduler";
import { defineStore, acceptHMRUpdate } from "pinia";
import { computed, ref } from "vue";
import { open } from "@tauri-apps/plugin-dialog";
import { createDiscreteApi } from "naive-ui";
import { api } from "../api/tauri";
import type {
  AppearanceSettings,
  AppSettings,
  BranchWatch,
  ChangeBrowserMode,
  ChangeFileEntry,
  ChangeSession,
  ChangeSessionMeta,
  ChangeSource,
  CommitItem,
  ConflictOverviewState,
  MainView,
  OpenWorkspace,
  OpError,
  ProjectRef,
  RecordOpErrorInput,
  WatchEvent,
  WatchRangeSummary,
} from "../types";
import { shortErrorLine } from "../utils/pushFailure";
import { applyAppearance } from "../theme/appearance";
import { capabilitiesFor } from "../utils/changeCapabilities";
import { watchTipKey, pruneNonLatestWatchEvents, latestWatchEventIds } from "../utils/branchWatch";
import { isUnderRoot, normalizePath } from "../utils/repoPath";
import { runWorkspaceFetch, type WorkspaceFetchItem } from "../utils/workspaceFetch";

const { message } = createDiscreteApi(["message"]);

const MAX_WATCH_EVENTS = 50;
const MAX_OP_ERRORS = 50;

function emptyAppearance(): AppearanceSettings {
  return {
    theme: "dark",
    colorScheme: "sky",
    uiFont: "source-sans",
    fontSize: 13,
  };
}

function emptySettings(): AppSettings {
  return {
    restoreSession: true,
    scanDepth: 1,
    diffMode: "unified",
    externalEditor: "",
    recentWorkspaces: [],
    openWorkspaces: [],
    defaultWorkspaceParent: "~/workspaces",
    lastWorkspaceParent: "",
    git: {
      pushDefault: "simple",
      pushTagsByDefault: false,
      allowForceWithLease: true,
      allowForce: false,
      fetchBeforePush: false,
    },
    ai: {
      provider: "openai_compatible",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "",
      model: "gpt-4.1-mini",
      format: "conventional",
      customTemplate: "{type}({scope}): {subject}\n\n{body}",
      language: "zh-CN",
      verbosity: "concise",
      maxDiffChars: 12000,
      timeoutSecs: 60,
      assistConflicts: true,
    },
    appearance: emptyAppearance(),
    favoriteBranches: {},
    compareBranches: {},
    watchedBaselines: [],
    watchTips: {},
    watchEvents: [],
    workspaceMeta: {},
    pinnedWorkspaces: [],
  };
}

export const useAppStore = defineStore("app", () => {
  const workspaces = ref<OpenWorkspace[]>([]);
  const activeWorkspaceId = ref<string | null>(null);
  const settings = ref<AppSettings>(emptySettings());
  const showSettings = ref(false);
  const settingsSection = ref("general");
  const booting = ref(true);
  const busy = ref(false);
  /** 蓝图管理页（可在无 Workspace 时打开）。 */
  const blueprintsPageOpen = ref(false);

  /** 统一变更浏览 session（commit / range / conflict；focus 时全屏）。 */
  const changeSession = ref<ChangeSession | null>(null);
  const changeBrowserMode = ref<ChangeBrowserMode>("embedded");

  /** 冲突概览弹层（变基/合并暂停地图）。 */
  const conflictOverview = ref<ConflictOverviewState | null>(null);
  /** 用户点了「稍后处理」后，避免刷新反复弹出。 */
  const conflictOverviewDeferred = ref(false);
  /** 进入冲突流程前的主视图，操作结束后还原。 */
  const conflictReturnView = ref<MainView | null>(null);

  /** Files 视图待打开的仓库相对路径（由 Changes 等跳转写入，FilesView 消费后清空）。 */
  const pendingFilesOpen = ref<{ path: string; line?: number } | null>(null);

  /** 添加项目弹窗：可预填源仓库与分支（从侧栏 / 分支占用跳转打开）。 */
  const addProjectShow = ref(false);
  const addWorktreePreset = ref<{
    sourcePath: string;
    branch?: string | null;
  } | null>(null);

  /**
   * 本地 refs 可能已变（fetch / pull / 更新远程跟踪等）时递增。
   * BranchesView 等订阅方据此重读分支列表，避免仍展示旧快照。
   */
  const refsRevision = ref(0);
  const projectFileRevisions = ref<Record<string, number>>({});
  function invalidateProjectFiles(paths: string[]) {
    for (const path of paths) projectFileRevisions.value[path] = (projectFileRevisions.value[path] ?? 0) + 1;
  }

  /** 工作区「获取全部」的进度。成功后清空；有失败时保留到用户关闭或再次获取。 */
  const workspaceFetch = ref<{
    workspaceId: string;
    running: boolean;
    items: WorkspaceFetchItem[];
  } | null>(null);

  /** 会话期内操作错误，关应用清空。 */
  const opErrors = ref<OpError[]>([]);

  function bumpRefsRevision() {
    refsRevision.value += 1;
  }

  function recordOpError(input: RecordOpErrorInput): OpError {
    const project = activeProject.value;
    const messageText = input.message.trim() || "操作失败";
    const entry: OpError = {
      id: crypto.randomUUID(),
      at: Date.now(),
      title: (input.title ?? "操作失败").trim() || "操作失败",
      message: messageText,
      detail: input.detail?.trim() || undefined,
      projectPath: input.projectPath ?? project?.path,
      projectName: input.projectName ?? project?.name,
      read: false,
    };
    opErrors.value = [entry, ...opErrors.value].slice(0, MAX_OP_ERRORS);
    return entry;
  }

  function markOpErrorsRead() {
    if (!opErrors.value.some((e) => !e.read)) return;
    opErrors.value = opErrors.value.map((e) => (e.read ? e : { ...e, read: true }));
  }

  function removeOpError(id: string) {
    const next = opErrors.value.filter((e) => e.id !== id);
    if (next.length === opErrors.value.length) return;
    opErrors.value = next;
  }

  function clearOpErrors() {
    if (!opErrors.value.length) return;
    opErrors.value = [];
  }

  const unreadOpErrorCount = computed(
    () => opErrors.value.filter((e) => !e.read).length,
  );

  function discreteError(content: string) {
    const text = content.trim() || "操作失败";
    recordOpError({ message: shortErrorLine(text), detail: text });
    message.error(text, { duration: 5000, closable: true });
  }

  const activeWorkspace = computed(
    () => workspaces.value.find((w) => w.id === activeWorkspaceId.value) ?? null,
  );

  const activeProject = computed<ProjectRef | null>(() => {
    const ws = activeWorkspace.value;
    if (!ws?.selectedProjectId) return null;
    return ws.projects.find((p) => p.id === ws.selectedProjectId) ?? null;
  });

  async function loadSettings() {
    const loaded = await api.getSettings();
    settings.value = {
      ...emptySettings(),
      ...loaded,
      git: { ...emptySettings().git, ...(loaded.git ?? {}) },
      ai: { ...emptySettings().ai, ...(loaded.ai ?? {}) },
      appearance: { ...emptyAppearance(), ...(loaded.appearance ?? {}) },
      favoriteBranches: { ...(loaded.favoriteBranches ?? {}) },
      compareBranches: { ...(loaded.compareBranches ?? {}) },
      watchedBaselines: [...(loaded.watchedBaselines ?? [])],
      watchTips: { ...(loaded.watchTips ?? {}) },
      watchEvents: [...(loaded.watchEvents ?? [])],
      workspaceMeta: { ...(loaded.workspaceMeta ?? {}) },
      pinnedWorkspaces: [...(loaded.pinnedWorkspaces ?? [])],
    };
    applyAppearance(settings.value.appearance);
  }

  /** 只采纳后端维护的字段，前端字段保持本地最新值。 */
  function adoptBackendOwned(saved: AppSettings) {
    settings.value = {
      ...settings.value,
      recentWorkspaces: saved.recentWorkspaces,
      openWorkspaces: saved.openWorkspaces,
      workspaceMeta: { ...(saved.workspaceMeta ?? {}) },
      pinnedWorkspaces: [...(saved.pinnedWorkspaces ?? [])],
      lastWorkspaceParent: saved.lastWorkspaceParent,
    };
  }

  async function persistSettings() {
    adoptBackendOwned(await api.saveSettings(settings.value));
  }

  async function persistOpenList() {
    const paths = workspaces.value.map((w) => w.rootPath);
    adoptBackendOwned(await api.setOpenWorkspaces(paths));
  }

  /** 关闭前记下最后使用时间与项目列表；失败不阻塞关闭。 */
  async function recordUsed(ws: OpenWorkspace) {
    try {
      adoptBackendOwned(
        await api.recordWorkspaceUsed(ws.rootPath, ws.name, ws.projects.map((p) => p.name)),
      );
    } catch {
      // ignore
    }
  }

  /**
   * 打开工作区。touch=false 用于启动恢复（不算一次「使用」）；
   * activate=false 在后台打开，不切换当前工作区。
   */
  async function openWorkspacePath(
    rootPath: string,
    opts?: { silent?: boolean; touch?: boolean; activate?: boolean },
  ) {
    const activate = opts?.activate ?? true;
    busy.value = true;
    try {
      const existing = workspaces.value.find((w) => w.rootPath === rootPath);
      if (existing) {
        if (activate) selectWorkspace(existing.id);
        return;
      }
      const scan = await api.scanWorkspace(rootPath, settings.value.scanDepth, opts?.touch ?? true);
      const openWs: OpenWorkspace = {
        ...scan,
        selectedProjectId: scan.projects[0]?.id ?? null,
        mainView: scan.projects.length ? "changes" : "overview",
        previewPath: null,
        previewTitle: null,
        previewContent: null,
      };
      workspaces.value.push(openWs);
      if (activate || !activeWorkspaceId.value) selectWorkspace(openWs.id);
      await persistOpenList();
      await loadSettings();
    } catch (e) {
      if (!opts?.silent) {
        discreteError(`无法打开 Workspace：${String(e)}`);
        return;
      }
      throw e;
    } finally {
      busy.value = false;
    }
  }

  /**
   * 打开（或切到）工作区并选中其中一个项目。未打开的工作区只知道项目名，
   * 打开后按 id 优先、再按名称查找；找不到时停在工作区默认视图。
   * 返回是否选中了项目。
   */
  async function openWorkspaceProject(
    rootPath: string,
    project: { id: string | null; name: string },
    opts?: { activate?: boolean },
  ): Promise<boolean> {
    const activate = opts?.activate ?? true;
    await openWorkspacePath(rootPath, { activate });
    const ws = workspaces.value.find((w) => w.rootPath === rootPath);
    if (!ws) return false;
    const target =
      (project.id && ws.projects.find((p) => p.id === project.id)) ||
      ws.projects.find((p) => p.name === project.name);
    if (!target) return false;
    if (activate && activeWorkspaceId.value === ws.id) selectProject(target.id);
    else {
      // 后台工作区：只改它自己的选中项，不碰当前变更会话
      ws.selectedProjectId = target.id;
      ws.previewPath = null;
      ws.previewContent = null;
      if (!["changes", "branches", "files", "commands", "reflog", "stats"].includes(ws.mainView)) {
        ws.mainView = "changes";
      }
    }
    return true;
  }

  async function pickAndOpenWorkspace() {
    const selected = await open({ directory: true, multiple: false });
    if (!selected || Array.isArray(selected)) return;
    await openWorkspacePath(selected);
  }

  /** 在父目录下创建空 Workspace 并打开；成功后刷新 settings（含 lastWorkspaceParent）。 */
  async function createAndOpenWorkspace(parentDir: string, name: string) {
    const root = await api.createWorkspace(parentDir, name);
    await loadSettings();
    await openWorkspacePath(root);
    return root;
  }

  async function closeWorkspace(id: string) {
    const idx = workspaces.value.findIndex((w) => w.id === id);
    if (idx < 0) return;
    const [closed] = workspaces.value.splice(idx, 1);
    if (activeWorkspaceId.value === id) {
      closeChangeSession();
      activeWorkspaceId.value = workspaces.value[Math.max(0, idx - 1)]?.id ?? null;
    }
    await persistOpenList();
    await recordUsed(closed);
  }

  /** 关闭除 keepId 外的所有工作区标签（仍保留在最近列表里）。 */
  async function closeOtherWorkspaces(keepId: string) {
    if (!workspaces.value.some((w) => w.id === keepId)) return;
    if (activeWorkspaceId.value !== keepId) closeChangeSession();
    const closed = workspaces.value.filter((w) => w.id !== keepId);
    workspaces.value = workspaces.value.filter((w) => w.id === keepId);
    activeWorkspaceId.value = keepId;
    await persistOpenList();
    for (const ws of closed) await recordUsed(ws);
  }

  /** 本会话内补扫失败的路径，不再重试。 */
  const metaBackfillFailed = new Set<string>();
  let metaBackfillRunning = false;

  /** 给缺元数据的工作区补齐项目名；已有元数据或本会话失败过的路径跳过。 */
  async function backfillWorkspaceMeta(paths: string[]) {
    const meta = settings.value.workspaceMeta ?? {};
    const todo = paths.filter((p) => !meta[p] && !metaBackfillFailed.has(p));
    if (!todo.length || metaBackfillRunning) return;
    metaBackfillRunning = true;
    try {
      const res = await api.backfillWorkspaceMeta(todo);
      adoptBackendOwned(res.settings);
      for (const p of res.failed) metaBackfillFailed.add(p);
    } catch {
      for (const p of todo) metaBackfillFailed.add(p);
    } finally {
      metaBackfillRunning = false;
    }
  }

  async function pinWorkspace(path: string, pinned: boolean) {
    adoptBackendOwned(await api.pinWorkspace(path, pinned));
  }

  async function forgetRecentWorkspace(path: string) {
    adoptBackendOwned(await api.forgetRecentWorkspace(path));
  }

  function selectWorkspace(id: string) {
    if (activeWorkspaceId.value === id) return;
    // 变更会话绑定当前仓库路径；切换 workspace 后旧选中文件无效
    closeChangeSession();
    activeWorkspaceId.value = id;
  }

  function selectProject(projectId: string) {
    const ws = activeWorkspace.value;
    if (!ws) return;
    blueprintsPageOpen.value = false;
    const switched = ws.selectedProjectId !== projectId;
    ws.selectedProjectId = projectId;
    ws.previewPath = null;
    ws.previewContent = null;
    // 项目间保留当前工作视图；非项目页面进入项目时默认打开变更。
    if (switched) {
      if (!["changes", "branches", "files", "commands", "reflog", "stats"].includes(ws.mainView)) {
        ws.mainView = "changes";
      }
      closeChangeSession();
    } else if (
      ws.mainView === "overview" ||
      ws.mainView === "blueprints" ||
      ws.mainView === "file-preview"
    ) {
      ws.mainView = "changes";
    }
  }

  function openChangeSession(
    source: ChangeSource,
    meta: ChangeSessionMeta,
    files: ChangeFileEntry[] = [],
    opts?: {
      mode?: ChangeBrowserMode;
      selectedPath?: string | null;
      selectedStaged?: boolean | null;
      ignoreWhitespace?: boolean;
      rangeCommits?: CommitItem[];
      commitQueue?: CommitItem[];
      commitQueueIndex?: number;
      returnToRange?: ChangeSession["returnToRange"];
    },
  ) {
    const selected = resolveChangeSelection(
      files,
      opts?.selectedPath,
      opts?.selectedStaged,
    );
    const prevRev = changeSession.value?.revision ?? 0;
    changeSession.value = {
      source,
      meta,
      files,
      revision: prevRev + 1,
      selectedPath: selected?.path ?? null,
      selectedStaged: selected?.staged ?? null,
      pathFilter: "",
      ignoreWhitespace: opts?.ignoreWhitespace ?? false,
      rangeCommits: opts?.rangeCommits ?? [],
      commitQueue: opts?.commitQueue ?? [],
      commitQueueIndex: opts?.commitQueueIndex ?? 0,
      returnToRange: opts?.returnToRange ?? null,
    };
    changeBrowserMode.value = opts?.mode ?? "embedded";
  }

  function patchChangeSession(patch: Partial<ChangeSession>) {
    const s = changeSession.value;
    if (!s) return;
    Object.assign(s, patch);
  }

  function updateChangeSessionFiles(
    files: ChangeFileEntry[],
    meta?: Partial<ChangeSessionMeta>,
  ) {
    const s = changeSession.value;
    if (!s) return;
    s.files = files;
    s.revision += 1;
    if (meta) s.meta = { ...s.meta, ...meta };
    const selected = resolveChangeSelection(files, s.selectedPath, s.selectedStaged);
    s.selectedPath = selected?.path ?? null;
    s.selectedStaged = selected?.staged ?? null;
  }

  function selectChangeFile(path: string | null, staged: boolean | null = null) {
    const s = changeSession.value;
    if (!s) return;
    s.selectedPath = path;
    s.selectedStaged = staged;
  }

  function setChangePathFilter(q: string) {
    const s = changeSession.value;
    if (!s) return;
    s.pathFilter = q;
  }

  function setChangeBrowserMode(mode: ChangeBrowserMode) {
    if (!changeSession.value && mode === "focus") return;
    changeBrowserMode.value = mode;
  }

  function toggleChangeBrowserFocus() {
    if (!changeSession.value) return;
    changeBrowserMode.value =
      changeBrowserMode.value === "focus" ? "embedded" : "focus";
  }

  function closeChangeSession() {
    changeSession.value = null;
    changeBrowserMode.value = "embedded";
  }

  function openConflictOverview(state: ConflictOverviewState) {
    conflictOverview.value = state;
    conflictOverviewDeferred.value = false;
  }

  function closeConflictOverview(opts?: { defer?: boolean }) {
    conflictOverview.value = null;
    if (opts?.defer) conflictOverviewDeferred.value = true;
  }

  function clearConflictOverviewDeferred() {
    conflictOverviewDeferred.value = false;
  }

  /** 记录进入冲突流程前的主视图（同一次操作只记一次）。 */
  function rememberConflictReturnView() {
    if (conflictReturnView.value) return;
    const ws = activeWorkspace.value;
    if (ws) conflictReturnView.value = ws.mainView;
  }

  /** 操作结束或中止后，回到进入冲突前的项目视图。 */
  function restoreConflictReturnView() {
    const view = conflictReturnView.value;
    conflictReturnView.value = null;
    if (!view) return;
    if (view === "file-preview" || view === "blueprints") {
      setMainView("branches");
      return;
    }
    setMainView(view);
  }

  const changeCapabilities = computed(() => {
    const s = changeSession.value;
    if (!s) return null;
    return capabilitiesFor(s.source);
  });

  function setMainView(view: MainView) {
    const ws = activeWorkspace.value;
    if (!ws) return;
    // 兼容旧会话里可能残留的 history
    ws.mainView = (view as string) === "history" ? "branches" : view;
  }

  /** 切换到 Files 并打开仓库内相对路径对应的当前工作区文件。 */
  function openInFilesView(relPath: string, opts?: { line?: number }) {
    const ws = activeWorkspace.value;
    if (!ws || !relPath) return;
    pendingFilesOpen.value = { path: relPath, line: opts?.line };
    setMainView("files");
  }

  function clearPendingFilesOpen() {
    pendingFilesOpen.value = null;
  }

  async function openWorkspaceFile(filePath: string, title: string, isDir?: boolean) {
    const ws = activeWorkspace.value;
    if (!ws) return;
    // 目录由侧栏懒展开，不走文件预览
    if (isDir) return;
    try {
      const read = await api.readFile(ws.rootPath, relativeTo(ws.rootPath, filePath));
      ws.selectedProjectId = null;
      ws.mainView = "file-preview";
      ws.previewPath = filePath;
      ws.previewTitle = title;
      ws.previewContent = read.truncated
        ? `${read.content}\n\n…（已截断，文件过大）`
        : read.content;
    } catch (e) {
      // binary or unreadable
      ws.selectedProjectId = null;
      ws.mainView = "file-preview";
      ws.previewPath = filePath;
      ws.previewTitle = title;
      ws.previewContent = `（无法预览：${e}）`;
    }
  }

  function showOverview() {
    const ws = activeWorkspace.value;
    if (!ws) return;
    blueprintsPageOpen.value = false;
    ws.selectedProjectId = null;
    ws.mainView = "overview";
  }

  function openBlueprintsPage() {
    blueprintsPageOpen.value = true;
    const ws = activeWorkspace.value;
    if (ws) {
      ws.selectedProjectId = null;
      ws.mainView = "blueprints";
    }
  }

  function closeBlueprintsPage() {
    blueprintsPageOpen.value = false;
    const ws = activeWorkspace.value;
    if (ws && ws.mainView === "blueprints") {
      ws.mainView = ws.projects.length ? "changes" : "overview";
      if (ws.projects.length && !ws.selectedProjectId) {
        ws.selectedProjectId = ws.projects[0]?.id ?? null;
      }
    }
  }

  const scheduleProjectRefresh = createRefreshScheduler(api.refreshProject);

  /** All refresh sources share request ordering and bounded concurrency. */
  async function refreshProject(path: string) {
    const ws = activeWorkspace.value;
    const project = ws?.projects.find(p => p.path === path);
    if (!ws || !project) return;
    await scheduleProjectRefresh(path, updated => {
      const current = ws.projects.find(p => p.id === project.id && p.path === path);
      if (!current) return;
      if (updated.summary.error) {
        current.summary = { ...current.summary, error: updated.summary.error };
      } else {
        // 后端每次都生成新 id；先换掉再合并，避免 current.id 短暂变成新值，
        // 让依赖 activeProject 的同步 watch 误以为切换了项目。
        Object.assign(current, { ...updated, id: current.id });
      }
    }, error => {
      const current = ws.projects.find(p => p.id === project.id && p.path === path);
      if (current) current.summary = { ...current.summary, error: String(error) };
    });
  }

  async function refreshActiveProject() {
    const project = activeProject.value;
    if (!project) return;
    await refreshProject(project.path);
  }

  /** 轻量重扫当前 Workspace 根层文件列表（不跑 git status）。 */
  async function refreshWorkspaceFiles() {
    const ws = activeWorkspace.value;
    if (!ws) return;
    // 单项目模式下根即项目，工作区文件区保持为空
    if (ws.kind !== "workspace") {
      ws.workspaceFiles = [];
      return;
    }
    const excludePaths = ws.projects.map((p) => p.path);
    ws.workspaceFiles = await api.listWorkspaceEntries(ws.rootPath, null, excludePaths);
  }

  async function refreshProjectSummaries(paths?: string[]) {
    const projects = activeWorkspace.value?.projects ?? [];
    await Promise.all(projects.filter(p => !paths || paths.includes(p.path)).map(p => refreshProject(p.path)));
  }

  async function refreshAllProjects() {
    const ws = activeWorkspace.value;
    await refreshProjectSummaries();
    if (activeWorkspace.value !== ws) return;
    try { await refreshWorkspaceFiles(); } catch { /* Independent of Git status. */ }
  }

  /**
   * 获取当前工作区全部项目的远程更新。
   * 同一仓库只 fetch 一次，最多 4 路并行，并按项目更新进度。不改工作区文件。
   */
  async function fetchWorkspaceRemotes() {
    const ws = activeWorkspace.value;
    if (!ws || workspaceFetch.value?.running || !ws.projects.length) return;
    const workspaceId = ws.id;
    const targets = ws.projects.map((project) => ({
      id: project.id,
      name: project.name,
      path: project.path,
      repoKey: project.repoKey || project.path,
    }));
    workspaceFetch.value = {
      workspaceId,
      running: true,
      items: targets.map((project) => ({ ...project, status: "pending" })),
    };
    try {
      const items = await runWorkspaceFetch(
        targets,
        (path) => api.fetch(path),
        (next) => {
          if (workspaceFetch.value?.workspaceId !== workspaceId) return;
          workspaceFetch.value = { workspaceId, running: true, items: next };
        },
        {
          onGroupSettled: async (group) => {
            if (activeWorkspace.value?.id !== workspaceId) return;
            await Promise.all(group.map((project) => refreshProject(project.path).catch(() => undefined)));
          },
        },
      );
      const failed = items.filter((item) => item.status === "failed");
      if (activeWorkspace.value?.id === workspaceId) bumpRefsRevision();
      if (workspaceFetch.value?.workspaceId === workspaceId) {
        workspaceFetch.value = failed.length
          ? { workspaceId, running: false, items }
          : null;
      }
      if (!failed.length) {
        message.success(`已获取 ${items.length} 个项目的远程更新`);
      } else if (failed.length === items.length) {
        message.error(failed[0]?.error || "获取远程更新失败", { duration: 5000, closable: true });
      } else {
        message.warning(`已获取 ${items.length - failed.length} 个项目，${failed.length} 个失败`);
      }
    } finally {
      if (workspaceFetch.value?.workspaceId === workspaceId && workspaceFetch.value.running) {
        workspaceFetch.value = { ...workspaceFetch.value, running: false };
      }
    }
  }

  function dismissWorkspaceFetch() {
    if (workspaceFetch.value?.running) return;
    workspaceFetch.value = null;
  }

  /** 重新扫描当前 Workspace，保留已选项目（按路径对齐 id）。 */
  async function rescanActiveWorkspace() {
    const ws = activeWorkspace.value;
    if (!ws) return;
    const scan = await api.scanWorkspace(ws.rootPath, settings.value.scanDepth, false);
    const prevByPath = new Map(ws.projects.map((p) => [normalizePath(p.path), p.id]));
    const selectedPath = ws.projects.find((p) => p.id === ws.selectedProjectId)?.path;

    ws.name = scan.name;
    ws.kind = scan.kind;
    ws.isGitRoot = scan.isGitRoot;
    ws.workspaceFiles = scan.workspaceFiles;
    ws.projects = scan.projects.map((p) => ({
      ...p,
      id: prevByPath.get(normalizePath(p.path)) ?? p.id,
    }));

    if (selectedPath) {
      const still = ws.projects.find((p) => normalizePath(p.path) === normalizePath(selectedPath));
      ws.selectedProjectId = still?.id ?? ws.projects[0]?.id ?? null;
    } else if (!ws.projects.some((p) => p.id === ws.selectedProjectId)) {
      ws.selectedProjectId = ws.projects[0]?.id ?? null;
    }
  }

  /** 将项目并入当前 Workspace 列表并选中（按路径去重）。 */
  function upsertProject(project: ProjectRef) {
    const ws = activeWorkspace.value;
    if (!ws) return;
    const key = normalizePath(project.path);
    const idx = ws.projects.findIndex((p) => normalizePath(p.path) === key);
    if (idx >= 0) {
      const id = ws.projects[idx].id;
      ws.projects[idx] = { ...project, id };
      ws.selectedProjectId = id;
    } else {
      ws.projects.push(project);
      ws.selectedProjectId = project.id;
    }
    ws.mainView = "changes";
    ws.previewPath = null;
    ws.previewContent = null;
    // 从 workspace files 中去掉已成为项目的目录
    ws.workspaceFiles = ws.workspaceFiles.filter((f) => normalizePath(f.path) !== key);
  }

  async function addWorktreeToWorkspace(args: {
    sourcePath: string;
    folderName: string;
    branch?: string | null;
    branchIsRemote?: boolean;
    newBranch?: string | null;
    startPoint?: string | null;
  }) {
    const ws = activeWorkspace.value;
    if (!ws) throw new Error("请先打开 Workspace");
    busy.value = true;
    try {
      const project = await api.addWorktreeProject({
        workspaceRoot: ws.rootPath,
        ...args,
      });
      await rescanActiveWorkspace();
      const key = normalizePath(project.path);
      const found = workspaces.value
        .find((w) => w.id === ws.id)
        ?.projects.find((p) => normalizePath(p.path) === key);
      if (found) {
        selectProject(found.id);
      } else {
        upsertProject(project);
      }
      message.success(`已添加项目 ${found?.name ?? project.name}`);
    } finally {
      busy.value = false;
    }
  }

  async function linkExistingProject(path: string) {
    const ws = activeWorkspace.value;
    if (!ws) throw new Error("请先打开 Workspace");
    busy.value = true;
    try {
      const project = await api.linkProject(path);
      const underRoot = normalizePath(project.path).startsWith(
        normalizePath(ws.rootPath).replace(/\/$/, "") + "/",
      ) || normalizePath(project.path) === normalizePath(ws.rootPath);

      if (underRoot) {
        await rescanActiveWorkspace();
        const found = activeWorkspace.value?.projects.find(
          (p) => normalizePath(p.path) === normalizePath(project.path),
        );
        if (found) {
          selectProject(found.id);
        } else {
          upsertProject(project);
        }
      } else {
        upsertProject(project);
      }
      message.success(`已添加项目 ${project.name}`);
    } finally {
      busy.value = false;
    }
  }

  function openAddProject(preset?: { sourcePath: string; branch?: string | null } | null) {
    addWorktreePreset.value = preset ?? null;
    addProjectShow.value = true;
  }

  function closeAddProject() {
    addProjectShow.value = false;
    addWorktreePreset.value = null;
  }

  function findProjectByPath(path: string): ProjectRef | undefined {
    const key = normalizePath(path);
    return activeWorkspace.value?.projects.find((p) => normalizePath(p.path) === key);
  }

  async function openOrLinkWorktree(path: string) {
    const existing = findProjectByPath(path);
    if (existing) {
      selectProject(existing.id);
      return;
    }
    await linkExistingProject(path);
  }

  function unlinkProject(projectId: string) {
    const ws = activeWorkspace.value;
    if (!ws) return;
    const p = ws.projects.find((x) => x.id === projectId);
    if (!p) return;
    if (isUnderRoot(ws.rootPath, p.path)) {
      message.warning("位于 Workspace 内的项目请删除 worktree，而不是摘挂");
      return;
    }
    ws.projects = ws.projects.filter((x) => x.id !== projectId);
    if (ws.selectedProjectId === projectId) {
      ws.selectedProjectId = ws.projects[0]?.id ?? null;
    }
    message.success(`已从 Workspace 摘下 ${p.name}`);
  }

  async function rescanKeepingLinked(removedPath?: string | null) {
    const ws = activeWorkspace.value;
    if (!ws) return;
    const removed = removedPath ? normalizePath(removedPath) : null;
    const extras = ws.projects.filter(
      (p) => !isUnderRoot(ws.rootPath, p.path) && normalizePath(p.path) !== removed,
    );
    const removedProject = removed
      ? ws.projects.find((p) => normalizePath(p.path) === removed)
      : undefined;
    const preferRepoKey = removedProject?.repoKey;
    const wasSelectedRemoved =
      !!removedProject && ws.selectedProjectId === removedProject.id;

    await rescanActiveWorkspace();

    const w = activeWorkspace.value;
    if (!w) return;
    for (const extra of extras) {
      try {
        const updated = await api.refreshProject(extra.path);
        const key = normalizePath(updated.path);
        if (!w.projects.some((p) => normalizePath(p.path) === key)) {
          w.projects.push({ ...updated, id: extra.id });
        }
      } catch {
        // 目录已不存在
      }
    }

    if (wasSelectedRemoved) {
      const sibling =
        w.projects.find((p) => p.repoKey === preferRepoKey && !p.isWorktree) ??
        w.projects.find((p) => p.repoKey === preferRepoKey) ??
        w.projects[0];
      w.selectedProjectId = sibling?.id ?? null;
    }
  }

  async function removeWorktreeFromRepo(sourcePath: string, targetPath: string, force: boolean) {
    busy.value = true;
    try {
      await api.removeWorktree(sourcePath, targetPath, force);
      await rescanKeepingLinked(targetPath);
      message.success("已删除 worktree");
    } finally {
      busy.value = false;
    }
  }

  async function pruneRepoWorktrees(sourcePath: string) {
    busy.value = true;
    try {
      const msg = await api.pruneWorktrees(sourcePath);
      await rescanKeepingLinked();
      message.success(msg);
    } finally {
      busy.value = false;
    }
  }

  async function bootstrap() {
    try {
      await loadSettings();
      if (settings.value.restoreSession && settings.value.openWorkspaces.length) {
        for (const p of [...settings.value.openWorkspaces]) {
          try {
            await openWorkspacePath(p, { silent: true, touch: false });
          } catch {
            // skip missing paths
          }
        }
      }
    } finally {
      booting.value = false;
    }
  }

  function openSettings(section = "general") {
    settingsSection.value = section;
    showSettings.value = true;
  }

  function closeSettings() {
    showSettings.value = false;
  }

  function isBranchFavorite(repoKey: string, name: string): boolean {
    return (settings.value.favoriteBranches[repoKey] ?? []).includes(name);
  }

  async function toggleBranchFavorite(repoKey: string, name: string) {
    const prev = settings.value.favoriteBranches[repoKey] ?? [];
    const next = prev.includes(name)
      ? prev.filter((n) => n !== name)
      : [...prev, name];
    const map = { ...settings.value.favoriteBranches };
    if (next.length) map[repoKey] = next;
    else delete map[repoKey];
    settings.value.favoriteBranches = map;
    await persistSettings();
  }

  /** 本地分支重命名后，同步收藏与对比列表中的分支名。 */
  async function renameBranchRefs(repoKey: string, oldName: string, newName: string) {
    if (!oldName || !newName || oldName === newName) return;
    let changed = false;

    const favPrev = settings.value.favoriteBranches[repoKey] ?? [];
    if (favPrev.includes(oldName)) {
      const favNext = [...new Set(favPrev.map((n) => (n === oldName ? newName : n)))];
      const favMap = { ...settings.value.favoriteBranches };
      favMap[repoKey] = favNext;
      settings.value.favoriteBranches = favMap;
      changed = true;
    }

    const cmpPrev = settings.value.compareBranches[repoKey] ?? [];
    if (cmpPrev.includes(oldName)) {
      const cmpNext = [...new Set(cmpPrev.map((n) => (n === oldName ? newName : n)))].slice(0, 5);
      const cmpMap = { ...settings.value.compareBranches };
      if (cmpNext.length) cmpMap[repoKey] = cmpNext;
      else delete cmpMap[repoKey];
      settings.value.compareBranches = cmpMap;
      changed = true;
    }

    if (changed) await persistSettings();
  }

  /** 本地分支删除后，从收藏与对比列表中移除该分支名。 */
  async function removeBranchRefs(repoKey: string, name: string) {
    if (!name) return;
    let changed = false;

    const favPrev = settings.value.favoriteBranches[repoKey] ?? [];
    if (favPrev.includes(name)) {
      const favNext = favPrev.filter((n) => n !== name);
      const favMap = { ...settings.value.favoriteBranches };
      if (favNext.length) favMap[repoKey] = favNext;
      else delete favMap[repoKey];
      settings.value.favoriteBranches = favMap;
      changed = true;
    }

    const cmpPrev = settings.value.compareBranches[repoKey] ?? [];
    if (cmpPrev.includes(name)) {
      const cmpNext = cmpPrev.filter((n) => n !== name);
      const cmpMap = { ...settings.value.compareBranches };
      if (cmpNext.length) cmpMap[repoKey] = cmpNext;
      else delete cmpMap[repoKey];
      settings.value.compareBranches = cmpMap;
      changed = true;
    }

    if (changed) await persistSettings();
  }

  function getCompareBranches(repoKey: string): string[] {
    return settings.value.compareBranches[repoKey] ?? [];
  }

  /** 设置当前仓库的对比分支列表（最多 5 个），并持久化。 */
  async function setCompareBranches(repoKey: string, names: string[]) {
    const cleaned = [...new Set(names.map((n) => n.trim()).filter(Boolean))].slice(0, 5);
    const map = { ...settings.value.compareBranches };
    if (cleaned.length) map[repoKey] = cleaned;
    else delete map[repoKey];
    settings.value.compareBranches = map;
    await persistSettings();
  }

  const unreadWatchCount = computed(
    () => settings.value.watchEvents.filter((e) => !e.read).length,
  );

  /** 已打开 workspace 中的全部项目（扁平）。 */
  function allOpenProjects(): ProjectRef[] {
    return workspaces.value.flatMap((w) => w.projects);
  }

  function findProjectsByRemoteKey(remoteKey: string): ProjectRef[] {
    return allOpenProjects().filter((p) => p.remoteKey === remoteKey);
  }

  /** 订阅远程基线；首次写入 tip 种子（不发通知）。 */
  async function addBaselineWatch(watch: Omit<BranchWatch, "createdAt"> & { createdAt?: number }) {
    const branch = watch.branch.trim();
    const remoteKey = watch.remoteKey.trim();
    if (!branch || !remoteKey) return;
    const exists = settings.value.watchedBaselines.some(
      (w) => w.remoteKey === remoteKey && w.branch === branch,
    );
    if (exists) return;
    const entry: BranchWatch = {
      remoteKey,
      remoteName: watch.remoteName.trim() || "origin",
      branch,
      label: watch.label.trim() || remoteKey,
      createdAt: watch.createdAt ?? Date.now(),
    };
    settings.value.watchedBaselines = [...settings.value.watchedBaselines, entry];
    await persistSettings();
  }

  async function removeBaselineWatch(remoteKey: string, branch: string) {
    settings.value.watchedBaselines = settings.value.watchedBaselines.filter(
      (w) => !(w.remoteKey === remoteKey && w.branch === branch),
    );
    const tipKey = watchTipKey(remoteKey, branch);
    if (settings.value.watchTips[tipKey] != null) {
      const tips = { ...settings.value.watchTips };
      delete tips[tipKey];
      settings.value.watchTips = tips;
    }
    await persistSettings();
  }

  function isBaselineWatched(remoteKey: string, branch: string): boolean {
    return settings.value.watchedBaselines.some(
      (w) => w.remoteKey === remoteKey && w.branch === branch,
    );
  }

  /** 记录 tip；若相对上次 tip 变化则追加通知。首次仅种子。返回新事件数。 */
  async function applyProbedTips(
    remoteKey: string,
    label: string,
    tips: Record<string, string>,
    enrichments?: Record<string, WatchRangeSummary>,
  ): Promise<number> {
    let added = 0;
    let tipsChanged = false;
    const nextTips = { ...settings.value.watchTips };
    let nextEvents = [...settings.value.watchEvents];
    const now = Date.now();

    for (const [branch, newTip] of Object.entries(tips)) {
      if (!newTip) continue;
      const key = watchTipKey(remoteKey, branch);
      const oldTip = nextTips[key];
      if (oldTip !== newTip) {
        nextTips[key] = newTip;
        tipsChanged = true;
      }
      if (!oldTip || oldTip === newTip) continue;
      const dup = nextEvents.some(
        (e) =>
          !e.read &&
          e.remoteKey === remoteKey &&
          e.branch === branch &&
          e.newTip === newTip,
      );
      if (dup) continue;
      const enrich = enrichments?.[branch];
      // 保留同分支历史未读；仅用户点「已读过时」时才清理非最新
      const ev: WatchEvent = {
        id: `${remoteKey}:${branch}:${newTip}:${now}`,
        remoteKey,
        label,
        branch,
        oldTip,
        newTip,
        detectedAt: now,
        read: false,
        commitCount: enrich?.commitCount ?? 0,
        authors: enrich?.authors ?? [],
        commits: enrich?.commits ?? [],
      };
      nextEvents.unshift(ev);
      added += 1;
    }

    if (!tipsChanged && added === 0) return 0;

    if (added > 0) {
      nextEvents = nextEvents.slice(0, MAX_WATCH_EVENTS);
      settings.value.watchEvents = nextEvents;
    }
    if (tipsChanged) {
      settings.value.watchTips = nextTips;
    }
    await persistSettings();
    return added;
  }

  /**
   * 已读：最新一条仅标记保留；历史条目移除。
   */
  async function markWatchEventRead(id: string) {
    const latestIds = latestWatchEventIds(settings.value.watchEvents);
    if (latestIds.has(id)) {
      let changed = false;
      const next = settings.value.watchEvents.map((e) => {
        if (e.id !== id || e.read) return e;
        changed = true;
        return { ...e, read: true };
      });
      if (!changed) return;
      settings.value.watchEvents = next;
    } else {
      const next = settings.value.watchEvents.filter((e) => e.id !== id);
      if (next.length === settings.value.watchEvents.length) return;
      settings.value.watchEvents = next;
    }
    await persistSettings();
  }

  /**
   * 清理过时：去掉该远程非最新通知，并将保留的最新条目标记已读。
   */
  async function markRemoteWatchEventsRead(remoteKey: string) {
    const pruned = pruneNonLatestWatchEvents(settings.value.watchEvents, remoteKey);
    const next = pruned.map((e) =>
      e.remoteKey === remoteKey ? { ...e, read: true } : e,
    );
    settings.value.watchEvents = next;
    await persistSettings();
  }

  /** 全局清理过时：每分支只留最新并标已读。 */
  async function markAllWatchEventsRead() {
    const pruned = pruneNonLatestWatchEvents(settings.value.watchEvents);
    const next = pruned.map((e) => ({ ...e, read: true }));
    settings.value.watchEvents = next;
    await persistSettings();
  }

  /** 清掉「已读且非最新」的历史；最新已读予以保留。 */
  async function pruneReadWatchEvents() {
    const latestIds = latestWatchEventIds(settings.value.watchEvents);
    const next = settings.value.watchEvents.filter(
      (e) => !e.read || latestIds.has(e.id),
    );
    if (next.length === settings.value.watchEvents.length) return;
    settings.value.watchEvents = next;
    await persistSettings();
  }

  /** 为缺少作者摘要的已有通知补全 git log 信息。 */
  async function patchWatchEventSummary(id: string, summary: WatchRangeSummary) {
    const next = settings.value.watchEvents.map((e) => {
      if (e.id !== id) return e;
      return {
        ...e,
        commitCount: summary.commitCount || e.commitCount || 0,
        authors: summary.authors.length ? summary.authors : e.authors ?? [],
        commits: summary.commits.length ? summary.commits : e.commits ?? [],
      };
    });
    settings.value.watchEvents = next;
    await persistSettings();
  }

  /** 缺少作者/提交摘要的通知。 */
  function sparseWatchEvents(): WatchEvent[] {
    return settings.value.watchEvents.filter(
      (e) => !(e.authors?.length) && !(e.commits?.length),
    );
  }

  /** 将当前 Workspace 的项目保存为蓝图。 */
  async function saveActiveAsBlueprint(name: string) {
    const ws = activeWorkspace.value;
    if (!ws) throw new Error("请先打开 Workspace");
    if (!ws.projects.length) throw new Error("当前 Workspace 没有可保存的项目");
    const bp = await api.saveWorkspaceBlueprint(
      name,
      ws.projects.map((p) => ({
        name: p.name,
        path: p.path,
        repoKey: p.repoKey,
        branch: p.branch,
      })),
    );
    message.success(`已保存蓝图「${bp.name}」（${bp.members.length} 个项目）`);
    return bp;
  }

  /** 按蓝图规格批量创建 worktree，成功后打开目标 Workspace。 */
  async function instantiateBlueprintAndOpen(
    workspaceRoot: string,
    members: Parameters<typeof api.instantiateBlueprint>[1],
  ) {
    busy.value = true;
    try {
      const result = await api.instantiateBlueprint(workspaceRoot, members);
      const ok = result.created.length;
      const fail = result.errors.length;
      if (fail && ok) {
        message.warning(
          `已创建 ${ok} 个项目，${fail} 个失败：${result.errors
            .map((e) => `${e.folderName || "?"}: ${e.message}`)
            .join("；")}`,
        );
      } else if (fail && !ok) {
        discreteError(
          `全部失败：${result.errors.map((e) => `${e.folderName || "?"}: ${e.message}`).join("；")}`,
        );
        return result;
      } else {
        message.success(`已从蓝图创建 ${ok} 个项目`);
      }
      await openWorkspacePath(result.workspaceRoot);
      return result;
    } finally {
      busy.value = false;
    }
  }

  return {
    workspaces,
    activeWorkspaceId,
    activeWorkspace,
    activeProject,
    settings,
    showSettings,
    settingsSection,
    booting,
    busy,
    blueprintsPageOpen,
    changeSession,
    changeBrowserMode,
    changeCapabilities,
    conflictOverview,
    conflictOverviewDeferred,
    conflictReturnView,
    pendingFilesOpen,
    addProjectShow,
    addWorktreePreset,
    openAddProject,
    closeAddProject,
    loadSettings,
    persistSettings,
    openWorkspacePath,
    openWorkspaceProject,
    pickAndOpenWorkspace,
    createAndOpenWorkspace,
    closeWorkspace,
    closeOtherWorkspaces,
    pinWorkspace,
    forgetRecentWorkspace,
    backfillWorkspaceMeta,
    selectWorkspace,
    selectProject,
    openChangeSession,
    updateChangeSessionFiles,
    patchChangeSession,
    selectChangeFile,
    setChangePathFilter,
    setChangeBrowserMode,
    toggleChangeBrowserFocus,
    closeChangeSession,
    openConflictOverview,
    closeConflictOverview,
    clearConflictOverviewDeferred,
    rememberConflictReturnView,
    restoreConflictReturnView,
    setMainView,
    openInFilesView,
    clearPendingFilesOpen,
    openWorkspaceFile,
    showOverview,
    openBlueprintsPage,
    closeBlueprintsPage,
    refreshProject,
    refreshActiveProject,
    refreshAllProjects,
    refreshProjectSummaries,
    refreshWorkspaceFiles,
    projectFileRevisions,
    invalidateProjectFiles,
    refsRevision,
    bumpRefsRevision,
    workspaceFetch,
    fetchWorkspaceRemotes,
    dismissWorkspaceFetch,
    rescanActiveWorkspace,
    upsertProject,
    addWorktreeToWorkspace,
    linkExistingProject,
    openOrLinkWorktree,
    unlinkProject,
    removeWorktreeFromRepo,
    pruneRepoWorktrees,
    saveActiveAsBlueprint,
    instantiateBlueprintAndOpen,
    bootstrap,
    openSettings,
    closeSettings,
    isBranchFavorite,
    toggleBranchFavorite,
    renameBranchRefs,
    removeBranchRefs,
    getCompareBranches,
    setCompareBranches,
    unreadWatchCount,
    allOpenProjects,
    findProjectsByRemoteKey,
    addBaselineWatch,
    removeBaselineWatch,
    isBaselineWatched,
    applyProbedTips,
    markWatchEventRead,
    markRemoteWatchEventsRead,
    markAllWatchEventsRead,
    pruneReadWatchEvents,
    patchWatchEventSummary,
    sparseWatchEvents,
    opErrors,
    unreadOpErrorCount,
    recordOpError,
    markOpErrorsRead,
    removeOpError,
    clearOpErrors,
  };
});

function relativeTo(root: string, full: string): string {
  const normRoot = root.replace(/\\/g, "/").replace(/\/$/, "");
  const normFull = full.replace(/\\/g, "/");
  if (normFull.startsWith(normRoot + "/")) {
    return normFull.slice(normRoot.length + 1);
  }
  return full;
}


/** 在文件列表中解析选中项；首选路径不存在时回退到首个文件。 */
function resolveChangeSelection(
  files: ChangeFileEntry[],
  preferredPath?: string | null,
  preferredStaged?: boolean | null,
): ChangeFileEntry | null {
  if (preferredPath) {
    const exact = files.find(
      (f) =>
        f.path === preferredPath &&
        (preferredStaged == null || f.staged === preferredStaged),
    );
    if (exact) return exact;
    const byPath = files.find((f) => f.path === preferredPath);
    if (byPath) return byPath;
  }
  return files.find((f) => !f.isDir) ?? files[0] ?? null;
}

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useAppStore, import.meta.hot));
}
