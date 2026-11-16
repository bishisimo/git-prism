<script setup lang="ts">
import { writeClipboard } from "../../utils/clipboard";
import ContextMenu from "../common/ContextMenu.vue";
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, watch, type Component } from "vue";
import {
  NButton,
  NDropdown,
  NIcon,
  NInput,
  NSpin,
  NSwitch,
} from "naive-ui";
import { useNotify } from "../../composables/useNotify";
import type { DropdownOption } from "naive-ui";
import {
  CopyOutline,
  OpenOutline,
  PencilOutline,
  SearchOutline,
  TimeOutline,
} from "@vicons/ionicons5";
import { openPath as openExternalPath } from "@tauri-apps/plugin-opener";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import type {
  BlamePayload,
  CommitItem,
  GrepHit,
  TreeNode,
  WorktreeFileFingerprint,
  WorktreeFileRead,
} from "../../types";
import { useDragWidth } from "../../composables/useDragWidth";
import { useAutoRefreshOnFocus } from "../../composables/useAutoRefreshOnFocus";
import { fuzzyFilter } from "../../utils/fuzzyPath";
import {
  fileStaleMessage,
  fingerprintOf,
  fingerprintsEqual,
  isFileStaleError,
} from "../../utils/worktreeFile";
import ProjectFileTree from "./ProjectFileTree.vue";
import FileHistoryPanel from "./FileHistoryPanel.vue";
import WorktreeCodeEditor from "./WorktreeCodeEditor.vue";

const FRESHNESS_POLL_MS = 2000;

/** 右键菜单项语义色：图标必用，高频操作可同时着色文案。 */
type MenuTone = "accent" | "info" | "ok" | "dim";

const MENU_TONE: Record<MenuTone, string> = {
  accent: "var(--accent)",
  info: "var(--info)",
  ok: "var(--ok)",
  dim: "var(--text-dim)",
};

function menuIcon(icon: Component, tone?: MenuTone) {
  return () =>
    h(
      NIcon,
      { size: 15, color: tone ? MENU_TONE[tone] : undefined },
      { default: () => h(icon) },
    );
}

function menuLabel(text: string, tone?: MenuTone) {
  if (!tone) return text;
  return () => h("span", { style: { color: MENU_TONE[tone] } }, text);
}

function menuItem(opts: {
  label: string;
  key: string;
  icon?: Component;
  tone?: MenuTone;
  colorLabel?: boolean;
  disabled?: boolean;
}): DropdownOption {
  return {
    key: opts.key,
    label: opts.colorLabel ? menuLabel(opts.label, opts.tone) : opts.label,
    icon: opts.icon ? menuIcon(opts.icon, opts.tone) : undefined,
    disabled: opts.disabled,
  };
}

const FILE_RESULT_LIMIT = 80;
const GREP_DEBOUNCE_MS = 220;

const store = useAppStore();
const message = useNotify();
const loading = ref(false);
const nodes = ref<TreeNode[]>([]);
const expanded = ref<Record<string, TreeNode[]>>({});
const preview = ref("");
const previewPath = ref<string | null>(null);
/** 当前预览内容对应的磁盘指纹；用于条件写与外部变更检测。 */
const previewFp = ref<WorktreeFileFingerprint | null>(null);
const previewTruncated = ref(false);
const editMode = ref(false);
const editDraft = ref("");
const editDirty = ref(false);
const editSaving = ref(false);
/** 本地有未保存改动且磁盘已被外部修改。 */
const externalStale = ref(false);
const blameOn = ref(false);
const blameLoading = ref(false);
const blamePayload = ref<BlamePayload | null>(null);
/** Bumps on each open/toggle so stale async results are ignored. */
let loadGen = 0;
/** Per-project relative path → blame payload (cleared on project switch). */
const blameCache = new Map<string, BlamePayload>();

const { width: treeWidth, onHandleDown: onTreeResize } = useDragWidth(280, {
  min: 200,
  max: 560,
});

const codeEditor = ref<{
  focus: () => void;
  scrollToLine: (line: number) => void;
  openSearch: () => void;
} | null>(null);

/** 行号拖选（1-based）；无选区时为 null。 */
const lineSelRange = ref<{ start: number; end: number } | null>(null);

const historyOpen = ref(false);
const historyLoading = ref(false);
const historyError = ref<string | null>(null);
const historyCommits = ref<CommitItem[]>([]);
const historyMode = ref<"file" | "selection">("file");
const historyLines = ref<{ start: number; end: number } | null>(null);
let historyGen = 0;

const menuShow = ref(false);
const menuX = ref(0);
const menuY = ref(0);
const menuNode = ref<TreeNode | null>(null);

