<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import {
  NButton,
  NCheckbox,
  NIcon,
  NInput,
  NRadioButton,
  NRadioGroup,
  NSpin,
  NSwitch,
  useDialog,
  useMessage,
} from "naive-ui";
import { DocumentOutline } from "@vicons/ionicons5";
import { openPath } from "@tauri-apps/plugin-opener";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import type { ChangeFile, ChangeFileEntry } from "../../types";
import DiffPane from "./DiffPane.vue";
import MergePane from "./MergePane.vue";
import CommitBar from "./CommitBar.vue";
import ConflictActionBar from "./ConflictActionBar.vue";
import ChangeFileTree from "./ChangeFileTree.vue";
import { buildChangeTree } from "../../utils/changeGroups";
import { useDragWidth } from "../../composables/useDragWidth";
import { navFiles, useChangeDiff } from "../../composables/useChangeDiff";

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
const message = useMessage();
const dialog = useDialog();

const { width: listWidth, onHandleDown: onListResize } = useDragWidth(320, {
  min: 200,
  max: 720,
});

const { diffText, diffLoading, selectedEntry } = useChangeDiff();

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
      return isConflictView.value ? "Conflicts" : "Changes";
    case "commit":
      return "Commit";
    case "range":
      return "Range";
    case "conflict":
      return "Conflict";
    default:
      return "Diff";
  }
});

