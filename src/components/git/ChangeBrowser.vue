<script setup lang="ts">
import ContextMenu from "../common/ContextMenu.vue";
import { computed, h, nextTick, onMounted, onUnmounted, ref, watch, type Component } from "vue";
import {
  NButton,
  NDropdown,
  NIcon,
  NInput,
  NRadioButton,
  NRadioGroup,
  NSpin,
  NSwitch,
  useDialog,
} from "naive-ui";
import type { DropdownOption } from "naive-ui";
import {
  AddOutline,
  ArrowUndoOutline,
  CopyOutline,
  DocumentTextOutline,
  EyeOffOutline,
  PencilOutline,
  RemoveOutline,
  TrashOutline,
} from "@vicons/ionicons5";
import { openPath } from "@tauri-apps/plugin-opener";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import type {
  ChangeFile,
  ChangeFileEntry,
  WorktreeFileFingerprint,
} from "../../types";
import DiffPane from "./DiffPane.vue";
import MergePane from "./MergePane.vue";
import WorktreeCodeEditor from "./WorktreeCodeEditor.vue";
import CommitBar from "./CommitBar.vue";
import ConflictActionBar from "./ConflictActionBar.vue";
import type { ChangeContextTarget } from "./ChangeFileTree.vue";
import ChangeFileVirtList from "./ChangeFileVirtList.vue";
import { useDragWidth } from "../../composables/useDragWidth";
import { navFiles, useChangeDiff } from "../../composables/useChangeDiff";
import {
  drillRangeCommit,
  openQueuedCommit,
  returnToRangeSession,
} from "../../utils/changeSession";
import { deferConflictResolve } from "../../utils/conflictFlow";
import { useNotify } from "../../composables/useNotify";
import ErrorBell from "../shell/ErrorBell.vue";
import type { CommitItem } from "../../types";
import { deleteUntrackedCopy, discardChangesCopy } from "../../utils/changeActions";
import {
  fileStaleMessage,
  fingerprintOf,
  fingerprintsEqual,
  isFileStaleError,
} from "../../utils/worktreeFile";
import { useAutoRefreshOnFocus } from "../../composables/useAutoRefreshOnFocus";

/** 右键菜单项语义色：图标必用，高频操作可同时着色文案。 */
type MenuTone = "accent" | "info" | "ok" | "warn" | "danger" | "dim" | "faint";