const menuOptions = computed<DropdownOption[]>(() => {
  const node = menuNode.value;
  if (!node) return [];
  const opts: DropdownOption[] = [
    menuItem({
      label: "复制相对路径",
      key: "copy-rel",
      icon: CopyOutline,
      tone: "dim",
    }),
    menuItem({
      label: "复制绝对路径",
      key: "copy-abs",
      icon: CopyOutline,
      tone: "dim",
    }),
  ];
  if (node.isDir) {
    opts.unshift({ key: 'toggle-dir', label: expanded.value[node.path] ? '折叠目录' : '展开目录' });
  }
  if (!node.isDir) {
    opts.unshift({ key: 'open', label: '打开文件' }, { key: 'edit', label: '编辑文件' });
    opts.push({ type: "divider", key: "d-file" });
    opts.push(
      menuItem({
        label: "文件历史",
        key: "history",
        icon: TimeOutline,
        tone: "info",
        colorLabel: true,
      }),
    );
    opts.push(
      menuItem({
        label: "在外部编辑器打开",
        key: "external",
        icon: OpenOutline,
        tone: "accent",
        colorLabel: true,
      }),
    );
  }
  return opts;
});

/** 左侧全局搜索：文件名模糊 / 正文 grep。 */
type SearchMode = "file" | "content";
const searchMode = ref<SearchMode>("file");
const searchQuery = ref("");
const searchInput = ref<{ focus: () => void; blur?: () => void } | null>(null);
const caseSensitive = ref(false);
const useRegex = ref(false);

const projectFiles = ref<string[]>([]);
const filesLoading = ref(false);
const grepHits = ref<GrepHit[]>([]);
const grepTruncated = ref(false);
const grepLoading = ref(false);
let grepGen = 0;
let grepTimer: ReturnType<typeof setTimeout> | null = null;

const fileHits = computed(() => {
  const q = searchQuery.value.trim();
  if (searchMode.value !== "file" || !q) return [] as string[];
  return fuzzyFilter(q, projectFiles.value, FILE_RESULT_LIMIT);
});

const searchActive = computed(() => searchQuery.value.trim().length > 0);
const showFileResults = computed(() => searchMode.value === "file" && searchActive.value);
const showGrepResults = computed(() => searchMode.value === "content" && searchActive.value);

/** 打开文件后滚到的 1-based 行号。 */
const pendingJumpLine = ref<number | null>(null);

function bumpGen(): number {
  loadGen += 1;
  return loadGen;
}

function finishBlameLoad(gen: number) {
  if (gen === loadGen) blameLoading.value = false;
}

function fileName(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(0, i) : "";
}

async function ensureProjectFiles() {
  const project = store.activeProject;
  if (!project) return;
  if (projectFiles.value.length > 0 || filesLoading.value) return;
  filesLoading.value = true;
  try {
    projectFiles.value = await api.listProjectFiles(project.path);
  } catch (e) {
    message.warning(`文件列表不可用：${e}`);
    projectFiles.value = [];
  } finally {
    filesLoading.value = false;
  }
}

async function runGrep() {
  const project = store.activeProject;
  const q = searchQuery.value.trim();
  if (!project || searchMode.value !== "content") return;
  if (!q) {
    grepHits.value = [];
    grepTruncated.value = false;
    grepLoading.value = false;
    return;
  }
  const gen = ++grepGen;
  grepLoading.value = true;
  try {
    const payload = await api.grepContent(project.path, q, {
      caseSensitive: caseSensitive.value,
      useRegex: useRegex.value,
    });
    if (gen !== grepGen) return;
    grepHits.value = payload.hits;
    grepTruncated.value = payload.truncated;
  } catch (e) {
    if (gen !== grepGen) return;
    grepHits.value = [];
    grepTruncated.value = false;
    message.error(String(e));
  } finally {
    if (gen === grepGen) grepLoading.value = false;
  }
}

function scheduleGrep() {
  if (grepTimer) clearTimeout(grepTimer);
  grepTimer = setTimeout(() => {
    grepTimer = null;
    void runGrep();
  }, GREP_DEBOUNCE_MS);
}

async function focusGlobalSearch(mode: SearchMode, selectAll = true) {
  searchMode.value = mode;
  if (mode === "file") void ensureProjectFiles();
  await nextTick();
  const el = searchInput.value as unknown as {
    focus: () => void;
    inputElRef?: HTMLInputElement;
  } | null;
  el?.focus?.();
  if (selectAll) {
    const input = el?.inputElRef;
    input?.select?.();
  }
}

function clearSearch() {
  searchQuery.value = "";
  grepHits.value = [];
  grepTruncated.value = false;
  grepGen += 1;
  grepLoading.value = false;
}