type SectionKey = "conflicts" | "staged" | "unstaged" | "untracked" | "ignored" | "changed";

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
        title: "Changed",
        list,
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
        title: "Conflicts",
        list: files.filter((f) => f.section === "conflicts" && match(f)),
        staged: false,
        showCheckbox: false,
      },
      {
        key: "staged" as SectionKey,
        title: "Staged",
        list: files.filter((f) => f.section === "staged" && match(f)),
        staged: true,
        showCheckbox: !!caps.value?.canStage,
      },
      {
        key: "unstaged" as SectionKey,
        title: "Unstaged",
        list: files.filter((f) => f.section === "unstaged" && match(f)),
        staged: false,
        showCheckbox: !!caps.value?.canStage,
      },
      {
        key: "untracked" as SectionKey,
        title: "Untracked",
        list: files.filter((f) => f.section === "untracked" && match(f)),
        staged: false,
        showCheckbox: !!caps.value?.canStage,
      },
      {
        key: "ignored" as SectionKey,
        title: "Ignored",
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
      title: "Conflicts",
      list: conflicts,
      staged: false,
      showCheckbox: false,
    },
    {
      key: "staged" as SectionKey,
      title: "Staged",
      list: staged.filter(match),
      staged: true,
      showCheckbox: !!caps.value?.canStage,
    },
    {
      key: "unstaged" as SectionKey,
      title: "Unstaged",
      list: unstaged,
      staged: false,
      showCheckbox: !!caps.value?.canStage,
    },
    {
      key: "untracked" as SectionKey,
      title: "Untracked",
      list: untracked,
      staged: false,
      showCheckbox: !!caps.value?.canStage,
    },
    {
      key: "ignored" as SectionKey,
      title: "Ignored",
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

function toChangeFile(f: ChangeFileEntry): ChangeFile {
  return {
    path: f.path,
    status: f.status,
    staged: !!f.staged,
    isDir: f.isDir,
    conflicted: f.conflicted,
    oldPath: f.oldPath,
  };
}

function isSelected(f: ChangeFileEntry) {
  return (
    session.value?.selectedPath === f.path &&
    (session.value.selectedStaged == null ||
      session.value.selectedStaged === !!f.staged)
  );
}

function selectFile(f: ChangeFileEntry | ChangeFile) {
  store.selectChangeFile(f.path, "staged" in f ? (f.staged ?? null) : null);
}

function selectByIndex(i: number) {
  const list = filteredNav.value;
  if (!list.length) return;
  const idx = ((i % list.length) + list.length) % list.length;
  const f = list[idx]!;
  store.selectChangeFile(f.path, f.staged ?? null);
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
  store.selectChangeFile(next.path, next.staged ?? null);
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
  store.selectChangeFile(prev.path, prev.staged ?? null);
}

function toggleDir(key: string) {
  collapsed.value = { ...collapsed.value, [key]: !collapsed.value[key] };
}

function isSectionCollapsed(key: string) {
  return !!sectionCollapsed.value[key];
}

function toggleSection(key: string) {
  sectionCollapsed.value = {
    ...sectionCollapsed.value,
    [key]: !sectionCollapsed.value[key],
  };
}

async function applyStage(list: ChangeFileEntry[], stage: boolean) {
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

function discardFiles(list: ChangeFileEntry[], label: string) {
  if (!list.length || !caps.value?.canDiscard) return;
  dialog.warning({
    title: "丢弃更改",
    content:
      list.length === 1
        ? `确定丢弃 ${label} 的本地修改？此操作不可撤销。`
        : `确定丢弃 ${label} 下 ${list.length} 个文件的本地修改？此操作不可撤销。`,
    positiveText: "丢弃",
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

async function copyPath() {
  const p = session.value?.selectedPath;
  if (!p || !caps.value?.canCopyPath) return;
  try {
    await navigator.clipboard.writeText(p);
    message.success("已复制路径");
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
  return "退出全屏";
});

const focusActionTitle = computed(() => {
  if (!isFocus.value) return "全屏 F";
  if (sourceKind.value === "commit" || sourceKind.value === "range") {
    return "返回提交列表 Esc";
  }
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

  // ⌘/Ctrl+F：打开并聚焦文件搜索（覆盖浏览器默认查找）
  if ((e.metaKey || e.ctrlKey) && (e.key === "f" || e.key === "F")) {
    e.preventDefault();
    void focusSearch(true);
    return;
  }

  if (typing && e.key !== "Escape") return;

  if (e.key === "Escape") {
    e.preventDefault();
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
  if (e.key === "c" && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    void copyPath();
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

defineExpose({ showIgnored, loading });
</script>

<template>
  <div
    v-if="session"
    class="change-browser"
    :class="{ focus: isFocus }"
    :style="{ '--list-w': `${listWidth}px` }"
  >
    <header class="chrome">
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

    <div class="body">
      <div class="file-pane">
        <div class="search-bar">
          <NInput
            ref="filterInput"
            size="small"
            clearable
            round
            placeholder="搜索文件…  ⌘F"
            :value="session.pathFilter"
            @update:value="store.setChangePathFilter"
            @focus="searchFocused = true"
            @blur="searchFocused = false"
          />
          <span v-if="searchActive" class="search-meta">
            {{ matchCount }}/{{ totalFileCount }}
          </span>
        </div>
        <div v-if="workingTreeChrome || sourceKind === 'workingTree' || sourceKind === 'conflict'" class="pane-toolbar">
          <label v-if="workingTreeChrome" class="ignored-toggle">
            <span>显示已忽略</span>
            <NSwitch v-model:value="showIgnored" size="small" />
          </label>
          <NRadioGroup v-model:value="listMode" size="small">
            <NRadioButton value="directory">目录</NRadioButton>
            <NRadioButton value="flat">扁平</NRadioButton>
          </NRadioGroup>
        </div>
        <div v-else class="pane-toolbar">
          <NRadioGroup v-model:value="listMode" size="small">
            <NRadioButton value="directory">目录</NRadioButton>
            <NRadioButton value="flat">扁平</NRadioButton>
          </NRadioGroup>
        </div>

        <NSpin :show="loading">
          <div v-for="section in sections" :key="section.key">
            <div
              v-if="section.list.length"
              class="section"
              :class="`section-${section.key}`"
            >
              <div class="section-title">
                <button
                  type="button"
                  class="twist-btn"
                  @click="toggleSection(section.key)"
                >
                  <span class="twist">{{
                    isSectionCollapsed(section.key) ? "▸" : "▾"
                  }}</span>
                </button>
                <NCheckbox
                  v-if="section.showCheckbox"
                  :checked="section.staged"
                  @click.stop
                  @update:checked="(v: boolean) => applyStage(section.list, v)"
                />
                <button
                  type="button"
                  class="section-btn"
                  @click="toggleSection(section.key)"
                >
                  <span class="section-name">{{ section.title }}</span>
                  <span class="section-count">{{ section.list.length }}</span>
                </button>
              </div>

              <template v-if="!isSectionCollapsed(section.key)">
                <template v-if="listMode === 'flat'">
                  <div
                    v-for="f in section.list"
                    :key="section.key + f.path + String(f.staged)"
                    class="row"
                    :class="{ selected: isSelected(f), conflict: f.conflicted }"
                    @click="selectFile(f)"
                  >
                    <NCheckbox
                      v-if="section.showCheckbox"
                      :checked="section.staged"
                      @click.stop
                      @update:checked="(v: boolean) => applyStage([f], v)"
                    />
                    <span v-else class="check-spacer" />
                    <NIcon class="ico" :component="DocumentOutline" :size="14" />
                    <span class="path" :title="f.path"
                      >{{ f.path }}{{ f.isDir ? "/" : "" }}</span
                    >
                    <span
                      class="file-badge"
                      :class="f.status === 'U' ? 'A' : f.status.charAt(0)"
                    >
                      {{ f.conflicted ? "!" : f.status === "U" ? "A" : f.status.charAt(0) }}
                    </span>
                    <button
                      v-if="caps?.canDiscard && section.key !== 'ignored' && section.key !== 'conflicts'"
                      type="button"
                      class="discard"
                      @click.stop="discardFiles([f], f.path)"
                    >
                      ↩
                    </button>
                  </div>
                </template>
                <ChangeFileTree
                  v-else
                  :nodes="buildChangeTree(section.list.map(toChangeFile))"
                  :section-key="section.key"
                  :section-staged="section.staged"
                  :show-checkbox="section.showCheckbox"
                  :selected-path="session.selectedPath"
                  :selected-staged="session.selectedStaged"
                  :collapsed="collapsed"
                  @select="selectFile"
                  @toggle-file="(file, checked) => applyStage([file], checked)"
                  @toggle-files="(files, checked) => applyStage(files, checked)"
                  @discard="(file) => discardFiles([file], file.path)"
                  @toggle-dir="toggleDir"
                />
              </template>
            </div>
          </div>
          <div v-if="!sections.length" class="empty">
            {{ searchActive ? "无匹配文件" : "无变更文件" }}
          </div>
        </NSpin>
      </div>

      <div class="splitter" title="拖拽调整列表宽度" @mousedown="onListResize" />

      <MergePane
        v-if="selectedEntry?.conflicted && (sourceKind === 'conflict' || isConflictView)"
        :file="session.selectedPath"
      />
      <DiffPane
        v-else
        :file="session.selectedPath"
        :text="diffText"
        :loading="diffLoading"
        :side-by-side="store.settings.diffMode === 'side-by-side'"
      />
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
</template>

<style scoped>
.change-browser {
  flex: 1;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-panel);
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
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  background: var(--accent-soft);
  color: var(--accent);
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

.file-pane {
  overflow: auto;
  padding: 10px 8px;
  background: var(--bg-panel);
  min-width: 0;
}

.search-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 4px 10px;
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--bg-panel);
}

.search-bar :deep(.n-input) {
  flex: 1;
  min-width: 0;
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
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 0 4px 10px;
}

.ignored-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-dim);
  cursor: pointer;
  user-select: none;
}

.section {
  margin-bottom: 12px;
}

.section-title {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px 8px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--text-faint);
}

.twist-btn,
.section-btn {
  border: none;
  background: transparent;
  cursor: pointer;
  padding: 0;
  color: inherit;
  font: inherit;
}

.section-btn {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  letter-spacing: inherit;
  text-transform: inherit;
  text-align: left;
}

.twist {
  width: 12px;
  color: var(--text-faint);
  font-size: 11px;
}

.section-count {
  font-weight: 500;
  color: var(--text-dim);
}

.row {
  display: grid;
  grid-template-columns: 18px 14px 1fr auto auto;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--radius);
  cursor: pointer;
  font-size: 13px;
}

.row:hover {
  background: var(--bg-hover);
}

.row.selected {
  background: var(--accent-soft);
}

.row.conflict .path {
  color: var(--danger);
}

.check-spacer {
  width: 18px;
}

.ico {
  color: var(--text-faint);
}

.path {
  font-family: var(--mono);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text);
}

.file-badge {
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 600;
  color: var(--warn);
  width: 14px;
  text-align: center;
}

.file-badge.A {
  color: var(--ok);
}

.file-badge.D {
  color: var(--danger);
}

.discard {
  border: none;
  background: transparent;
  color: var(--text-faint);
  cursor: pointer;
  opacity: 0;
  border-radius: 3px;
  width: 20px;
  height: 20px;
}

.row:hover .discard {
  opacity: 1;
}

.empty,
.empty-session {
  padding: 36px 24px;
  text-align: center;
  color: var(--text-faint);
  font-size: 13px;
}

.section-conflicts .section-name {
  color: var(--danger);
}
</style>