const MENU_TONE: Record<MenuTone, string> = {
  accent: "var(--accent)",
  info: "var(--info)",
  ok: "var(--ok)",
  warn: "var(--warn)",
  danger: "var(--danger)",
  dim: "var(--text-dim)",
  faint: "var(--text-faint)",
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

const props = withDefaults(
  defineProps<{
    /** 嵌入 Changes 时显示忽略开关等工作区控件 */
    workingTreeChrome?: boolean;
    showClose?: boolean;
  }>(),
  {
    workingTreeChrome: false,
    showClose: true,
  },
);

const emit = defineEmits<{
  refreshed: [];
  close: [];
}>();

const store = useAppStore();
const message = useNotify();
const dialog = useDialog();

const { width: listWidth, onHandleDown: onListResize } = useDragWidth(320, {
  min: 280,
  max: 720,
});

const { diffText, diffLoading, selectedEntry } = useChangeDiff();
const diffPaneRef = ref<{
  goHunk: (d: number) => void;
  openDiffSearch: () => void;
} | null>(null);
const mergePaneRef = ref<{
  goConflict: (d: number) => void;
} | null>(null);

const canStageHunk = computed(
  () =>
    sourceKind.value === "workingTree" &&
    !!selectedEntry.value &&
    !selectedEntry.value.conflicted &&
    !selectedEntry.value.staged &&
    selectedEntry.value.status !== "U",
);

const canUnstageHunk = computed(
  () =>
    sourceKind.value === "workingTree" &&
    !!selectedEntry.value?.staged &&
    !selectedEntry.value.conflicted,
);

const showRangeCommits = computed(
  () => sourceKind.value === "range" && (session.value?.rangeCommits.length ?? 0) > 0,
);

const canReturnToRange = computed(() => !!session.value?.returnToRange);

const queueInfo = computed(() => {
  const s = session.value;
  if (!s?.commitQueue.length || s.source.kind !== "commit") return null;
  return {
    index: s.commitQueueIndex,
    total: s.commitQueue.length,
    canPrev: s.commitQueueIndex > 0,
    canNext: s.commitQueueIndex < s.commitQueue.length - 1,
  };
});

async function onDrillCommit(c: CommitItem) {
  try {
    await drillRangeCommit(store, c);
  } catch (e) {
    message.error(String(e));
  }
}

function onReturnToRange() {
  returnToRangeSession(store);
}

async function onQueueNav(delta: number) {
  try {
    await openQueuedCommit(store, delta);
  } catch (e) {
    message.error(String(e));
  }
}

const isMac = /Mac/i.test(navigator.platform);
const listMode = ref<"directory" | "flat">("directory");
const showIgnored = ref(false);
const filterInput = ref<{ focus: () => void; select?: () => void } | null>(null);
const searchFocused = ref(false);
const collapsed = ref<Record<string, boolean>>({});
const sectionCollapsed = ref<Record<string, boolean>>({
  untracked: true,
  ignored: true,
});
const loading = ref(false);
const inlineEditing = ref(false);
const inlineEditLoading = ref(false);
const inlineEditSaving = ref(false);
const inlineEditPath = ref<string | null>(null);
const inlineEditOriginal = ref("");
const inlineEditDraft = ref("");
const inlineEditFingerprint = ref<WorktreeFileFingerprint | null>(null);
const inlineEditStale = ref(false);

const inlineEditDirty = computed(
  () => inlineEditDraft.value !== inlineEditOriginal.value,
);

const canInlineEdit = computed(() => {
  const entry = selectedEntry.value;
  return (
    sourceKind.value === "workingTree" &&
    !!session.value?.selectedPath &&
    !!entry &&
    !entry.isDir &&
    !entry.conflicted &&
    entry.status !== "D"
  );
});

const canInlineStage = computed(
  () => canInlineEdit.value && selectedEntry.value?.section !== "ignored",
);

type MenuSection = "staged" | "unstaged" | "untracked" | "ignored";

type MenuTarget = {
  section: MenuSection;
  kind: "file" | "dir" | "section";
  path: string;
  files: ChangeFile[];
  isDir: boolean;
};

const menuShow = ref(false);
const menuX = ref(0);
const menuY = ref(0);
const menuTarget = ref<MenuTarget | null>(null);

const session = computed(() => store.changeSession);
const caps = computed(() => store.changeCapabilities);
const isFocus = computed(() => store.changeBrowserMode === "focus");
const sourceKind = computed(() => session.value?.source.kind ?? null);
const isConflictView = computed(
  () =>
    sourceKind.value === "conflict" ||
    (sourceKind.value === "workingTree" &&
      (session.value?.files.some((f) => f.conflicted) ?? false)),
);

const filteredNav = computed(() =>
  navFiles(session.value?.files ?? [], session.value?.pathFilter ?? ""),
);

const fileIndex = computed(() => {
  const path = session.value?.selectedPath;
  if (!path) return -1;
  return filteredNav.value.findIndex(
    (f) =>
      f.path === path &&
      (session.value?.selectedStaged == null ||
        f.staged === session.value.selectedStaged),
  );
});

const badgeLabel = computed(() => {
  switch (sourceKind.value) {
    case "workingTree":
      return isConflictView.value ? "冲突" : "变更";
    case "commit":
      return "提交";
    case "range":
      return "范围";
    case "conflict":
      return "冲突解决";
    default:
      return "差异";
  }
});

type SectionKey =
  | "conflicts"
  | "resolved"
  | "staged"
  | "unstaged"
  | "untracked"
  | "ignored"
  | "changed";

const sections = computed(() => {
  const files = session.value?.files ?? [];
  const q = (session.value?.pathFilter ?? "").trim().toLowerCase();
  const match = (f: ChangeFileEntry) =>
    !q || f.path.toLowerCase().includes(q);

  if (sourceKind.value === "commit" || sourceKind.value === "range") {
    const list = files.filter(match);
    return [
      {
        key: "changed" as SectionKey,
        title: "已变更",
        list,
        staged: false,
        showCheckbox: false,
      },
    ].filter((s) => s.list.length);
  }

  if (sourceKind.value === "conflict") {
    return [
      {
        key: "conflicts" as SectionKey,
        title: "冲突",
        list: files.filter((f) => f.conflicted && match(f)),
        staged: false,
        showCheckbox: false,
      },
      {
        key: "resolved" as SectionKey,
        title: "已处理",
        list: files.filter((f) => !f.conflicted && match(f)),
        staged: false,
        showCheckbox: false,
      },
    ].filter((s) => s.list.length);
  }

  const conflicts = files.filter((f) => f.conflicted && match(f));
  const staged = files.filter(
    (f) => f.section === "staged" || (f.staged && !f.conflicted && match(f) && f.section !== "ignored"),
  );
  // Prefer explicit section tags when present
  const tagged = files.some((f) => f.section);
  if (tagged) {
    return [
      {
        key: "conflicts" as SectionKey,
        title: "冲突",
        list: files.filter((f) => f.section === "conflicts" && match(f)),
        staged: false,
        showCheckbox: false,
      },
      {
        key: "staged" as SectionKey,
        title: "已暂存",
        list: files.filter((f) => f.section === "staged" && match(f)),
        staged: true,
        showCheckbox: !!caps.value?.canStage,
      },
      {
        key: "unstaged" as SectionKey,
        title: "未暂存",
        list: files.filter((f) => f.section === "unstaged" && match(f)),
        staged: false,
        showCheckbox: !!caps.value?.canStage,
      },
      {
        key: "untracked" as SectionKey,
        title: "未跟踪",
        list: files.filter((f) => f.section === "untracked" && match(f)),
        staged: false,
        showCheckbox: !!caps.value?.canStage,
      },
      {
        key: "ignored" as SectionKey,
        title: "已忽略",
        list: files.filter((f) => f.section === "ignored" && match(f)),
        staged: false,
        showCheckbox: false,
      },
    ].filter((s) => s.list.length);
  }

  const unstaged = files.filter(
    (f) => !f.staged && !f.conflicted && f.status !== "U" && f.section !== "ignored" && match(f),
  );
  const untracked = files.filter(
    (f) => !f.staged && !f.conflicted && f.status === "U" && match(f),
  );
  const ignored = files.filter((f) => f.section === "ignored" && match(f));

  return [
    {
      key: "conflicts" as SectionKey,
      title: "冲突",
      list: conflicts,
      staged: false,
      showCheckbox: false,
    },
    {
      key: "staged" as SectionKey,
      title: "已暂存",
      list: staged.filter(match),
      staged: true,
      showCheckbox: !!caps.value?.canStage,
    },
    {
      key: "unstaged" as SectionKey,
      title: "未暂存",
      list: unstaged,
      staged: false,
      showCheckbox: !!caps.value?.canStage,
    },
    {
      key: "untracked" as SectionKey,
      title: "未跟踪",
      list: untracked,
      staged: false,
      showCheckbox: !!caps.value?.canStage,
    },
    {
      key: "ignored" as SectionKey,
      title: "已忽略",
      list: ignored,
      staged: false,
      showCheckbox: false,
    },
  ].filter((s) => s.list.length);
});

const stagedCount = computed(
  () =>
    session.value?.files.filter((f) => f.staged && !f.conflicted).length ?? 0,
);

function selectFile(f: ChangeFileEntry | ChangeFile) {
  if (!leaveInlineEdit()) return;
  store.selectChangeFile(f.path, "staged" in f ? (f.staged ?? null) : null);
}

function selectByIndex(i: number) {
  const list = filteredNav.value;
  if (!list.length) return;
  const idx = ((i % list.length) + list.length) % list.length;
  const f = list[idx]!;
  selectFile(f);
}

function goNext(conflictOnly = false) {
  const list = conflictOnly
    ? filteredNav.value.filter((f) => f.conflicted)
    : filteredNav.value;
  if (!list.length) return;
  const path = session.value?.selectedPath;
  let i = list.findIndex((f) => f.path === path);
  if (i < 0) i = -1;
  const next = list[(i + 1) % list.length]!;
  selectFile(next);
}

function goPrev(conflictOnly = false) {
  const list = conflictOnly
    ? filteredNav.value.filter((f) => f.conflicted)
    : filteredNav.value;
  if (!list.length) return;
  const path = session.value?.selectedPath;
  let i = list.findIndex((f) => f.path === path);
  if (i < 0) i = 0;
  const prev = list[(i - 1 + list.length) % list.length]!;
  selectFile(prev);
}

function toggleDir(key: string) {
  collapsed.value = { ...collapsed.value, [key]: !collapsed.value[key] };
}

function toggleSection(key: string) {
  sectionCollapsed.value = {
    ...sectionCollapsed.value,
    [key]: !sectionCollapsed.value[key],
  };
}

async function applyStage(list: Array<{ path: string }>, stage: boolean) {
  const project = store.activeProject;
  if (!project || !caps.value?.canStage) return;
  const paths = [...new Set(list.map((f) => f.path))];
  try {
    if (stage) await api.stageFiles(project.path, paths);
    else await api.unstageFiles(project.path, paths);
    emit("refreshed");
  } catch (e) {
    message.error(String(e));
  }
}

function actionScope(kind: MenuTarget["kind"]): "file" | "dir" | "section" {
  if (kind === "section") return "section";
  if (kind === "dir") return "dir";
  return "file";
}

function isUntrackedList(list: Array<{ status?: string }>) {
  return list.length > 0 && list.every((f) => f.status === "U");
}

function discardFiles(
  list: Array<{ path: string; staged?: boolean; status?: string }>,
  label: string,
  scope: "file" | "dir" | "section" = list.length === 1 ? "file" : "dir",
) {
  if (!list.length || !caps.value?.canDiscard) return;
  const copy = isUntrackedList(list)
    ? deleteUntrackedCopy(scope, label, list.length)
    : discardChangesCopy(scope, label, list.length);
  dialog.warning({
    title: copy.title,
    content: copy.content,
    positiveText: copy.positiveText,
    negativeText: "取消",
    onPositiveClick: async () => {
      const project = store.activeProject;
      if (!project) return;
      try {
        const stagedPaths = list.filter((f) => f.staged).map((f) => f.path);
        const paths = [...new Set(list.map((f) => f.path))];
        if (stagedPaths.length) await api.unstageFiles(project.path, stagedPaths);
        await api.discardFiles(project.path, paths);
        emit("refreshed");
      } catch (e) {
        message.error(String(e));
      }
    },
  });
}

async function addToGitignore(path: string, isDir: boolean) {
  const project = store.activeProject;
  if (!project) return;
  try {
    const res = await api.addToGitignore(project.path, path, isDir);
    if (res.alreadyExisted) {
      message.info(`已在 .gitignore 中：${res.pattern}`);
    } else {
      message.success(`已添加 ${res.pattern}`);
    }
    emit("refreshed");
  } catch (e) {
    message.error(String(e));
  }
}

const menuOptions = computed<DropdownOption[]>(() => {
  const t = menuTarget.value;
  if (!t) return [];
  const opts: DropdownOption[] = [];
  const isSection = t.kind === "section";
  const isDir = t.kind === "dir" || (!isSection && t.isDir);
  const emptyDir = (isDir || isSection) && t.files.length === 0;

  // 高频同步操作优先：暂存 / 取消暂存 → 丢弃 / 忽略 → 删除
  if (t.section === "untracked") {
    if (caps.value?.canStage) {
      opts.push(
        menuItem({
          label: isSection ? "暂存全部未跟踪" : isDir ? "暂存全部" : "暂存",
          key: "stage",
          icon: AddOutline,
          tone: "ok",
          colorLabel: true,
          disabled: emptyDir,
        }),
      );
    }
    if (!isSection) {
      opts.push(
        menuItem({
          label: isDir ? "添加到 .gitignore（目录）" : "添加到 .gitignore",
          key: "gitignore",
          icon: EyeOffOutline,
          tone: "dim",
        }),
      );
    }
    if (caps.value?.canDiscard) {
      opts.push(
        menuItem({
          label: isSection
            ? "删除全部未跟踪文件"
            : isDir
              ? "删除该目录下的未跟踪文件"
              : "删除未跟踪文件",
          key: "discard",
          icon: TrashOutline,
          tone: "danger",
          colorLabel: true,
          disabled: emptyDir,
        }),
      );
    }
  } else if (t.section === "unstaged") {
    if (caps.value?.canStage) {
      opts.push(
        menuItem({
          label: isSection ? "暂存全部未暂存" : isDir ? "暂存全部" : "暂存",
          key: "stage",
          icon: AddOutline,
          tone: "ok",
          colorLabel: true,
          disabled: emptyDir,
        }),
      );
    }
    if (caps.value?.canDiscard) {
      opts.push(
        menuItem({
          label: isSection ? "丢弃全部未暂存" : isDir ? "丢弃全部" : "丢弃更改",
          key: "discard",
          icon: ArrowUndoOutline,
          tone: "warn",
          colorLabel: true,
          disabled: emptyDir,
        }),
      );
    }
  } else if (t.section === "staged") {
    if (caps.value?.canStage) {
      opts.push(
        menuItem({
          label: isSection ? "取消暂存全部" : isDir ? "取消暂存全部" : "取消暂存",
          key: "unstage",
          icon: RemoveOutline,
          tone: "warn",
          colorLabel: true,
          disabled: emptyDir,
        }),
      );
    }
  }

  if (isSection) return opts;

  if (opts.length) {
    opts.push({ type: "divider", key: "d-path" });
  }
  if (!isDir && t.files[0]?.status !== "D") {
    if (sourceKind.value === "workingTree" && !t.files[0]?.conflicted) {
      opts.push(
        menuItem({
          label: "在变更中编辑",
          key: "edit-inline",
          icon: PencilOutline,
          tone: "accent",
          colorLabel: true,
        }),
      );
    }
    opts.push(
      menuItem({
        label: "查看当前文件",
        key: "open-files",
        icon: DocumentTextOutline,
        tone: "info",
      }),
    );
  }
  opts.push(
    menuItem({
      label: "复制相对路径",
      key: "copy-rel",
      icon: CopyOutline,
      tone: "dim",
    }),
  );
  opts.push(
    menuItem({
      label: "复制绝对路径",
      key: "copy-abs",
      icon: CopyOutline,
      tone: "dim",
    }),
  );
  if (t.section !== "untracked" && caps.value?.canDiscard) {
    opts.push({ type: "divider", key: "d-del" });
    opts.push(
      menuItem({
        label: isDir ? "删除文件夹（含已跟踪文件）" : "删除文件",
        key: "delete",
        icon: TrashOutline,
        tone: "danger",
        colorLabel: true,
      }),
    );
  }
  if (t.kind === 'dir') opts.push(
    { type: 'divider', key: 'dir-disclosure' },
    { key: 'dir-toggle', label: collapsed.value[t.path] ? '展开目录' : '折叠目录' },
    { key: 'dir-expand', label: '展开所有子目录' },
    { key: 'dir-collapse', label: '折叠所有子目录' },
  );
  return opts;
});

function isMenuSection(key: SectionKey): key is MenuSection {
  return (
    key === "staged" ||
    key === "unstaged" ||
    key === "untracked" ||
    key === "ignored"
  );
}

function openContext(section: SectionKey, payload: ChangeContextTarget) {
  if (sourceKind.value !== "workingTree" && sourceKind.value !== "conflict") {
    return;
  }
  if (!isMenuSection(section)) return;

  menuTarget.value = {
    section,
    kind: payload.kind,
    path: payload.path,
    files: payload.files,
    isDir: payload.isDir,
  };
  if (payload.kind === "file" && payload.files[0] && !payload.files[0].isDir) {
    selectFile(payload.files[0]);
  }

  menuX.value = payload.event.clientX;
  menuY.value = payload.event.clientY;
  menuShow.value = true;
}

function deletePathsConfirm(t: MenuTarget) {
  const isDir = t.kind === "dir" || t.isDir;
  const paths = isDir
    ? [t.path]
    : [...new Set(t.files.map((f) => f.path))];
  if (!paths.length) return;

  const label = isDir
    ? `文件夹 ${t.path}`
    : paths.length === 1
      ? paths[0]
      : `${paths.length} 个文件`;

  dialog.error({
    title: isDir ? "删除文件夹" : "删除文件",
    content: isDir
      ? `确定从磁盘删除 ${label}？这会移除该路径下的已跟踪与未跟踪文件，不只是变更列表里看到的那些。此操作不可撤销。`
      : `确定删除 ${label}？此操作不可撤销。`,
    positiveText: "删除",
    negativeText: "取消",
    onPositiveClick: async () => {
      const project = store.activeProject;
      if (!project) return;
      try {
        await api.deletePaths(project.path, paths);
        message.success(isDir ? "已删除文件夹" : "已删除");
        emit("refreshed");
      } catch (e) {
        message.error(String(e));
      }
    },
  });
}

function onMenuSelect(key: string | number) {
  const t = menuTarget.value;
  menuShow.value = false;
  if (!t) return;
  if (String(key).startsWith('dir-')) {
    const next = { ...collapsed.value };
    if (key === 'dir-toggle') next[t.path] = !next[t.path];
    else {
      for (const file of t.files) {
        const parts = file.path.split('/');
        for (let i = 1; i < parts.length; i++) {
          const path = parts.slice(0, i).join('/');
          if (path.startsWith(t.path + '/')) next[path] = key === 'dir-collapse';
        }
      }
      next[t.path] = false;
    }
    collapsed.value = next;
    return;
  }

  if (key === "gitignore") {
    void addToGitignore(t.path, t.kind === "dir" || t.isDir);
  } else if (key === "stage") {
    void applyStage(t.files, true);
  } else if (key === "unstage") {
    void applyStage(t.files, false);
  } else if (key === "discard") {
    discardFiles(t.files, t.path, actionScope(t.kind));
  } else if (key === "open-files") {
    openFileInFiles(t.path);
  } else if (key === "edit-inline") {
    const file = t.files[0];
    if (file) editFileInline(file);
  } else if (key === "copy-rel") {
    void copyMenuPath(t.path, false);
  } else if (key === "copy-abs") {
    void copyMenuPath(t.path, true);
  } else if (key === "delete") {
    deletePathsConfirm(t);
  }
}

function openFileInFiles(rel: string) {
  if (!rel) return;
  if (!leaveInlineEdit()) return;
  store.openInFilesView(rel);
}

function resetInlineEdit() {
  inlineEditing.value = false;
  inlineEditLoading.value = false;
  inlineEditSaving.value = false;
  inlineEditPath.value = null;
  inlineEditOriginal.value = "";
  inlineEditDraft.value = "";
  inlineEditFingerprint.value = null;
  inlineEditStale.value = false;
}

function leaveInlineEdit(): boolean {
  if (!inlineEditing.value) return true;
  if (
    inlineEditDirty.value &&
    !window.confirm("当前文件有未保存的修改，确定离开编辑？")
  ) {
    return false;
  }
  resetInlineEdit();
  return true;
}

async function beginInlineEdit(path = session.value?.selectedPath ?? null) {
  const project = store.activeProject;
  if (!project || !path || !canInlineEdit.value || inlineEditLoading.value) return;
  inlineEditLoading.value = true;
  inlineEditStale.value = false;
  try {
    const read = await api.readFile(project.path, path);
    if (read.truncated) {
      message.warning("文件过大，当前仅能查看 diff，无法在变更页编辑");
      return;
    }
    inlineEditPath.value = path;
    inlineEditOriginal.value = read.content;
    inlineEditDraft.value = read.content;
    inlineEditFingerprint.value = fingerprintOf(read);
    inlineEditing.value = true;
  } catch (e) {
    message.error(`无法读取文件：${e}`);
  } finally {
    inlineEditLoading.value = false;
  }
}

function editFileInline(file: ChangeFile) {
  if (!leaveInlineEdit()) return;
  selectFile(file);
  void nextTick(() => beginInlineEdit(file.path));
}

async function saveInlineEdit(stage = false) {
  const project = store.activeProject;
  const path = inlineEditPath.value;
  const expected = inlineEditFingerprint.value;
  if (
    !project ||
    !path ||
    !expected ||
    !inlineEditDirty.value ||
    inlineEditSaving.value ||
    inlineEditStale.value
  ) return;

  inlineEditSaving.value = true;
  try {
    await api.writeWorktreeFile(project.path, path, inlineEditDraft.value, {
      expected,
      stage,
    });
    resetInlineEdit();
    store.selectChangeFile(path, stage);
    message.success(stage ? "已保存并暂存" : "已保存，正在刷新变更");
    emit("refreshed");
    void store.refreshActiveProject();
  } catch (e) {
    if (isFileStaleError(e)) {
      inlineEditStale.value = true;
      message.error(fileStaleMessage(e));
    } else {
      message.error(String(e));
    }
  } finally {
    inlineEditSaving.value = false;
  }
}

async function checkInlineEditFreshness() {
  const project = store.activeProject;
  const path = inlineEditPath.value;
  const expected = inlineEditFingerprint.value;
  if (
    !inlineEditing.value ||
    !project ||
    !path ||
    !expected ||
    inlineEditSaving.value
  ) return;
  try {
    const live = await api.statWorktreeFile(project.path, path);
    inlineEditStale.value = !fingerprintsEqual(expected, live);
  } catch {
    inlineEditStale.value = true;
  }
}

async function reloadInlineEdit() {
  const project = store.activeProject;
  const path = inlineEditPath.value;
  if (!project || !path) return;
  if (
    inlineEditDirty.value &&
    !window.confirm("重新加载会丢弃当前修改，确定继续？")
  ) return;
  inlineEditLoading.value = true;
  try {
    const read = await api.readFile(project.path, path);
    if (read.truncated) {
      message.warning("文件过大，无法继续编辑");
      resetInlineEdit();
      return;
    }
    inlineEditOriginal.value = read.content;
    inlineEditDraft.value = read.content;
    inlineEditFingerprint.value = fingerprintOf(read);
    inlineEditStale.value = false;
  } catch (e) {
    message.error(`重新加载失败：${e}`);
  } finally {
    inlineEditLoading.value = false;
  }
}

async function copyMenuPath(rel: string, absolute: boolean) {
  const project = store.activeProject;
  const text = absolute
    ? project
      ? `${project.path.replace(/\/$/, "")}/${rel}`
      : rel
    : rel;
  try {
    await navigator.clipboard.writeText(text);
    message.success(absolute ? "已复制绝对路径" : "已复制相对路径");
  } catch {
    message.error("复制失败");
  }
}

async function copyPath(absolute = false) {
  const p = session.value?.selectedPath;
  if (!p || !caps.value?.canCopyPath) return;
  const project = store.activeProject;
  const text = absolute
    ? project
      ? `${project.path.replace(/\/$/, "")}/${p}`
      : p
    : p;
  try {
    await navigator.clipboard.writeText(text);
    message.success(absolute ? "已复制绝对路径" : "已复制相对路径");
  } catch {
    message.error("复制失败");
  }
}

async function openExternal() {
  const project = store.activeProject;
  const rel = session.value?.selectedPath;
  if (!project || !rel || !caps.value?.canOpenEditor) return;
  const full = `${project.path.replace(/\/$/, "")}/${rel}`;
  const editor = store.settings.externalEditor.trim();
  try {
    await openPath(full, editor || undefined);
  } catch (e) {
    message.error(`无法打开：${e}`);
  }
}

function setDiffMode(mode: "unified" | "side-by-side") {
  store.settings.diffMode = mode;
  void store.persistSettings();
}

const searchQuery = computed(() => session.value?.pathFilter ?? "");
const searchActive = computed(() => searchQuery.value.trim().length > 0);
const matchCount = computed(() => filteredNav.value.length);
const totalFileCount = computed(
  () => (session.value?.files ?? []).filter((f) => !f.isDir).length,
);

async function focusSearch(selectAll = true) {
  await nextTick();
  filterInput.value?.focus?.();
  if (selectAll) {
    // NInput 内部 input 全选，方便继续输入覆盖
    const el = (filterInput.value as unknown as { inputElRef?: HTMLInputElement })
      ?.inputElRef;
    el?.select?.();
  }
}

function clearSearch() {
  store.setChangePathFilter("");
}

/** 仅退出全屏，保留当前 session（回到 Changes 嵌入视图）。 */
function exitFocusOnly() {
  if (!isFocus.value) return;
  store.setChangeBrowserMode("embedded");
}

/** 关闭变更浏览（结束 session）。 */
function closeSession() {
  if (sourceKind.value === "workingTree") {
    // Changes tab 常驻 session，关闭等价于退出全屏
    if (isFocus.value) exitFocusOnly();
    return;
  }
  store.closeChangeSession();
  emit("close");
}

/** Esc / 头栏主操作：全屏下按来源分流。 */
function onEscapeOrPrimaryClose() {
  if (isFocus.value) {
    if (sourceKind.value === "conflict") {
      deferConflictResolve(store);
      message.info("已暂停冲突解决，可在项目工具栏继续处理");
      return;
    }
    if (sourceKind.value === "commit" || sourceKind.value === "range") {
      // commit/range 只能全屏看，退出即关闭
      closeSession();
      return;
    }
    exitFocusOnly();
    return;
  }
  if (sourceKind.value === "workingTree" || sourceKind.value === "conflict") {
    return;
  }
  closeSession();
}

const focusActionLabel = computed(() => {
  if (!isFocus.value) return "全屏";
  if (sourceKind.value === "commit" || sourceKind.value === "range") return "返回";
  if (sourceKind.value === "conflict") return "稍后处理";
  return "退出全屏";
});

const focusActionTitle = computed(() => {
  if (!isFocus.value) return "全屏 F";
  if (sourceKind.value === "commit" || sourceKind.value === "range") {
    return "返回提交列表 Esc";
  }
  if (sourceKind.value === "conflict") return "稍后处理 Esc";
  return "退出全屏 Esc";
});

function onFocusActionClick() {
  if (!isFocus.value) {
    store.toggleChangeBrowserFocus();
    return;
  }
  onEscapeOrPrimaryClose();
}

function onKeydown(e: KeyboardEvent) {
  if (!session.value) return;
  const t = e.target as HTMLElement | null;
  const typing =
    t &&
    (t.tagName === "INPUT" ||
      t.tagName === "TEXTAREA" ||
      t.isContentEditable);

  if (
    inlineEditing.value &&
    (e.metaKey || e.ctrlKey) &&
    !e.shiftKey &&
    (e.key === "s" || e.key === "S")
  ) {
    e.preventDefault();
    void saveInlineEdit();
    return;
  }

  if (inlineEditing.value && typing) {
    if (e.key === "Escape") {
      e.preventDefault();
      leaveInlineEdit();
    }
    return;
  }

  // ⌘/Ctrl+F：文件搜索；⌘/Ctrl+Shift+F：Diff 正文搜索
  if ((e.metaKey || e.ctrlKey) && (e.key === "f" || e.key === "F")) {
    e.preventDefault();
    if (e.shiftKey) {
      diffPaneRef.value?.openDiffSearch();
    } else {
      void focusSearch(true);
    }
    return;
  }

  if (typing && e.key !== "Escape") return;

  if (e.key === "Escape") {
    e.preventDefault();
    if (inlineEditing.value) {
      leaveInlineEdit();
      return;
    }
    if (searchActive.value) {
      clearSearch();
      return;
    }
    if (searchFocused.value) {
      (t as HTMLElement)?.blur?.();
      searchFocused.value = false;
      return;
    }
    onEscapeOrPrimaryClose();
    return;
  }

  if (typing) return;

  if (e.key === "/" && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    void focusSearch(true);
    return;
  }
  if (e.key === "F" || e.key === "f") {
    if (e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    onFocusActionClick();
    return;
  }
  if ((e.key === "c" || e.key === "C") && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    void copyPath(e.shiftKey || e.key === "C");
    return;
  }
  if (e.key === "o" && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    void openExternal();
    return;
  }
  if (e.key === "1" && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    setDiffMode("unified");
    return;
  }
  if (e.key === "2" && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    setDiffMode("side-by-side");
    return;
  }
  if (e.key === "n" && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    if (mergePaneRef.value) mergePaneRef.value.goConflict(1);
    else diffPaneRef.value?.goHunk(1);
    return;
  }
  if (e.key === "p" && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    if (mergePaneRef.value) mergePaneRef.value.goConflict(-1);
    else diffPaneRef.value?.goHunk(-1);
    return;
  }
  if (e.key === "," && !e.metaKey && !e.ctrlKey && queueInfo.value?.canPrev) {
    e.preventDefault();
    void onQueueNav(-1);
    return;
  }
  if (e.key === "." && !e.metaKey && !e.ctrlKey && queueInfo.value?.canNext) {
    e.preventDefault();
    void onQueueNav(1);
    return;
  }
  if (e.key === "j" || e.key === "]" || (e.key === "ArrowDown" && e.altKey)) {
    e.preventDefault();
    goNext(false);
    return;
  }
  if (e.key === "k" || e.key === "[" || (e.key === "ArrowUp" && e.altKey)) {
    e.preventDefault();
    goPrev(false);
    return;
  }
  if (e.key === "J") {
    e.preventDefault();
    goNext(true);
    return;
  }
  if (e.key === "K") {
    e.preventDefault();
    goPrev(true);
    return;
  }
  if (e.key === "Enter" && fileIndex.value < 0) {
    e.preventDefault();
    selectByIndex(0);
  }
}

onMounted(() => {
  window.addEventListener("keydown", onKeydown);
});
onUnmounted(() => {
  window.removeEventListener("keydown", onKeydown);
});

watch(showIgnored, () => {
  if (props.workingTreeChrome) emit("refreshed");
});

watch(
  () => store.activeProject?.path,
  () => resetInlineEdit(),
);

let externalRefreshing = false;
let externalRefreshPending = false;
watch(() => store.projectFileRevisions[store.activeProject?.path ?? ""], async () => {
  if (sourceKind.value !== "workingTree" && sourceKind.value !== "conflict") return;
  externalRefreshPending = true;
  if (externalRefreshing) return;
  externalRefreshing = true;
  try {
    while (externalRefreshPending) {
      externalRefreshPending = false;
      if (inlineEditing.value) await checkInlineEditFreshness();
      else emit("refreshed");
    }
  } finally { externalRefreshing = false; }
});

useAutoRefreshOnFocus(checkInlineEditFreshness, {
  enabled: () => inlineEditing.value,
});

defineExpose({ showIgnored, loading });
</script>

<template>
  <div
    v-if="session"
    class="change-browser"
    :class="{ focus: isFocus }"
    :style="{ '--list-w': `${listWidth}px` }"
  >
    <header v-if="isFocus || sourceKind !== 'workingTree'" class="chrome">
      <div class="chrome-left">
        <span class="badge">{{ badgeLabel }}</span>
        <div class="titles">
          <strong class="title">{{ session.meta.title }}</strong>
          <span v-if="session.meta.subtitle" class="subtitle">{{
            session.meta.subtitle
          }}</span>
        </div>
      </div>
      <div class="chrome-right">
        <ErrorBell v-if="isFocus" />
        <div v-if="queueInfo" class="nav">
          <NButton
            size="tiny"
            quaternary
            :disabled="!queueInfo.canPrev"
            title="上一提交 ,"
            @click="onQueueNav(-1)"
          >
            ⟨提交
          </NButton>
          <span class="nav-idx">
            {{ queueInfo.index + 1 }}/{{ queueInfo.total }}
          </span>
          <NButton
            size="tiny"
            quaternary
            :disabled="!queueInfo.canNext"
            title="下一提交 ."
            @click="onQueueNav(1)"
          >
            提交⟩
          </NButton>
        </div>
        <NButton
          v-if="canReturnToRange"
          size="tiny"
          secondary
          @click="onReturnToRange"
        >
          返回 Range
        </NButton>
        <div class="nav">
          <NButton
            size="tiny"
            quaternary
            :disabled="!filteredNav.length"
            @click="goPrev(false)"
          >
            ⟨
          </NButton>
          <span class="nav-idx">
            {{ filteredNav.length ? Math.max(1, fileIndex + 1) : 0 }}/{{
              filteredNav.length
            }}
          </span>
          <NButton
            size="tiny"
            quaternary
            :disabled="!filteredNav.length"
            @click="goNext(false)"
          >
            ⟩
          </NButton>
        </div>
        <NButton
          size="tiny"
          quaternary
          :title="focusActionTitle"
          @click="onFocusActionClick"
        >
          {{ focusActionLabel }}
        </NButton>
        <!-- 全屏时不再并列「关闭」：与退出全屏同效；仅非全屏的可关闭会话保留 -->
        <NButton
          v-if="showClose && !isFocus && sourceKind !== 'workingTree' && sourceKind !== 'conflict'"
          size="tiny"
          quaternary
          title="关闭"
          @click="closeSession"
        >
          关闭
        </NButton>
      </div>
    </header>

    <div class="body" :class="{ 'with-range': showRangeCommits }">
      <div class="file-pane">
        <div class="search-bar">
          <NInput
            ref="filterInput"
            size="small"
            clearable
            placeholder="搜索文件…"
            :input-props="{ 'aria-label': '搜索文件' }"
            :value="session.pathFilter"
            @update:value="store.setChangePathFilter"
            @focus="searchFocused = true"
            @blur="searchFocused = false"
          >
            <template #suffix><kbd v-if="!searchActive" class="search-shortcut">{{ isMac ? "⌘F" : "Ctrl F" }}</kbd></template>
          </NInput>
          <span v-if="searchActive" class="search-meta">
            {{ matchCount }}/{{ totalFileCount }}
          </span>
        </div>
        <div v-if="workingTreeChrome || sourceKind === 'workingTree' || sourceKind === 'conflict'" class="pane-toolbar">
          <NButton v-if="!isFocus && sourceKind === 'workingTree'" size="small" :title="focusActionTitle" @click="onFocusActionClick">专注</NButton>
          <label v-if="workingTreeChrome" class="ignored-toggle">
            <span>显示已忽略</span>
            <NSwitch v-model:value="showIgnored" size="small" aria-label="显示已忽略" />
          </label>
          <NRadioGroup v-model:value="listMode" size="small" class="list-mode" aria-label="文件显示方式">
            <NRadioButton value="directory">目录</NRadioButton>
            <NRadioButton value="flat">扁平</NRadioButton>
          </NRadioGroup>
        </div>
        <div v-else class="pane-toolbar">
          <NRadioGroup v-model:value="listMode" size="small" class="list-mode" aria-label="文件显示方式">
            <NRadioButton value="directory">目录</NRadioButton>
            <NRadioButton value="flat">扁平</NRadioButton>
          </NRadioGroup>
        </div>

        <ChangeFileVirtList
          :sections="sections"
          :list-mode="listMode"
          :loading="loading"
          :dir-collapsed="collapsed"
          :section-collapsed="sectionCollapsed"
          :selected-path="session.selectedPath"
          :selected-staged="session.selectedStaged"
          :can-discard="!!caps?.canDiscard"
          :can-edit="sourceKind === 'workingTree'"
          @toggle-section="toggleSection"
          @toggle-dir="toggleDir"
          @select="selectFile"
          @toggle-file="(file, checked) => applyStage([file], checked)"
          @toggle-files="(files, checked) => applyStage(files, checked)"
          @discard="(files, label, scope) => discardFiles(files, label, scope)"
          @open-in-files="(file) => openFileInFiles(file.path)"
          @edit="editFileInline"
          @contextmenu="(sectionKey, payload) => openContext(sectionKey as SectionKey, payload)"
        >
          <template #empty>
            {{
              searchActive
                ? "无匹配文件"
                : sourceKind === "conflict"
                  ? "无冲突文件"
                  : "无变更文件"
            }}
          </template>
        </ChangeFileVirtList>
      </div>

      <div class="splitter" title="拖拽调整列表宽度" @mousedown="onListResize" />

      <aside v-if="showRangeCommits" class="range-commits">
        <div class="range-head">提交 · {{ session.rangeCommits.length }}</div>
        <button
          v-for="c in session.rangeCommits"
          :key="c.hash"
          type="button"
          class="range-commit"
          :title="c.subject"
          @click="onDrillCommit(c)"
        >
          <span class="rh">{{ c.shortHash }}</span>
          <span class="rs">{{ c.subject }}</span>
        </button>
      </aside>

      <div class="detail-pane">
        <div v-if="inlineEditing" class="inline-editor">
          <div class="inline-editor-head">
            <div class="inline-editor-title">
              <NIcon :component="PencilOutline" :size="14" />
              <strong :title="inlineEditPath ?? undefined">{{ inlineEditPath }}</strong>
              <span class="edit-state">{{ inlineEditDirty ? "未保存" : "编辑中" }}</span>
            </div>
            <div class="inline-editor-actions">
              <NButton
                size="tiny"
                type="primary"
                :loading="inlineEditSaving"
                :disabled="!inlineEditDirty || inlineEditStale"
                title="保存 ⌘S"
                @click="saveInlineEdit(false)"
              >
                保存
              </NButton>
              <NButton
                v-if="canInlineStage"
                size="tiny"
                secondary
                :loading="inlineEditSaving"
                :disabled="!inlineEditDirty || inlineEditStale"
                @click="saveInlineEdit(true)"
              >
                保存并暂存
              </NButton>
              <NButton
                size="tiny"
                quaternary
                :disabled="inlineEditSaving"
                @click="leaveInlineEdit"
              >
                返回 Diff
              </NButton>
            </div>
          </div>
          <div v-if="inlineEditStale" class="inline-editor-warning">
            <span>磁盘上的文件已变化，保存已禁用，避免覆盖外部修改。</span>
            <NButton size="tiny" type="warning" secondary @click="reloadInlineEdit">
              重新加载
            </NButton>
          </div>
          <NSpin :show="inlineEditLoading" class="inline-editor-body">
            <WorktreeCodeEditor
              :model-value="inlineEditDraft"
              :path="inlineEditPath"
              @update:model-value="inlineEditDraft = $event"
            />
          </NSpin>
        </div>
        <MergePane
          v-else-if="session.selectedPath && sourceKind === 'conflict'"
          ref="mergePaneRef"
          :file="session.selectedPath"
          @resolved="emit('refreshed')"
        />
        <MergePane
          v-else-if="selectedEntry?.conflicted && isConflictView"
          ref="mergePaneRef"
          :file="session.selectedPath"
          @resolved="emit('refreshed')"
        />
        <DiffPane
          v-else
          ref="diffPaneRef"
          :file="session.selectedPath"
          :text="diffText"
          :loading="diffLoading"
          :side-by-side="store.settings.diffMode === 'side-by-side'"
          :can-stage-hunk="canStageHunk"
          :can-unstage-hunk="canUnstageHunk"
          :can-edit="canInlineEdit"
          @staged="emit('refreshed')"
          @edit="beginInlineEdit()"
          @update:ignore-whitespace="emit('refreshed')"
        />
      </div>
    </div>

    <ConflictActionBar
      v-if="sourceKind === 'conflict'"
      @refreshed="emit('refreshed')"
    />
    <CommitBar
      v-else-if="caps?.canCommit"
      :staged-count="stagedCount"
      @committed="emit('refreshed')"
    />
  </div>
  <div v-else class="empty-session">未打开变更浏览</div>

  <ContextMenu
    :x="menuX"
    :y="menuY"
    v-model:show="menuShow"
    :options="menuOptions"
    @select="onMenuSelect"
  />
</template>

<style scoped>
.change-browser {
  flex: 1;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-editor);
}

.change-browser.focus {
  background: var(--bg-window);
}

.chrome {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
  background: var(--bg-toolbar);
}

.chrome-left,
.chrome-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.chrome-right {
  flex-shrink: 0;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.badge {
  flex-shrink: 0;
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 400;
  color: var(--text-dim);
}

.titles {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.title {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.subtitle {
  font-size: 11px;
  color: var(--text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.nav {
  display: flex;
  align-items: center;
  gap: 2px;
}

.nav-idx {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text-dim);
  min-width: 36px;
  text-align: center;
}

.body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: var(--list-w, 320px) 3px 1fr;
  overflow: hidden;
}

.body.with-range {
  grid-template-columns: var(--list-w, 320px) 3px 200px 1fr;
}

.range-commits {
  overflow: auto;
  border-right: 1px solid var(--border);
  background: var(--bg-sidebar);
}

.range-head {
  padding: 4px 12px 8px;
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-faint);
}

.range-commit {
  display: grid;
  grid-template-columns: 56px 1fr;
  gap: 8px;
  width: 100%;
  border: none;
  background: transparent;
  text-align: left;
  padding: 6px 12px;
  cursor: pointer;
  color: var(--text);
}

.range-commit:hover {
  background: var(--bg-hover);
}

.rh {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-dim);
}

.rs {
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-pane {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 10px 8px 0;
  background: var(--bg-sidebar);
  min-width: 0;
  min-height: 0;
}

/* 网格项默认 min-height:auto，会按内容撑开并把底栏「冲突概览」挤出视口 */
.detail-pane {
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.inline-editor {
  min-width: 0;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--bg-editor);
}

.inline-editor-head {
  min-height: 40px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 10px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-panel);
  flex-shrink: 0;
}

.inline-editor-title,
.inline-editor-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.inline-editor-title strong {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 500;
}

.edit-state {
  flex-shrink: 0;
  color: var(--warn);
  font-size: 11px;
}

.inline-editor-warning {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 10px;
  background: color-mix(in srgb, var(--warn) 10%, var(--bg-panel));
  color: var(--warn);
  font-size: 12px;
  flex-shrink: 0;
}

.inline-editor-body {
  flex: 1;
  min-height: 0;
}

.inline-editor-body :deep(.n-spin-content),
.inline-editor-body :deep(.n-spin-container) {
  height: 100%;
  min-height: 0;
}

.search-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 4px 8px;
  flex-shrink: 0;
}

.search-bar :deep(.n-input) {
  flex: 1;
  min-width: 0;
}

.search-shortcut {
  font: 11px var(--sans);
  color: var(--text-dim);
  white-space: nowrap;
}

.search-meta {
  flex-shrink: 0;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text-faint);
  min-width: 2.5em;
  text-align: right;
}

.splitter {
  cursor: col-resize;
  background: var(--splitter);
  position: relative;
  z-index: 2;
}

.splitter:hover,
.splitter:active {
  background: var(--splitter-active);
}

.pane-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 0 4px 10px;
  flex-shrink: 0;
}

.list-mode {
  margin-left: auto;
  flex-shrink: 0;
  white-space: nowrap;
}

.ignored-toggle {
  min-height: 28px;
  white-space: nowrap;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-dim);
  cursor: pointer;
  user-select: none;
}

.empty-session {
  padding: 36px 24px;
  text-align: center;
  color: var(--text-faint);
  font-size: 13px;
}
</style>