async function loadRoot() {
  const project = store.activeProject;
  if (!project) return;
  bumpGen();
  blameLoading.value = false;
  loading.value = true;
  projectFiles.value = [];
  clearSearch();
  try {
    nodes.value = await api.listTree(project.path);
    expanded.value = {};
    preview.value = "";
    previewPath.value = null;
    blamePayload.value = null;
    blameCache.clear();
    pendingJumpLine.value = null;
    lineSelRange.value = null;
    closeHistory();
    void ensureProjectFiles();
  } catch (e) {
    message.error(String(e));
  } finally {
    loading.value = false;
    await consumePendingFilesOpen();
  }
}

/** 展开相对路径的各级父目录，便于在树中定位。 */
async function revealInTree(rel: string) {
  const project = store.activeProject;
  if (!project) return;
  const parts = rel.split("/").filter(Boolean);
  if (parts.length <= 1) return;
  let prefix = "";
  const next = { ...expanded.value };
  for (let i = 0; i < parts.length - 1; i++) {
    prefix = prefix ? `${prefix}/${parts[i]}` : parts[i]!;
    if (next[prefix]) continue;
    try {
      next[prefix] = await api.listTree(project.path, prefix);
    } catch {
      break;
    }
  }
  expanded.value = next;
}

async function consumePendingFilesOpen() {
  const pending = store.pendingFilesOpen;
  if (!pending) return;
  store.clearPendingFilesOpen();
  await revealInTree(pending.path);
  await openPath(pending.path, pending.line);
}

async function toggleDir(node: TreeNode) {
  if (!node.isDir) return;
  if (expanded.value[node.path]) {
    const next = { ...expanded.value };
    delete next[node.path];
    expanded.value = next;
    return;
  }
  const project = store.activeProject;
  if (!project) return;
  try {
    const children = await api.listTree(project.path, node.path);
    expanded.value = { ...expanded.value, [node.path]: children };
  } catch (e) {
    message.error(String(e));
  }
}

async function fetchBlame(projectPath: string, rel: string, gen: number) {
  const cached = blameCache.get(rel);
  if (cached) {
    if (gen === loadGen) {
      blamePayload.value = cached;
      blameLoading.value = false;
    }
    return;
  }
  blameLoading.value = true;
  try {
    const payload = await api.blameFile(projectPath, rel);
    if (gen !== loadGen) return;
    blameCache.set(rel, payload);
    blameLoading.value = false;
    await nextTick();
    if (gen !== loadGen) return;
    blamePayload.value = payload;
  } catch (e) {
    if (gen !== loadGen) return;
    blamePayload.value = null;
    message.warning(`Blame 不可用：${e}`);
  } finally {
    finishBlameLoad(gen);
  }
}

function scrollToLine(line: number) {
  codeEditor.value?.scrollToLine(line);
}

function applyFileRead(read: WorktreeFileRead) {
  preview.value = read.content;
  previewFp.value = fingerprintOf(read);
  previewTruncated.value = read.truncated;
  externalStale.value = false;
}

function resetEditState() {
  editMode.value = false;
  editDraft.value = "";
  editDirty.value = false;
  editSaving.value = false;
  externalStale.value = false;
}

/** 本地有未保存改动时确认是否丢弃。 */
function confirmDiscardEdit(): boolean {
  if (!editDirty.value) return true;
  return window.confirm("当前文件有未保存的修改，确定丢弃？");
}

function enterEdit() {
  if (!previewPath.value || previewTruncated.value || !previewFp.value) return;
  editDraft.value = preview.value;
  editDirty.value = false;
  externalStale.value = false;
  editMode.value = true;
}

function onEditorInput(value: string) {
  editDraft.value = value;
  editDirty.value = true;
}

function cancelEdit() {
  if (!confirmDiscardEdit()) return;
  resetEditState();
}

async function saveEdit() {
  const project = store.activeProject;
  const rel = previewPath.value;
  const expected = previewFp.value;
  if (!project || !rel || !expected || editSaving.value) return;
  editSaving.value = true;
  try {
    const nextFp = await api.writeWorktreeFile(project.path, rel, editDraft.value, {
      expected,
    });
    preview.value = editDraft.value;
    previewFp.value = nextFp;
    previewTruncated.value = false;
    editDirty.value = false;
    externalStale.value = false;
    editMode.value = false;
    blameCache.delete(rel);
    if (blameOn.value) {
      const gen = bumpGen();
      await fetchBlame(project.path, rel, gen);
    }
    message.success("已保存");
    void store.refreshActiveProject();
  } catch (e) {
    if (isFileStaleError(e)) {
      externalStale.value = true;
      message.error(fileStaleMessage(e));
    } else {
      message.error(String(e));
    }
  } finally {
    editSaving.value = false;
  }
}

