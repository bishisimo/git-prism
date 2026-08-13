<script setup lang="ts">
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, watch, type Component } from "vue";
import {
  NButton,
  NDropdown,
  NIcon,
  NInput,
  NSpin,
  NSwitch,
  useMessage,
} from "naive-ui";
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
  BlameCommitInfo,
  BlamePayload,
  BlameRange,
  CommitItem,
  GrepHit,
  TreeNode,
  WorktreeFileFingerprint,
  WorktreeFileRead,
} from "../../types";
import { useDragWidth } from "../../composables/useDragWidth";
import { useAutoRefreshOnFocus } from "../../composables/useAutoRefreshOnFocus";
import { highlightLines } from "../../utils/syntaxHighlight";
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

const LINE_H = 12.5 * 1.55; // must match .code line-height
const OVERSCAN = 40;
const FILE_RESULT_LIMIT = 80;
const GREP_DEBOUNCE_MS = 220;

const store = useAppStore();
const message = useMessage();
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
const { width: blameWidth, onHandleDown: onBlameResize } = useDragWidth(128, {
  min: 72,
  max: 320,
});

/** 行号拖选（1-based）；无选区时为 null。 */
const selAnchor = ref<number | null>(null);
const selFocus = ref<number | null>(null);
let selectingLines = false;

const lineSelRange = computed(() => {
  const a = selAnchor.value;
  const b = selFocus.value;
  if (a == null || b == null) return null;
  return a <= b ? { start: a, end: b } : { start: b, end: a };
});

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
  if (!node.isDir) {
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

const previewRows = computed(() => highlightLines(previewPath.value, preview.value));

const codeEl = ref<HTMLElement | null>(null);
const scrollTop = ref(0);
const viewportH = ref(600);
/** 打开文件后滚到的 1-based 行号。 */
const pendingJumpLine = ref<number | null>(null);

const localSearchOpen = ref(false);
const localSearchQuery = ref("");
const localSearchInput = ref<{ focus: () => void } | null>(null);
const localSearchHit = ref(0);

const localMatchLines = computed(() => {
  const q = localSearchQuery.value.trim().toLowerCase();
  if (!q) return [] as number[];
  const out: number[] = [];
  const raw = preview.value.split("\n");
  for (let i = 0; i < raw.length; i++) {
    if (raw[i]!.toLowerCase().includes(q)) out.push(i + 1);
  }
  return out;
});

const virtualWindow = computed(() => {
  const total = previewRows.value.length;
  if (total === 0) {
    return { start: 0, end: 0, total, padTop: 0, padBottom: 0 };
  }
  const start = Math.max(0, Math.floor(scrollTop.value / LINE_H) - OVERSCAN);
  const visible = Math.ceil(viewportH.value / LINE_H) + OVERSCAN * 2;
  const end = Math.min(total, start + visible);
  return {
    start,
    end,
    total,
    padTop: start * LINE_H,
    padBottom: Math.max(0, (total - end) * LINE_H),
  };
});

/** Binary search inclusive blame range for a 1-based line number. */
function findBlameRange(ranges: BlameRange[], lineNo: number): BlameRange | undefined {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid]!;
    if (lineNo < r.start) hi = mid - 1;
    else if (lineNo > r.end) lo = mid + 1;
    else return r;
  }
  return undefined;
}

/** Stable muted palette (avoid purple-dominant defaults). */
const BLAME_HUES = [200, 165, 25, 145, 350, 190, 55, 175, 15, 210, 130, 40];

