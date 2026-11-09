<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useAppStore } from "../../stores/app";
import { NDropdown, NIcon, NInput, useDialog } from "naive-ui";
import { AddOutline, RefreshOutline, SearchOutline } from "@vicons/ionicons5";
import { useNotify } from "../../composables/useNotify";
import type { DropdownOption } from "naive-ui";
import type { FileEntry, ProjectRef } from "../../types";
import { api } from "../../api/tauri";
import AddProjectModal from "./AddProjectModal.vue";
import WorkspaceFileTree from "./WorkspaceFileTree.vue";
import { useDragWidth } from "../../composables/useDragWidth";
import { isUnderRoot, pathBasename } from "../../utils/repoPath";

type ProjectGroup = {
  repoKey: string;
  label: string;
  projects: ProjectRef[];
};

const store = useAppStore();
const message = useNotify();
const dialog = useDialog();
const expanded = ref<Record<string, FileEntry[]>>({});
const menuShow = ref(false);
const menuX = ref(0);
const menuY = ref(0);
const menuProject = ref<ProjectRef | null>(null);
const projectQuery = ref("");
const projectButtonRefs = new Map<string, HTMLButtonElement>();

const { width: sidebarWidth, onHandleDown: onSidebarResize } = useDragWidth(268, {
  min: 200,
  max: 480,
});

function statusText(p: ProjectRef) {
  const s = p.summary;
  const op = s.op && s.op !== "none" ? s.op : null;
  if (s.conflicted) return op ? `! ${op}` : "!";
  if (op) return op;
  const parts: string[] = [];
  if (s.dirty) {
    const n = s.stagedCount + s.unstagedCount;
    parts.push(`● M${n || ""}`);
  }
  if (s.ahead) parts.push(`↑${s.ahead}`);
  if (s.behind) parts.push(`↓${s.behind}`);
  if (!parts.length) return "clean";
  return parts.join(" ");
}

function statusClass(p: ProjectRef) {
  if (p.summary.conflicted) return "danger";
  if (p.summary.op && p.summary.op !== "none") return "warn";
  if (p.summary.dirty || p.summary.ahead) return "warn";
  if (p.summary.behind) return "sync";
  return "clean";
}

const projectGroups = computed<ProjectGroup[]>(() => {
  const projects = store.activeWorkspace?.projects ?? [];
  const map = new Map<string, ProjectRef[]>();
  const order: string[] = [];
  for (const p of projects) {
    const key = p.repoKey || p.path;
    if (!map.has(key)) {
      order.push(key);
      map.set(key, []);
    }
    map.get(key)!.push(p);
  }
  return order.map((repoKey) => {
    const list = [...(map.get(repoKey) ?? [])];
    list.sort((a, b) => {
      if (a.isWorktree !== b.isWorktree) return a.isWorktree ? 1 : -1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });
    const main = list.find((p) => !p.isWorktree) ?? list[0];
    const label = main.remoteLabel || main.name;
    return { repoKey, label, projects: list };
  });
});

const filteredProjectGroups = computed<ProjectGroup[]>(() => {
  const query = projectQuery.value.trim().toLocaleLowerCase();
  if (!query) return projectGroups.value;
  return projectGroups.value
    .map((group) => ({
      ...group,
      projects: group.projects.filter((project) =>
        [
          project.name,
          project.branch,
          project.path,
          project.remoteLabel,
          project.summary.remoteShort,
          project.summary.upstream,
        ].some((value) => value?.toLocaleLowerCase().includes(query)),
      ),
    }))
    .filter((group) => group.projects.length > 0);
});

const filteredProjectCount = computed(() =>
  filteredProjectGroups.value.reduce((total, group) => total + group.projects.length, 0),
);

const filteredProjects = computed(() =>
  filteredProjectGroups.value.flatMap((group) => group.projects),
);

function setProjectRef(element: unknown, id: string) {
  if (element instanceof HTMLButtonElement) projectButtonRefs.set(id, element);
  else projectButtonRefs.delete(id);
}

function onProjectKeydown(event: KeyboardEvent, project: ProjectRef) {
  const projects = filteredProjects.value;
  const current = projects.findIndex((item) => item.id === project.id);
  if (current < 0) return;
  let next = -1;
  if (event.key === "ArrowDown") next = Math.min(current + 1, projects.length - 1);
  else if (event.key === "ArrowUp") next = Math.max(current - 1, 0);
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = projects.length - 1;
  if (next < 0 || next === current) return;
  event.preventDefault();
  projectButtonRefs.get(projects[next].id)?.focus();
}

function isLinkedOutside(p: ProjectRef): boolean {
  const root = store.activeWorkspace?.rootPath;
  if (!root) return false;
  return !isUnderRoot(root, p.path);
}

function openAdd() {
  store.openAddProject();
}

function openContext(e: MouseEvent, p: ProjectRef) {
  e.preventDefault();
  menuProject.value = p;
  menuX.value = e.clientX;
  menuY.value = e.clientY;
  menuShow.value = true;
}