/** 从磁盘重载当前文件（丢弃本地未保存草稿）。 */
async function reloadFromDisk() {
  const rel = previewPath.value;
  if (!rel) return;
  if (!confirmDiscardEdit()) return;
  resetEditState();
  await openPath(rel, pendingJumpLine.value ?? undefined);
}

/**
 * 探测磁盘指纹：未改动则静默重载；本地 dirty 则标 stale，禁止盲写。
 */
async function checkFileFreshness() {
  const project = store.activeProject;
  const rel = previewPath.value;
  const known = previewFp.value;
  if (!project || !rel || !known || editSaving.value) return;
  if (store.activeWorkspace?.mainView !== "files") return;
  try {
    const live = await api.statWorktreeFile(project.path, rel);
    if (!fingerprintsEqual(known, live)) {
      if (editDirty.value || (editMode.value && editDraft.value !== preview.value)) {
        externalStale.value = true;
      } else {
        const keepLine = pendingJumpLine.value ?? undefined;
        const wasEdit = editMode.value;
        await openPath(rel, keepLine);
        if (wasEdit && !previewTruncated.value && previewFp.value) {
          enterEdit();
        }
      }
    }
  } catch {
    // 文件被删等：下次打开或保存时再报错
  }
}

useAutoRefreshOnFocus(checkFileFreshness, {
  enabled: () => !!previewPath.value && store.activeWorkspace?.mainView === "files",
});

let freshnessTimer: ReturnType<typeof setInterval> | null = null;

function startFreshnessPoll() {
  if (freshnessTimer) return;
  freshnessTimer = setInterval(() => {
    void checkFileFreshness();
  }, FRESHNESS_POLL_MS);
}

function stopFreshnessPoll() {
  if (!freshnessTimer) return;
  clearInterval(freshnessTimer);
  freshnessTimer = null;
}

async function openPath(rel: string, line?: number) {
  const project = store.activeProject;
  if (!project) return;

  if (previewPath.value && previewPath.value !== rel && !confirmDiscardEdit()) {
    return;
  }
  if (previewPath.value !== rel) {
    resetEditState();
  }

  const gen = bumpGen();
  previewPath.value = rel;
  lineSelRange.value = null;
  closeHistory();
  pendingJumpLine.value = line ?? null;

  if (blameOn.value) {
    blameLoading.value = true;
    blamePayload.value = null;
    try {
      const [contentRes, blameRes] = await Promise.allSettled([
        api.readFile(project.path, rel),
        (async () => {
          const cached = blameCache.get(rel);
          if (cached) return cached;
          const payload = await api.blameFile(project.path, rel);
          blameCache.set(rel, payload);
          return payload;
        })(),
      ]);
      if (gen !== loadGen) return;

      if (contentRes.status === "fulfilled") {
        applyFileRead(contentRes.value);
      } else {
        preview.value = String(contentRes.reason);
        previewFp.value = null;
        previewTruncated.value = false;
        blamePayload.value = null;
        return;
      }

      blameLoading.value = false;
      await nextTick();
      if (gen !== loadGen) return;

      if (blameRes.status === "fulfilled") {
        blamePayload.value = blameRes.value;
      } else {
        blamePayload.value = null;
        message.warning(`Blame 不可用：${blameRes.reason}`);
      }
    } finally {
      finishBlameLoad(gen);
    }
  } else {
    blamePayload.value = null;
    blameLoading.value = false;
    try {
      const read = await api.readFile(project.path, rel);
      if (gen !== loadGen) return;
      applyFileRead(read);
    } catch (e) {
      if (gen !== loadGen) return;
      preview.value = String(e);
      previewFp.value = null;
      previewTruncated.value = false;
    }
  }

  if (line != null) {
    await nextTick();
    scrollToLine(line);
  }
}

async function openFile(node: TreeNode) {
  if (node.isDir) {
    await toggleDir(node);
    return;
  }
  await openPath(node.path);
}

function onFileContext(payload: { event: MouseEvent; node: TreeNode }) {
  menuNode.value = payload.node;
  menuX.value = payload.event.clientX;
  menuY.value = payload.event.clientY;
  menuShow.value = true;
}

async function copyNodePath(node: TreeNode, absolute: boolean) {
  const project = store.activeProject;
  const text = absolute
    ? project
      ? `${project.path.replace(/\/$/, "")}/${node.path}`
      : node.path
    : node.path;
  try {
    await writeClipboard(text);
    message.success(absolute ? "已复制绝对路径" : "已复制相对路径");
  } catch {
    message.error("复制失败");
  }
}

