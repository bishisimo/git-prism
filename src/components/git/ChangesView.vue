<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  NCheckbox,
  NDropdown,
  NIcon,
  NSpin,
  NSwitch,
  NRadioGroup,
  NRadioButton,
  useDialog,
  useMessage,
} from "naive-ui";
import type { DropdownOption } from "naive-ui";
import { DocumentOutline } from "@vicons/ionicons5";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import type { ChangeFile } from "../../types";
import DiffPane from "./DiffPane.vue";
import CommitBar from "./CommitBar.vue";
import ChangeFileTree from "./ChangeFileTree.vue";
import type { ChangeContextTarget } from "./ChangeFileTree.vue";
import { buildChangeTree } from "../../utils/changeGroups";
import { useDragWidth } from "../../composables/useDragWidth";

type SectionKey = "staged" | "unstaged" | "untracked" | "ignored";

type MenuTarget = {
  section: SectionKey;
  kind: "file" | "dir";
  path: string;
  files: ChangeFile[];
  isDir: boolean;
};

const store = useAppStore();
const message = useMessage();
const dialog = useDialog();

const { width: listWidth, onHandleDown: onListResize } = useDragWidth(340, {
  min: 200,
  max: 720,
});

const loading = ref(false);
const files = ref<ChangeFile[]>([]);
const ignored = ref<ChangeFile[]>([]);
const selected = ref<{ path: string; staged: boolean } | null>(null);
const diffText = ref("");
const diffLoading = ref(false);
const listMode = ref<"directory" | "flat">("directory");
const showIgnored = ref(false);
const collapsed = ref<Record<string, boolean>>({});
/** section 折叠态；Untracked / Ignored 默认折叠 */
const sectionCollapsed = ref<Record<string, boolean>>({
  untracked: true,
  ignored: true,
});

const menuShow = ref(false);
const menuX = ref(0);
const menuY = ref(0);
const menuTarget = ref<MenuTarget | null>(null);

const staged = computed(() => files.value.filter((f) => f.staged));
const unstaged = computed(() => files.value.filter((f) => !f.staged && f.status !== "U"));
const untracked = computed(() => files.value.filter((f) => !f.staged && f.status === "U"));

const sections = computed(() => {
  const list: {
    key: SectionKey;
    title: string;
    list: ChangeFile[];
    staged: boolean;
    showCheckbox: boolean;
  }[] = [
    { key: "staged", title: "Staged", list: staged.value, staged: true, showCheckbox: true },
    { key: "unstaged", title: "Unstaged", list: unstaged.value, staged: false, showCheckbox: true },
    {
      key: "untracked",
      title: "Untracked",
      list: untracked.value,
      staged: false,
      showCheckbox: true,
    },
  ];
  if (showIgnored.value) {
    list.push({
      key: "ignored",
      title: "Ignored",
      list: ignored.value,
      staged: false,
      showCheckbox: false,
    });
  }
  return list;
});

const menuOptions = computed<DropdownOption[]>(() => {
  const t = menuTarget.value;
  if (!t) return [];
  const opts: DropdownOption[] = [];
  const isDir = t.kind === "dir" || t.isDir;

  if (t.section === "untracked") {
    opts.push({
      label: isDir ? "添加到 .gitignore（目录）" : "添加到 .gitignore",
      key: "gitignore",
    });
    opts.push({
      label: isDir ? "Stage 全部" : "Stage",
      key: "stage",
      disabled: isDir && t.files.length === 0,
    });
  } else if (t.section === "unstaged") {
    opts.push({
      label: isDir ? "Stage 全部" : "Stage",
      key: "stage",
      disabled: isDir && t.files.length === 0,
    });
    opts.push({
      label: isDir ? "丢弃全部" : "丢弃更改",
      key: "discard",
      disabled: isDir && t.files.length === 0,
    });
  } else if (t.section === "staged") {
    opts.push({
      label: isDir ? "Unstage 全部" : "Unstage",
      key: "unstage",
      disabled: isDir && t.files.length === 0,
    });
  }
  // ignored：一期仅展示，无操作项
  return opts;
});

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

function resetSectionCollapsed() {
  sectionCollapsed.value = { untracked: true, ignored: true };
}

async function reload() {
  const project = store.activeProject;
  if (!project) return;
  loading.value = true;
  try {
    const payload = await api.getChanges(project.path, showIgnored.value);
    files.value = payload.files;
    ignored.value = payload.ignored ?? [];
    if (selected.value) {
      const still = files.value.find(
        (f) => f.path === selected.value!.path && f.staged === selected.value!.staged,
      );
      if (!still) {
        selected.value = null;
      }
    }
    await loadDiff();
    await store.refreshActiveProject();
  } catch (e) {
    message.error(String(e));
  } finally {
    loading.value = false;
  }
}