const menuOptions = computed<DropdownOption[]>(() => {
  const p = menuProject.value;
  if (!p) return [];
  const opts: DropdownOption[] = [
    { label: "打开", key: "open" },
    { label: "创建 Worktree…", key: "add-wt" },
  ];
  if (p.isWorktree) {
    opts.push({ label: "删除 Worktree…", key: "remove-wt" });
  }
  if (isLinkedOutside(p)) {
    opts.push({ label: "从 Workspace 摘下", key: "unlink" });
  }
  return opts;
});

function onMenuSelect(key: string | number) {
  const p = menuProject.value;
  menuShow.value = false;
  if (!p) return;
  if (key === "open") {
    store.selectProject(p.id);
    return;
  }
  if (key === "add-wt") {
    store.openAddProject({ sourcePath: p.path, branch: p.branch });
    return;
  }
  if (key === "unlink") {
    store.unlinkProject(p.id);
    return;
  }
  if (key === "remove-wt") {
    confirmRemoveWorktree(p);
  }
}

function confirmRemoveWorktree(p: ProjectRef) {
  const dirty = p.summary.dirty || p.summary.conflicted;
  dialog.warning({
    title: "删除 Worktree",
    content: dirty
      ? `「${p.name}」有未提交改动。强制删除将丢弃该工作树上的未提交改动，且无法恢复。`
      : `确定删除 worktree「${p.name}」？（${pathBasename(p.path)}）\n\n会从磁盘移除该目录，不影响主仓库。`,
    positiveText: dirty ? "强制删除" : "删除",
    negativeText: "取消",
    onPositiveClick: async () => {
      try {
        await store.removeWorktreeFromRepo(p.path, p.path, dirty);
      } catch (e) {
        message.error(String(e));
      }
    },
  });
}

function relativeToRoot(full: string): string {
  const root = store.activeWorkspace?.rootPath ?? "";
  const normRoot = root.replace(/\\/g, "/").replace(/\/$/, "");
  const normFull = full.replace(/\\/g, "/");
  if (normFull.startsWith(normRoot + "/")) {
    return normFull.slice(normRoot.length + 1);
  }
  return full;
}

async function onWorkspaceEntry(entry: FileEntry) {
  if (entry.isDir) {
    await toggleDir(entry);
    return;
  }
  await store.openWorkspaceFile(entry.path, entry.name, false);
}

async function toggleDir(entry: FileEntry) {
  if (expanded.value[entry.path]) {
    const next = { ...expanded.value };
    delete next[entry.path];
    expanded.value = next;
    return;
  }
  const ws = store.activeWorkspace;
  if (!ws) return;
  try {
    const rel = relativeToRoot(entry.path);
    const children = await api.listWorkspaceEntries(
      ws.rootPath,
      rel,
      ws.projects.map((p) => p.path),
    );
    expanded.value = { ...expanded.value, [entry.path]: children };
  } catch (e) {
    message.error(String(e));
  }
}

watch(
  () => store.activeWorkspace?.id,
  () => {
    expanded.value = {};
    projectQuery.value = "";
  },
);

watch(
  () => store.activeWorkspace?.workspaceFiles,
  () => {
    // 根层刷新后清空展开，下次点目录会重新拉取磁盘内容
    expanded.value = {};
  },
);
</script>

<template>
  <aside
    v-if="store.activeWorkspace"
    class="sidebar"
    :style="{ width: `${sidebarWidth}px` }"
  >
    <div class="section">
      <div class="section-head">
        <span>项目 <b>{{ store.activeWorkspace.projects.length }}</b></span>
        <div class="head-actions">
          <button type="button" class="icon-btn" title="添加项目" @click="openAdd">
            <NIcon :component="AddOutline" :size="15" />
          </button>
          <button type="button" class="icon-btn" title="刷新项目状态" @click="store.refreshAllProjects()">
            <NIcon :component="RefreshOutline" :size="14" />
          </button>
        </div>
      </div>
      <NInput
        v-if="store.activeWorkspace.projects.length >= 4"
        v-model:value="projectQuery"
        class="project-search"
        size="small"
        clearable
        placeholder="查找项目、分支或远程"
        aria-label="查找项目、分支或远程"
        @keydown.esc.stop="projectQuery = ''"
      >
        <template #prefix><NIcon :component="SearchOutline" :size="14" /></template>
      </NInput>
      <div class="project-list">
        <template v-for="g in filteredProjectGroups" :key="g.repoKey">
          <div v-if="g.projects.length > 1" class="group-label" :title="g.repoKey">
            {{ g.label }}
          </div>
          <button
            v-for="p in g.projects"
            :key="p.id"
            :ref="(element) => setProjectRef(element, p.id)"
            type="button"
            class="project-item"
            :class="{
              active: store.activeWorkspace.selectedProjectId === p.id,
              nested: g.projects.length > 1 && p.isWorktree,
            }"
            :aria-current="store.activeWorkspace.selectedProjectId === p.id ? 'page' : undefined"
            @click="store.selectProject(p.id)"
            @contextmenu="openContext($event, p)"
            @keydown="onProjectKeydown($event, p)"
          >
            <span class="p-name">{{ p.name }}</span>
            <span class="p-branch">{{ p.branch || "—" }}</span>
            <span class="p-meta">
              <span v-if="p.isWorktree" class="tag">worktree</span>
              <span v-if="p.summary.remoteShort" class="tag dim">{{ p.summary.remoteShort }}</span>
              <span v-else-if="!p.summary.upstream" class="tag warn">no remote</span>
            </span>
            <span class="p-status" :class="statusClass(p)">{{ statusText(p) }}</span>
          </button>
        </template>
        <div v-if="projectQuery && !filteredProjectCount" class="empty search-empty">
          没有匹配“{{ projectQuery }}”的项目
        </div>
        <div v-else-if="!store.activeWorkspace.projects.length" class="empty">
          未发现 Git 项目
        </div>
      </div>
    </div>

    <div class="section files">
      <div class="section-head"><span>工作区文件</span></div>
      <div v-if="!store.activeWorkspace.workspaceFiles.length" class="empty faint">
        （无额外工作区文件）
      </div>
      <WorkspaceFileTree
        v-else
        :nodes="store.activeWorkspace.workspaceFiles"
        :expanded="expanded"
        :preview-path="store.activeWorkspace.previewPath"
        @open="onWorkspaceEntry"
      />
    </div>

    <div
      class="splitter"
      title="拖拽调整侧栏宽度"
      @mousedown="onSidebarResize"
    />

    <AddProjectModal v-model:show="store.addProjectShow" />
    <NDropdown
      :show="menuShow"
      :x="menuX"
      :y="menuY"
      :options="menuOptions"
      placement="bottom-start"
      trigger="manual"
      @clickoutside="menuShow = false"
      @select="onMenuSelect"
    />
  </aside>