async function openNodeExternal(node: TreeNode) {
  const project = store.activeProject;
  if (!project || node.isDir) return;
  const full = `${project.path.replace(/\/$/, "")}/${node.path}`;
  const editor = store.settings.externalEditor.trim();
  try {
    await openExternalPath(full, editor || undefined);
  } catch (e) {
    message.error(`无法打开：${e}`);
  }
}

async function openNodeHistory(node: TreeNode) {
  if (node.isDir) return;
  lineSelRange.value = null;
  if (previewPath.value !== node.path) {
    await openPath(node.path);
  }
  await loadHistory();
}

function onMenuSelect(key: string | number) {
  const node = menuNode.value;
  menuShow.value = false;
  if (!node) return;
  if (key === 'toggle-dir') void toggleDir(node);
  if (key === 'open') void openPath(node.path);
  if (key === 'edit') void openPath(node.path).then(() => { if (previewPath.value === node.path) enterEdit(); });
  if (key === "copy-rel") void copyNodePath(node, false);
  if (key === "copy-abs") void copyNodePath(node, true);
  if (key === "history") void openNodeHistory(node);
  if (key === "external") void openNodeExternal(node);
}

async function onBlameToggle(v: boolean) {
  blameOn.value = v;
  if (!v) {
    bumpGen();
    blamePayload.value = null;
    blameLoading.value = false;
    return;
  }
  if (!previewPath.value) return;
  const project = store.activeProject;
  if (!project) return;
  const gen = bumpGen();
  await fetchBlame(project.path, previewPath.value, gen);
}

function openLocalSearch() {
  if (!previewPath.value) {
    void focusGlobalSearch("file");
    return;
  }
  codeEditor.value?.openSearch();
}

function closeHistory() {
  historyOpen.value = false;
  historyError.value = null;
  historyCommits.value = [];
  historyGen += 1;
}

async function toggleHistory() {
  if (!previewPath.value) return;
  if (historyOpen.value) {
    closeHistory();
    return;
  }
  await loadHistory();
}

async function loadHistory() {
  const project = store.activeProject;
  const rel = previewPath.value;
  if (!project || !rel) return;

  const sel = lineSelRange.value;
  const useSelection = !!sel;
  historyMode.value = useSelection ? "selection" : "file";
  historyLines.value = sel ? { start: sel.start, end: sel.end } : null;
  historyOpen.value = true;
  historyError.value = null;
  historyCommits.value = [];

  const gen = ++historyGen;
  historyLoading.value = true;
  try {
    const commits = await api.listFileHistory(project.path, rel, {
      limit: 80,
      lineStart: useSelection ? sel!.start : undefined,
      lineEnd: useSelection ? sel!.end : undefined,
    });
    if (gen !== historyGen) return;
    historyCommits.value = commits;
  } catch (e) {
    if (gen !== historyGen) return;
    historyError.value = String(e);
  } finally {
    if (gen === historyGen) historyLoading.value = false;
  }
}

function onSearchKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    if (searchActive.value) {
      clearSearch();
      e.preventDefault();
      return;
    }
    (e.target as HTMLElement)?.blur?.();
  }
  if (e.key === "Enter" && searchMode.value === "file") {
    const first = fileHits.value[0];
    if (first) {
      e.preventDefault();
      void openPath(first);
    }
  }
}

function onGlobalKeydown(e: KeyboardEvent) {
  if (store.activeWorkspace?.mainView !== "files") return;

  const t = e.target as HTMLElement | null;
  const tag = t?.tagName;
  const typing =
    tag === "INPUT" || tag === "TEXTAREA" || (t?.isContentEditable ?? false);

  const meta = e.metaKey || e.ctrlKey;

  // ⌘S：保存编辑
  if (meta && !e.shiftKey && (e.key === "s" || e.key === "S")) {
    if (editMode.value) {
      e.preventDefault();
      void saveEdit();
    }
    return;
  }

  // ⌘⇧F：正文搜索
  if (meta && e.shiftKey && (e.key === "f" || e.key === "F")) {
    e.preventDefault();
    void focusGlobalSearch("content");
    return;
  }
  // ⌘P：文件名搜索
  if (meta && !e.shiftKey && (e.key === "p" || e.key === "P")) {
    e.preventDefault();
    void focusGlobalSearch("file");
    return;
  }
  // ⌘F：当前文件搜索（CodeMirror）；无预览时走文件名
  if (meta && !e.shiftKey && (e.key === "f" || e.key === "F")) {
    if (previewPath.value && !historyOpen.value) {
      e.preventDefault();
      codeEditor.value?.openSearch();
      return;
    }
    e.preventDefault();
    void focusGlobalSearch("file");
    return;
  }

  if (e.key === "Escape") {
    if (document.querySelector(".cm-panel.cm-search")) return;
    if (editMode.value) {
      e.preventDefault();
      cancelEdit();
      return;
    }
    if (historyOpen.value) {
      closeHistory();
      e.preventDefault();
      return;
    }
    if (lineSelRange.value) {
      lineSelRange.value = null;
      e.preventDefault();
      return;
    }
  }

  if (typing) return;

  if (e.key === "/" && !meta) {
    e.preventDefault();
    void focusGlobalSearch(searchMode.value);
  }
}