async function loadDiff() {
  const project = store.activeProject;
  if (!project || !selected.value) {
    diffText.value = "";
    return;
  }
  diffLoading.value = true;
  try {
    const file = files.value.find(
      (f) => f.path === selected.value!.path && f.staged === selected.value!.staged,
    );
    if (file?.status === "U") {
      const content = await api.readFile(project.path, selected.value.path);
      diffText.value = content
        .split("\n")
        .map((l) => `+${l}`)
        .join("\n");
      return;
    }
    diffText.value = await api.getDiff(
      project.path,
      selected.value.path,
      selected.value.staged,
    );
  } catch (e) {
    diffText.value = String(e);
  } finally {
    diffLoading.value = false;
  }
}

function selectFile(f: ChangeFile) {
  if (f.isDir) return;
  selected.value = { path: f.path, staged: f.staged };
  void loadDiff();
}

function isSelected(f: ChangeFile) {
  return selected.value?.path === f.path && selected.value.staged === f.staged;
}

async function applyStage(list: ChangeFile[], checked: boolean) {
  const project = store.activeProject;
  if (!project || !list.length) return;
  const paths = [...new Set(list.map((f) => f.path))];
  try {
    if (checked) await api.stageFiles(project.path, paths);
    else await api.unstageFiles(project.path, paths);
    await reload();
  } catch (e) {
    message.error(String(e));
  }
}

function toggleFile(f: ChangeFile, checked: boolean) {
  void applyStage([f], checked);
}

function toggleFiles(list: ChangeFile[], checked: boolean) {
  void applyStage(list, checked);
}

function discard(f: ChangeFile) {
  discardFiles([f], f.path);
}