function colorForCommit(commit: string): string {
  if (!commit || /^0+$/.test(commit)) return "var(--text-faint)";
  let h = 2166136261;
  for (let i = 0; i < commit.length; i++) {
    h ^= commit.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const u = h >>> 0;
  const hue = BLAME_HUES[u % BLAME_HUES.length]!;
  const sat = 40 + (u % 16);
  const light = 46 + ((u >>> 8) % 10);
  return `hsl(${hue} ${sat}% ${light}%)`;
}

const commitColors = computed(() => {
  const map = new Map<string, string>();
  const payload = blamePayload.value;
  if (!payload) return map;
  for (const commit of Object.keys(payload.commits)) {
    map.set(commit, colorForCommit(commit));
  }
  for (const r of payload.ranges) {
    if (!map.has(r.commit)) map.set(r.commit, colorForCommit(r.commit));
  }
  return map;
});

function shortAuthor(author: string): string {
  const raw = author.trim();
  if (!raw) return "";
  const base = raw.includes("@") ? raw.split("@")[0]! : raw;
  const first = base.split(/[\s._-]+/).filter(Boolean)[0] ?? base;
  return first.length > 10 ? `${first.slice(0, 9)}…` : first;
}

type VisibleRow = {
  html: string;
  lineNo: number;
  stripe: string;
  label: string;
  match: boolean;
  matchActive: boolean;
  lineSelected: boolean;
};

const visibleRows = computed((): VisibleRow[] => {
  const { start, end } = virtualWindow.value;
  const rows = previewRows.value;
  const payload = blameOn.value ? blamePayload.value : null;
  const colors = commitColors.value;
  const hits = localSearchOpen.value ? localMatchLines.value : [];
  const hitSet = new Set(hits);
  const activeLine =
    hits.length > 0 && localSearchQuery.value.trim()
      ? hits[localSearchHit.value] ?? null
      : pendingJumpLine.value;
  const sel = lineSelRange.value;
  const out: VisibleRow[] = [];
  for (let i = start; i < end; i++) {
    const lineNo = i + 1;
    let stripe = "";
    let label = "";
    if (payload) {
      const range = findBlameRange(payload.ranges, lineNo);
      if (range) {
        stripe = colors.get(range.commit) ?? colorForCommit(range.commit);
        if (range.start === lineNo) {
          const info = payload.commits[range.commit];
          if (info) {
            label = [info.time, shortAuthor(info.author)].filter(Boolean).join(" ");
          }
        }
      }
    }
    out.push({
      html: rows[i] ?? "",
      lineNo,
      stripe,
      label,
      match: hitSet.has(lineNo) || pendingJumpLine.value === lineNo,
      matchActive: activeLine === lineNo,
      lineSelected: !!sel && lineNo >= sel.start && lineNo <= sel.end,
    });
  }
  return out;
});

type BlameHover = {
  line: number;
  info: BlameCommitInfo;
  shortCommit: string;
  color: string;
  top: number;
  left: number;
};

const blameHover = ref<BlameHover | null>(null);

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
    blameHover.value = null;
    blameCache.clear();
    pendingJumpLine.value = null;
    localSearchOpen.value = false;
    localSearchQuery.value = "";
    clearLineSelection();
    closeHistory();
    scrollTop.value = 0;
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
  if (!codeEl.value || line < 1) return;
  const top = Math.max(0, (line - 1) * LINE_H - viewportH.value / 3);
  codeEl.value.scrollTop = top;
  scrollTop.value = top;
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
  blameHover.value = null;
  clearLineSelection();
  closeHistory();
  pendingJumpLine.value = line ?? null;
  if (line != null) {
    localSearchOpen.value = false;
  }
  scrollTop.value = 0;
  if (codeEl.value) codeEl.value.scrollTop = 0;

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
    await navigator.clipboard.writeText(text);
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
  selAnchor.value = null;
  selFocus.value = null;
  if (previewPath.value !== node.path) {
    await openPath(node.path);
  }
  await loadHistory();
}

function onMenuSelect(key: string | number) {
  const node = menuNode.value;
  menuShow.value = false;
  if (!node) return;
  if (key === "copy-rel") void copyNodePath(node, false);
  if (key === "copy-abs") void copyNodePath(node, true);
  if (key === "history") void openNodeHistory(node);
  if (key === "external") void openNodeExternal(node);
}