watch(searchQuery, () => {
  if (searchMode.value === "file") {
    void ensureProjectFiles();
    return;
  }
  scheduleGrep();
});

watch(searchMode, (mode) => {
  if (mode === "file") {
    grepGen += 1;
    grepLoading.value = false;
    void ensureProjectFiles();
  } else {
    scheduleGrep();
  }
});

watch([caseSensitive, useRegex], () => {
  if (searchMode.value === "content" && searchActive.value) scheduleGrep();
});

watch(previewPath, (rel) => {
  lineSelRange.value = null;
  if (rel) startFreshnessPoll();
  else stopFreshnessPoll();
});

onMounted(() => {
  window.addEventListener("keydown", onGlobalKeydown);
  if (previewPath.value) startFreshnessPoll();
});

onBeforeUnmount(() => {
  stopFreshnessPoll();
  window.removeEventListener("keydown", onGlobalKeydown);
  if (grepTimer) clearTimeout(grepTimer);
});

watch(
  () => store.activeProject?.path,
  (path, prev) => {
    if (prev != null && path !== prev) {
      resetEditState();
      previewPath.value = null;
      preview.value = "";
      previewFp.value = null;
      previewTruncated.value = false;
    }
    void loadRoot();
  },
  { immediate: true },
);

watch(
  () => store.pendingFilesOpen,
  (pending) => {
    if (!pending || loading.value) return;
    void consumePendingFilesOpen();
  },
);
</script>