</template>

<style scoped>
.sidebar {
  position: relative;
  height: 100%;
  background: var(--bg-sidebar);
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  min-height: 0;
  overflow: hidden;
}

.splitter {
  position: absolute;
  top: 0;
  right: -2px;
  bottom: 0;
  width: 5px;
  cursor: col-resize;
  z-index: 3;
  background: transparent;
}

.splitter:hover,
.splitter:active {
  background: var(--splitter-active);
}

.section {
  padding: 12px 8px 10px;
  max-height: 56%;
  overflow-y: auto;
}

.section.files {
  flex: 1;
  min-height: 0;
  overflow: auto;
  border-top: 1px solid var(--border);
  margin-top: 2px;
  padding-top: 10px;
  max-height: none;
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 28px;
  padding: 0 6px 6px 8px;
  font-size: 12px;
  font-weight: 650;
  color: var(--text-dim);
}

.section-head b {
  margin-left: 3px;
  color: var(--text-faint);
  font-size: 11px;
  font-weight: 500;
}

.project-search {
  margin: 0 2px 8px;
  width: calc(100% - 4px);
}

.project-search :deep(.n-input__input-el) {
  font-size: 12px;
}

.icon-btn {
  width: 26px;
  height: 26px;
  border: none;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text-dim);
  cursor: pointer;
  padding: 0;
  display: grid;
  place-items: center;
}

.icon-btn:hover {
  color: var(--text);
  background: var(--bg-hover);
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.project-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.group-label {
  margin: 10px 10px 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.group-label:first-child {
  margin-top: 0;
}

.project-item.nested {
  padding-left: 18px;
}

.project-item {
  width: 100%;
  text-align: left;
  border: none;
  background: transparent;
  min-height: 48px;
  padding: 7px 9px 7px 12px;
  border-radius: var(--radius);
  cursor: pointer;
  color: var(--text);
  position: relative;
  display: grid;
  grid-template-columns: 1fr auto;
  grid-template-rows: auto auto;
  gap: 3px 8px;
}

.project-item:hover {
  background: var(--bg-hover);
}

.project-item.active {
  background: var(--accent-soft);
}

.project-item.active::before {
  content: "";
  position: absolute;
  left: 0;
  top: 7px;
  bottom: 7px;
  width: 3px;
  background: var(--accent);
  border-radius: 0 3px 3px 0;
}

.p-name {
  font-size: 13px;
  font-weight: 500;
  letter-spacing: -0.01em;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.p-branch {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-dim);
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.p-meta {
  font-size: 11px;
  color: var(--text-faint);
}

.tag {
  display: inline-block;
  font-size: 12px;
  font-weight: 400;
  color: var(--text-faint);
  margin-right: 6px;
}

.tag.dim {
  font-family: var(--mono);
  font-weight: 500;
}

.tag.warn {
  color: var(--warn);
}

.p-status {
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 500;
  text-align: right;
}

.p-status.warn {
  color: var(--warn);
}

.p-status.clean {
  color: var(--ok);
}

.p-status.sync {
  color: var(--text-faint);
}

.p-status.danger {
  color: var(--danger);
}

.empty {
  padding: 8px 10px;
  font-size: 12px;
  color: var(--text-dim);
}

.empty.faint {
  color: var(--text-faint);
}

.search-empty {
  padding-block: 18px;
  text-align: center;
  line-height: 1.5;
}

</style>