async function onBlameToggle(v: boolean) {
  blameOn.value = v;
  blameHover.value = null;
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

function onGutterEnter(ev: MouseEvent, lineNo: number) {
  const payload = blamePayload.value;
  if (!payload) {
    blameHover.value = null;
    return;
  }
  const range = findBlameRange(payload.ranges, lineNo);
  if (!range) {
    blameHover.value = null;
    return;
  }
  const info = payload.commits[range.commit];
  if (!info) {
    blameHover.value = null;
    return;
  }
  const el = ev.currentTarget as HTMLElement;
  const er = el.getBoundingClientRect();
  blameHover.value = {
    line: lineNo,
    info,
    shortCommit: info.shortCommit,
    color: commitColors.value.get(range.commit) ?? colorForCommit(range.commit),
    top: er.top,
    left: er.right + 8,
  };
}

function onGutterLeave() {
  blameHover.value = null;
}

function onCodeScroll(ev: Event) {
  blameHover.value = null;
  const el = ev.target as HTMLElement;
  scrollTop.value = el.scrollTop;
  viewportH.value = el.clientHeight;
}

function measureViewport() {
  if (!codeEl.value) return;
  viewportH.value = codeEl.value.clientHeight || 600;
}

function goLocalSearchHit(delta: number) {
  const hits = localMatchLines.value;
  if (!hits.length) return;
  const next = ((localSearchHit.value + delta) % hits.length + hits.length) % hits.length;
  localSearchHit.value = next;
  scrollToLine(hits[next]!);
}

async function openLocalSearch() {
  if (!previewPath.value) {
    await focusGlobalSearch("file");
    return;
  }
  localSearchOpen.value = true;
  await nextTick();
  localSearchInput.value?.focus?.();
  if (localMatchLines.value.length) {
    localSearchHit.value = 0;
    scrollToLine(localMatchLines.value[0]!);
  }
}

function clearLineSelection() {
  selAnchor.value = null;
  selFocus.value = null;
  selectingLines = false;
}

function onLineNumDown(e: MouseEvent, lineNo: number) {
  if (e.button !== 0) return;
  e.preventDefault();
  selectingLines = true;
  selAnchor.value = lineNo;
  selFocus.value = lineNo;
  window.addEventListener("mouseup", onLineSelUp);
}

function onLineNumEnter(lineNo: number) {
  if (!selectingLines) return;
  selFocus.value = lineNo;
}

function onLineSelUp() {
  selectingLines = false;
  window.removeEventListener("mouseup", onLineSelUp);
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
  // ⌘F：预览内搜索；无预览时走文件名
  if (meta && !e.shiftKey && (e.key === "f" || e.key === "F")) {
    if (editMode.value) return;
    e.preventDefault();
    void openLocalSearch();
    return;
  }

  if (e.key === "Escape") {
    if (editMode.value) {
      if (document.querySelector(".cm-panel.cm-search")) return;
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
      clearLineSelection();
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

let ro: ResizeObserver | null = null;
watch(codeEl, (el) => {
  ro?.disconnect();
  ro = null;
  if (!el) return;
  measureViewport();
  ro = new ResizeObserver(() => measureViewport());
  ro.observe(el);
});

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

watch(localSearchQuery, () => {
  localSearchHit.value = 0;
  const hits = localMatchLines.value;
  if (hits.length) scrollToLine(hits[0]!);
});

watch(previewPath, (rel) => {
  localSearchQuery.value = "";
  localSearchHit.value = 0;
  if (rel) startFreshnessPoll();
  else stopFreshnessPoll();
});

onMounted(() => {
  window.addEventListener("keydown", onGlobalKeydown);
  if (previewPath.value) startFreshnessPoll();
});

onBeforeUnmount(() => {
  ro?.disconnect();
  stopFreshnessPoll();
  window.removeEventListener("keydown", onGlobalKeydown);
  window.removeEventListener("mouseup", onLineSelUp);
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
          @open="openFile"
          @contextmenu="onFileContext"
        />
      </NSpin>
    </div>

    <div class="splitter" title="拖拽调整目录宽度" @mousedown="onTreeResize" />

    <div class="preview">
      <div class="preview-head">
        <span class="path">
          {{ previewPath || "选择文件预览" }}
          <span v-if="editDirty" class="dirty-mark">· 未保存</span>
        </span>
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
            :disabled="!previewPath || editMode"
            title="搜索 ⌘F"
            @click="openLocalSearch"
          >
            <NIcon :component="SearchOutline" :size="14" />
          </NButton>
          <NButton
            size="tiny"
            quaternary
            :disabled="!previewPath || editMode"
            :type="historyOpen ? 'primary' : 'default'"
            :title="
              lineSelRange
                ? `选区历史 L${lineSelRange.start}–L${lineSelRange.end}`
                : '文件历史'
            "
            @click="toggleHistory"
          >
            <NIcon :component="TimeOutline" :size="14" />
            <span class="hist-btn-label">
              {{
                lineSelRange
                  ? `History L${lineSelRange.start}–${lineSelRange.end}`
                  : "History"
              }}
            </span>
          </NButton>
          <span class="blame-label">Blame</span>
          <NSpin v-if="blameLoading" :size="14" stroke="var(--text-faint)" />
          <NSwitch
            size="small"
            :value="blameOn"
            :disabled="!previewPath || editMode"
            @update:value="onBlameToggle"
          />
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

      <div v-if="localSearchOpen && !editMode" class="local-search">
        <NInput
          ref="localSearchInput"
          size="small"
          clearable
          placeholder="在当前文件中搜索…"
          v-model:value="localSearchQuery"
          @keydown.enter.prevent="goLocalSearchHit(1)"
          @keydown.esc.prevent="localSearchOpen = false"
        />
        <span class="local-meta">
          {{
            localSearchQuery.trim()
              ? `${localMatchLines.length ? localSearchHit + 1 : 0}/${localMatchLines.length}`
              : ""
          }}
        </span>
        <NButton
          size="tiny"
          quaternary
          :disabled="!localMatchLines.length"
          @click="goLocalSearchHit(-1)"
        >
          ⟨
        </NButton>
        <NButton
          size="tiny"
          quaternary
          :disabled="!localMatchLines.length"
          @click="goLocalSearchHit(1)"
        >
          ⟩
        </NButton>
        <NButton size="tiny" quaternary @click="localSearchOpen = false">关闭</NButton>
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
          <div v-if="!previewPath" class="empty">选择文件查看内容</div>
          <WorktreeCodeEditor
            v-else-if="editMode"
            :model-value="editDraft"
            :path="previewPath"
            @update:model-value="onEditorInput"
          />
          <div
            v-else
            class="code-wrap"
            :class="{ withBlame: blameOn }"
            :style="{ '--blame-w': `${blameWidth}px` }"
          >
            <div
              ref="codeEl"
              class="code"
              :class="{ withBlame: blameOn }"
              @scroll="onCodeScroll"
            >
              <div class="virt-space" :style="{ height: `${virtualWindow.padTop}px` }" />
              <div
                v-for="row in visibleRows"
                :key="row.lineNo"
                class="code-row"
                :class="{
                  match: row.match,
                  'match-active': row.matchActive,
                  'line-selected': row.lineSelected,
                }"
              >
                <div
                  v-if="blameOn"
                  class="gutter"
                  :class="{ hasStripe: !!row.stripe }"
                  :style="row.stripe ? { '--blame-stripe': row.stripe } : undefined"
                  @mouseenter="onGutterEnter($event, row.lineNo)"
                  @mouseleave="onGutterLeave"
                >
                  <span class="gutter-label">{{ row.label }}</span>
                </div>
                <div
                  class="ln"
                  title="拖选行号查看选区历史"
                  @mousedown="onLineNumDown($event, row.lineNo)"
                  @mouseenter="onLineNumEnter(row.lineNo)"
                >
                  {{ row.lineNo }}
                </div>
                <pre class="text hljs-code" v-html="row.html"></pre>
              </div>
              <div class="virt-space" :style="{ height: `${virtualWindow.padBottom}px` }" />
            </div>
            <Teleport to="body">
              <div
                v-if="blameHover"
                class="blame-pop"
                :style="{ top: `${blameHover.top}px`, left: `${blameHover.left}px` }"
              >
                <div class="blame-pop-meta">
                  <span
                    class="blame-swatch"
                    :style="{ background: blameHover.color }"
                  />
                  <strong>{{ blameHover.info.author }}</strong>
                  <span>{{ blameHover.info.time }}</span>
                  <span class="hash">{{ blameHover.shortCommit }}</span>
                </div>
                <div class="blame-pop-summary">{{ blameHover.info.summary }}</div>
              </div>
            </Teleport>
            <div
              v-if="blameOn"
              class="blame-splitter"
              title="拖拽调整 Blame 宽度"
              @mousedown="onBlameResize"
            />
          </div>
        </div>
      </div>
    </div>
  </div>

  <NDropdown
    placement="bottom-start"
    trigger="manual"
    :x="menuX"
    :y="menuY"
    :show="menuShow"
    :options="menuOptions"
    @select="onMenuSelect"
    @clickoutside="menuShow = false"
    @update:show="(v: boolean) => (menuShow = v)"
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
  background: var(--bg-panel);
  overflow: hidden;
}

.search-head {
  flex-shrink: 0;
  padding: 8px 8px 6px;
  border-bottom: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.mode-tabs {
  display: flex;
  gap: 2px;
}

.mode-tab {
  border: none;
  background: transparent;
  color: var(--text-dim);
  font-size: 12px;
  padding: 2px 8px;
  border-radius: var(--radius);
  cursor: pointer;
}

.mode-tab:hover {
  background: var(--bg-hover);
  color: var(--text);
}

.mode-tab.active {
  background: color-mix(in srgb, var(--accent, #3d7ea6) 16%, transparent);
  color: var(--text);
  font-weight: 600;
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
}

.hit:hover {
  background: var(--bg-hover);
}

.hit.active {
  background: color-mix(in srgb, var(--accent, #3d7ea6) 14%, transparent);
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
  background: var(--splitter);
  position: relative;
  z-index: 2;
  transition: background 0.12s ease;
}

.splitter:hover,
.splitter:active {
  background: var(--splitter-active);
}

.blame-splitter {
  position: absolute;
  top: 0;
  bottom: 0;
  left: var(--blame-w, 128px);
  width: 4px;
  margin-left: -2px;
  cursor: col-resize;
  z-index: 3;
  background: transparent;
}

.blame-splitter:hover,
.blame-splitter:active {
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
  padding: 8px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-panel);
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}

.path {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}

.dirty-mark {
  color: var(--warn);
  font-family: var(--sans, inherit);
  margin-left: 4px;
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
  gap: 8px;
  flex-shrink: 0;
}

.blame-label {
  font-size: 12px;
  color: var(--text-dim);
}

.hist-btn-label {
  margin-left: 4px;
  font-size: 12px;
}

.preview-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.local-search {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-panel);
  flex-shrink: 0;
}

.local-search :deep(.n-input) {
  flex: 1;
  max-width: 360px;
}

.local-meta {
  font-size: 11px;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
  min-width: 48px;
}

.blame-pop {
  position: fixed;
  z-index: 4000;
  max-width: 360px;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--bg-elevated);
  color: var(--text);
  box-shadow: var(--shadow-elevated);
  pointer-events: none;
}

.blame-pop-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin-bottom: 4px;
  font-size: 12px;
}

.blame-swatch {
  width: 10px;
  height: 10px;
  border-radius: 2px;
  flex-shrink: 0;
}

.blame-pop-meta .hash {
  font-family: var(--mono);
  opacity: 0.85;
}

.blame-pop-summary {
  font-size: 12.5px;
  line-height: 1.4;
  white-space: normal;
}

.code-spin {
  flex: 1;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.code-wrap {
  position: relative;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

.code {
  height: 100%;
  overflow: auto;
  font-family: var(--mono);
  font-size: 12.5px;
  line-height: 1.55;
  user-select: none;
  -webkit-user-select: none;
}

.virt-space {
  width: 100%;
  pointer-events: none;
}

.code-row {
  display: grid;
  grid-template-columns: 44px max-content;
  width: max-content;
  min-width: 100%;
  height: 1.55em;
  min-height: 1.55em;
  box-sizing: border-box;
  user-select: none;
  -webkit-user-select: none;
}

.code.withBlame .code-row {
  grid-template-columns: var(--blame-w, 128px) 44px max-content;
}

.code-row.match {
  background: color-mix(in srgb, var(--warn) 18%, transparent);
}

.code-row.match-active {
  background: color-mix(in srgb, var(--warn) 28%, transparent);
}

.code-row.line-selected {
  background: color-mix(in srgb, var(--info) 14%, transparent);
}

.code-row.line-selected.match {
  background: color-mix(in srgb, var(--info) 10%, color-mix(in srgb, var(--warn) 14%, transparent));
}

.gutter {
  position: sticky;
  left: 0;
  z-index: 2;
  width: 100%;
  padding: 0 8px 0 10px;
  color: var(--text-faint);
  font-size: 11px;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-right: 1px solid var(--border);
  user-select: none;
  -webkit-user-select: none;
  background: var(--bg-muted);
  box-sizing: border-box;
}

.gutter.hasStripe::before {
  content: "";
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
  background: var(--blame-stripe);
}

.gutter-label {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ln {
  position: sticky;
  left: 0;
  z-index: 1;
  padding: 0 8px;
  color: var(--text-faint);
  text-align: right;
  user-select: none;
  -webkit-user-select: none;
  border-right: 1px solid var(--border);
  cursor: ns-resize;
  background: var(--bg-panel);
  box-sizing: border-box;
}

.code.withBlame .ln {
  left: var(--blame-w, 128px);
}

.ln:hover {
  color: var(--text-dim);
  background: color-mix(in srgb, var(--info) 8%, var(--bg-panel));
}

.text {
  margin: 0;
  padding: 0 12px;
  white-space: pre;
  overflow: visible;
  color: var(--text);
  user-select: text;
  -webkit-user-select: text;
}

.empty {
  padding: 40px;
  text-align: center;
  color: var(--text-faint);
}
</style>