<template>
  <div class="files" :style="{ '--tree-w': `${treeWidth}px` }" tabindex="-1">
    <div class="tree-pane">
      <div class="search-head">
        <div class="mode-tabs">
          <button
            type="button"
            class="mode-tab"
            :class="{ active: searchMode === 'file' }"
            title="文件名搜索 ⌘P"
            @click="focusGlobalSearch('file', false)"
          >
            文件
          </button>
          <button
            type="button"
            class="mode-tab"
            :class="{ active: searchMode === 'content' }"
            title="正文搜索 ⌘⇧F"
            @click="focusGlobalSearch('content', false)"
          >
            正文
          </button>
        </div>
        <NInput
          ref="searchInput"
          size="small"
          clearable
          :placeholder="
            searchMode === 'file' ? '按文件名搜索… ⌘P' : '在文件中搜索… ⌘⇧F'
          "
          :value="searchQuery"
          @update:value="searchQuery = $event"
          @keydown="onSearchKeydown"
        >
          <template v-if="searchMode === 'content'" #suffix>
            <div class="search-opts">
              <button
                type="button"
                class="opt-btn"
                :class="{ on: caseSensitive }"
                title="区分大小写"
                @mousedown.prevent
                @click="caseSensitive = !caseSensitive"
              >
                Aa
              </button>
              <button
                type="button"
                class="opt-btn"
                :class="{ on: useRegex }"
                title="正则（扩展）"
                @mousedown.prevent
                @click="useRegex = !useRegex"
              >
                .*
              </button>
            </div>
          </template>
        </NInput>
        <div v-if="searchActive" class="search-meta">
          <template v-if="searchMode === 'file'">
            {{ filesLoading ? "索引中…" : `${fileHits.length} 个文件` }}
          </template>
          <template v-else>
            {{
              grepLoading
                ? "搜索中…"
                : `${grepHits.length}${grepTruncated ? "+" : ""} 处`
            }}
          </template>
        </div>
      </div>

      <NSpin :show="loading || (showGrepResults && grepLoading)" class="tree-body">
        <div v-if="showFileResults" class="hit-list">
          <button
            v-for="path in fileHits"
            :key="path"
            type="button"
            class="hit"
            :class="{ active: previewPath === path }"
            :title="path"
            @click="openPath(path)"
          >
            <span class="hit-name">{{ fileName(path) }}</span>
            <span class="hit-dir">{{ dirOf(path) }}</span>
          </button>
          <div v-if="!filesLoading && fileHits.length === 0" class="hit-empty">无匹配文件</div>
        </div>

        <div v-else-if="showGrepResults" class="hit-list grep">
          <button
            v-for="(hit, i) in grepHits"
            :key="`${hit.path}:${hit.line}:${i}`"
            type="button"
            class="hit grep-hit"
            :class="{ active: previewPath === hit.path && pendingJumpLine === hit.line }"
            :title="`${hit.path}:${hit.line}`"
            @click="openPath(hit.path, hit.line)"
          >
            <div class="grep-path">
              <span class="hit-name">{{ fileName(hit.path) }}</span>
              <span class="hit-line">:{{ hit.line }}</span>
              <span class="hit-dir">{{ dirOf(hit.path) }}</span>
            </div>
            <div class="grep-text">{{ hit.text }}</div>
          </button>
          <div v-if="!grepLoading && grepHits.length === 0" class="hit-empty">无匹配内容</div>
          <div v-if="grepTruncated" class="hit-note">结果已截断，请缩小范围</div>
        </div>

        <ProjectFileTree
          v-else
          :nodes="nodes"
          :expanded="expanded"
          :selected-path="previewPath"
          @open="openFile"
          @contextmenu="onFileContext"
        />
      </NSpin>
    </div>

    <div class="splitter" title="拖拽调整目录宽度" @mousedown="onTreeResize" />

    <div class="preview" :class="{ editing: editMode }">
      <div class="preview-head">
        <div class="path-block">
          <span v-if="previewPath" class="path" :title="previewPath">
            <span v-if="dirOf(previewPath)" class="path-dir">{{ dirOf(previewPath) }}/</span>
            <span class="path-name">{{ fileName(previewPath) }}</span>
          </span>
          <span v-else class="path muted">选择文件预览</span>
          <span v-if="editMode" class="mode-chip">{{ editDirty ? "未保存" : "编辑中" }}</span>
        </div>
        <div class="head-actions">
          <template v-if="editMode">
            <NButton
              size="tiny"
              type="primary"
              :loading="editSaving"
              :disabled="!editDirty || externalStale"
              title="保存 ⌘S"
              @click="saveEdit"
            >
              保存
            </NButton>
            <NButton size="tiny" quaternary :disabled="editSaving" @click="cancelEdit">
              取消
            </NButton>
          </template>
          <NButton
            v-else
            size="tiny"
            quaternary
            :disabled="!previewPath || !previewFp || previewTruncated || historyOpen"
            title="编辑当前文件"
            @click="enterEdit"
          >
            <NIcon :component="PencilOutline" :size="14" />
          </NButton>
          <NButton
            size="tiny"
            quaternary
            :disabled="!previewPath || historyOpen"
            title="搜索 ⌘F"
            @click="openLocalSearch"
          >
            <NIcon :component="SearchOutline" :size="14" />
          </NButton>
          <template v-if="!editMode">
            <NButton
              size="tiny"
              quaternary
              :disabled="!previewPath"
              :type="historyOpen ? 'primary' : 'default'"
              :title="
                lineSelRange
                  ? `选区历史 L${lineSelRange.start}–L${lineSelRange.end}`
                  : '文件历史'
              "
              @click="toggleHistory"
            >
              <NIcon :component="TimeOutline" :size="14" />
              <span class="hist-btn-label">历史</span>
              <span v-if="lineSelRange" class="range-badge">
                L{{ lineSelRange.start }}–{{ lineSelRange.end }}
              </span>
            </NButton>
            <div class="blame-ctrl">
              <span>Blame</span>
              <NSpin v-if="blameLoading" :size="12" stroke="var(--text-faint)" />
              <NSwitch
                size="small"
                :value="blameOn"
                :disabled="!previewPath"
                @update:value="onBlameToggle"
              />
            </div>
          </template>
        </div>
      </div>

      <div v-if="externalStale" class="stale-banner">
        <span>磁盘上的文件已被外部修改。保存已禁用，避免覆盖。</span>
        <NButton size="tiny" type="warning" secondary @click="reloadFromDisk">
          重新加载
        </NButton>
      </div>
      <div v-else-if="previewTruncated && previewPath" class="stale-banner muted">
        文件过大，已截断预览，不可在此编辑。
      </div>

      <div class="preview-body">
        <FileHistoryPanel
          v-if="historyOpen && previewPath"
          :file-path="previewPath"
          :commits="historyCommits"
          :loading="historyLoading"
          :error="historyError"
          :mode="historyMode"
          :line-start="historyLines?.start"
          :line-end="historyLines?.end"
          @close="closeHistory"
        />
        <div v-else class="code-spin">
          <div v-if="!previewPath" class="empty">
            <div class="empty-title">未选择文件</div>
            <div class="empty-hint">在左侧打开文件，或 ⌘P 按名称搜索</div>
          </div>
          <WorktreeCodeEditor
            v-else
            ref="codeEditor"
            :model-value="editMode ? editDraft : preview"
            :path="previewPath"
            :readonly="!editMode"
            :blame="blameOn && !editMode ? blamePayload : null"
            :jump-line="pendingJumpLine"
            @update:model-value="onEditorInput"
            @line-range="lineSelRange = $event"
          />
        </div>
      </div>
    </div>
  </div>

  <ContextMenu
    :x="menuX"
    :y="menuY"
    v-model:show="menuShow"
    :options="menuOptions"
    @select="onMenuSelect"
  />