function discardFiles(list: ChangeFile[], label: string) {
  if (!list.length) return;
  const n = list.length;
  dialog.warning({
    title: "丢弃更改",
    content:
      n === 1
        ? `确定丢弃 ${label} 的本地修改？此操作不可撤销。`
        : `确定丢弃 ${label} 下 ${n} 个文件的本地修改？此操作不可撤销。`,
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
        await reload();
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
    await reload();
  } catch (e) {
    message.error(String(e));
  }
}

function openContext(section: SectionKey, payload: ChangeContextTarget) {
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
  // Ignored 一期仅展示，无菜单项
  if (section === "ignored") {
    menuShow.value = false;
    return;
  }
  menuX.value = payload.event.clientX;
  menuY.value = payload.event.clientY;
  menuShow.value = true;
}

function onFlatContext(e: MouseEvent, section: SectionKey, f: ChangeFile) {
  e.preventDefault();
  openContext(section, {
    event: e,
    kind: "file",
    path: f.path,
    files: [f],
    isDir: !!f.isDir,
  });
}

function onMenuSelect(key: string | number) {
  const t = menuTarget.value;
  menuShow.value = false;
  if (!t) return;
  if (key === "gitignore") {
    void addToGitignore(t.path, t.kind === "dir" || t.isDir);
  } else if (key === "stage") {
    void applyStage(t.files, true);
  } else if (key === "unstage") {
    void applyStage(t.files, false);
  } else if (key === "discard") {
    discardFiles(t.files, t.path);
  }
}

watch(showIgnored, () => {
  void reload();
});

watch(
  () => store.activeProject?.path,
  () => {
    selected.value = null;
    collapsed.value = {};
    resetSectionCollapsed();
    ignored.value = [];
    void reload();
  },
  { immediate: true },
);
</script>

<template>
  <div class="changes">
    <NSpin :show="loading" class="spin">
      <div class="layout" :style="{ '--list-w': `${listWidth}px` }">
        <div class="file-pane">
          <div class="pane-toolbar">
            <label class="ignored-toggle">
              <span>显示已忽略</span>
              <NSwitch v-model:value="showIgnored" size="small" />
            </label>
            <NRadioGroup v-model:value="listMode" size="small">
              <NRadioButton value="directory">目录</NRadioButton>
              <NRadioButton value="flat">扁平</NRadioButton>
            </NRadioGroup>
          </div>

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
                  <span class="twist">{{ isSectionCollapsed(section.key) ? "▸" : "▾" }}</span>
                </button>
                <NCheckbox
                  v-if="section.showCheckbox"
                  :checked="section.staged"
                  @click.stop
                  @update:checked="(v: boolean) => toggleFiles(section.list, v)"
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
                    :key="section.key + f.path"
                    class="row"
                    :class="{ selected: isSelected(f) }"
                    @click="selectFile(f)"
                    @contextmenu="onFlatContext($event, section.key, f)"
                  >
                    <NCheckbox
                      v-if="section.showCheckbox"
                      :checked="section.staged"
                      @click.stop
                      @update:checked="(v: boolean) => toggleFile(f, v)"
                    />
                    <span v-else class="check-spacer" />
                    <NIcon class="ico" :component="DocumentOutline" :size="14" />
                    <span class="path" :title="f.path">{{ f.path }}{{ f.isDir ? "/" : "" }}</span>
                    <span class="badge" :class="f.status === 'U' ? 'A' : f.status">
                      {{ f.status === "U" ? "A" : f.status }}
                    </span>
                    <button
                      v-if="section.key !== 'ignored'"
                      type="button"
                      class="discard"
                      @click.stop="discard(f)"
                    >
                      ↩
                    </button>
                  </div>
                </template>

                <ChangeFileTree
                  v-else
                  :nodes="buildChangeTree(section.list)"
                  :section-key="section.key"
                  :section-staged="section.staged"
                  :show-checkbox="section.showCheckbox"
                  :selected-path="selected?.path ?? null"
                  :selected-staged="selected?.staged ?? null"
                  :collapsed="collapsed"
                  @select="selectFile"
                  @toggle-file="toggleFile"
                  @toggle-files="toggleFiles"
                  @discard="discard"
                  @toggle-dir="toggleDir"
                  @contextmenu="openContext(section.key, $event)"
                />
              </template>
            </div>
          </div>

          <div
            v-if="!files.length && !(showIgnored && ignored.length) && !loading"
            class="empty"
          >
            工作区干净
          </div>
        </div>
        <div class="splitter" title="拖拽调整列表宽度" @mousedown="onListResize" />
        <DiffPane
          :file="selected?.path ?? null"
          :text="diffText"
          :loading="diffLoading"
          :side-by-side="store.settings.diffMode === 'side-by-side'"
        />
      </div>
    </NSpin>
    <CommitBar :staged-count="staged.length" @committed="reload" />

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
  </div>
</template>

<style scoped>
.changes {
  flex: 1;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.spin {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.spin :deep(.n-spin-container),
.spin :deep(.n-spin-content) {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.layout {
  flex: 1;
  min-height: 0;
  height: 100%;
  display: grid;
  grid-template-columns: var(--list-w, 340px) 3px 1fr;
  overflow: hidden;
}

.file-pane {
  overflow: auto;
  padding: 10px 8px;
  background: var(--bg-panel);
  min-width: 0;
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

.twist-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  padding: 0;
  color: inherit;
}

.section-btn {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  padding: 0;
  color: inherit;
  font: inherit;
  letter-spacing: inherit;
  text-transform: inherit;
  text-align: left;
}

.twist {
  width: 12px;
  color: var(--text-faint);
  font-size: 11px;
  flex-shrink: 0;
}

.section-name {
  flex: 1;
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

.check-spacer {
  width: 18px;
}

.row:hover {
  background: var(--bg-hover);
}

.row.selected {
  background: var(--accent-soft);
}

.ico {
  color: var(--text-faint);
  flex-shrink: 0;
}

.path {
  font-family: var(--mono);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text);
}

.section-unstaged .path {
  color: var(--info);
}

.section-unstaged .ico {
  color: color-mix(in srgb, var(--info) 55%, var(--text-faint));
}

.section-untracked .path {
  color: var(--danger);
}

.section-untracked .ico {
  color: color-mix(in srgb, var(--danger) 50%, var(--text-faint));
}

.section-staged .path {
  color: color-mix(in srgb, var(--ok) 35%, var(--text));
}

.section-ignored .path,
.section-ignored .ico {
  color: var(--text-faint);
}

.row.selected .path {
  font-weight: 500;
}

.badge {
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 600;
  color: var(--warn);
  width: 14px;
  text-align: center;
}

.badge.A {
  color: var(--ok);
}

.badge.D {
  color: var(--danger);
}

.badge.I {
  color: var(--text-faint);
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

.discard:hover {
  background: var(--bg-muted);
  color: var(--danger);
}

.row:hover .discard {
  opacity: 1;
}

.empty {
  padding: 36px 24px;
  text-align: center;
  color: var(--text-faint);
  font-size: 13px;
}
</style>