</template>

<style scoped>
.files {
  flex: 1;
  min-height: 0;
  height: 100%;
  display: grid;
  grid-template-columns: var(--tree-w, 280px) 4px 1fr;
  overflow: hidden;
  outline: none;
}

.tree-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--bg-sidebar);
  overflow: hidden;
}

.search-head {
  flex-shrink: 0;
  padding: 10px 10px 8px;
  border-bottom: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--bg-sidebar);
}

.mode-tabs {
  display: flex;
  gap: 2px;
  width: fit-content;
}

.mode-tab {
  border: none;
  background: transparent;
  color: var(--text-dim);
  font-size: 12px;
  font-weight: 400;
  padding: 3px 10px;
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.mode-tab:hover {
  color: var(--text);
}

.mode-tab.active {
  background: transparent;
  color: var(--text);
  box-shadow: inset 0 -2px 0 var(--text);
}

.search-opts {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-right: 2px;
}

.opt-btn {
  border: none;
  background: transparent;
  color: var(--text-faint);
  font-family: var(--mono);
  font-size: 11px;
  line-height: 1;
  padding: 2px 4px;
  border-radius: 3px;
  cursor: pointer;
}

.opt-btn:hover {
  color: var(--text-dim);
  background: var(--bg-hover);
}

.opt-btn.on {
  color: var(--accent, #3d7ea6);
  background: color-mix(in srgb, var(--accent, #3d7ea6) 14%, transparent);
  font-weight: 600;
}

.search-meta {
  font-size: 11px;
  color: var(--text-faint);
}

.tree-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 6px 8px 8px;
}

.tree-body :deep(.n-spin-container),
.tree-body :deep(.n-spin-content) {
  min-height: 100%;
}

.hit-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.hit {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  width: 100%;
  border: none;
  background: transparent;
  text-align: left;
  padding: 5px 8px;
  border-radius: var(--radius);
  cursor: pointer;
  color: var(--text);
  transition: background 0.12s ease;
}

.hit:hover {
  background: var(--bg-hover);
}

.hit.active {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}

.hit-name {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.hit-dir {
  font-size: 11px;
  color: var(--text-faint);
  font-family: var(--mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.grep-hit {
  gap: 2px;
}

.grep-path {
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
  width: 100%;
}

.hit-line {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-dim);
  flex-shrink: 0;
}

.grep-path .hit-dir {
  margin-left: auto;
  flex-shrink: 1;
}

.grep-text {
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.hit-empty,
.hit-note {
  padding: 16px 8px;
  text-align: center;
  font-size: 12px;
  color: var(--text-faint);
}

.hit-note {
  padding-top: 4px;
}

.splitter {
  cursor: col-resize;
  background: transparent;
  position: relative;
  z-index: 2;
}

.splitter::after {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 1px;
  transform: translateX(-50%);
  background: var(--border);
  transition: background 0.12s ease, width 0.12s ease;
}

.splitter:hover::after,
.splitter:active::after {
  width: 2px;
  background: var(--splitter-active);
}

.preview {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-editor);
  overflow: hidden;
}

.preview-head {
  padding: 7px 12px 7px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-panel);
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}

.preview.editing .preview-head {
  box-shadow: inset 2px 0 0 var(--text-dim);
}

.path-block {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.path {
  font-family: var(--mono);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.path.muted,
.path-dir {
  color: var(--text-faint);
}

.path-name {
  color: var(--text);
  font-weight: 600;
}

.mode-chip {
  flex-shrink: 0;
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 400;
  color: var(--text-dim);
}

.stale-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 14px;
  font-size: 12px;
  color: var(--warn);
  background: var(--warn-soft);
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.stale-banner.muted {
  color: var(--text-dim);
  background: var(--bg-muted);
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.hist-btn-label {
  margin-left: 4px;
  font-size: 12px;
}

.range-badge {
  margin-left: 4px;
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 400;
  color: var(--text-dim);
}

.blame-ctrl {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: 4px;
  padding-left: 10px;
  border-left: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--text-dim);
  user-select: none;
}

.preview-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.code-spin {
  flex: 1;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 40px 24px;
  text-align: center;
}

.empty-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-dim);
}

.empty-hint {
  font-size: 12px;
  color: var(--text-faint);
}
</style>
