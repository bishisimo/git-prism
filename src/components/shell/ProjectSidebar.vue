<script setup lang="ts">
import { hasUncommittedChanges } from "../../utils/projectStatus";
import ProjectStatus from "../common/ProjectStatus.vue";
import ContextMenu from "../common/ContextMenu.vue";
import { computed, ref, watch } from "vue";
import { useAppStore } from "../../stores/app";
import { NDropdown, NIcon, NInput, useDialog } from "naive-ui";
import {
  AddOutline,
  ChevronDownOutline,
  ChevronForwardOutline,
  EllipsisHorizontalOutline,
  GitBranchOutline,
  FolderOutline,
  GridOutline,
  RefreshOutline,
  SearchOutline,
} from "@vicons/ionicons5";
import { useNotify } from "../../composables/useNotify";
import type { DropdownOption } from "naive-ui";
import type { FileEntry, ProjectRef } from "../../types";
import { api } from "../../api/tauri";
import AddProjectModal from "./AddProjectModal.vue";
import WorkspaceFileTree from "./WorkspaceFileTree.vue";
import { useDragWidth } from "../../composables/useDragWidth";
import { isUnderRoot, pathBasename } from "../../utils/repoPath";
import {
  projectMatchesStatus,
  type ProjectStatusFilter,
} from "../../utils/projectStatusFilter";

type ProjectGroup = {
  repoKey: string;
  label: string;
  projects: ProjectRef[];
  totalProjects: number;
};

import { writeClipboard } from "../../utils/clipboard";
import { keyboardContextMenu } from "../../utils/contextMenu";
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
const collapsedGroups = ref<Record<string, boolean>>({});
const refreshing = ref(false);
const statusFilter = ref<ProjectStatusFilter>("all");

const { width: sidebarWidth, onHandleDown: onSidebarResize } = useDragWidth(268, {
  min: 200,
  max: 480,
});

function statusText(p: ProjectRef) {
  const s = p.summary;
  const op = s.op && s.op !== "none" ? s.op : null;
  if (s.conflicted) return op ? `冲突 · ${op}` : "有冲突";
  if (op) return operationLabel(op);
  const parts: string[] = [];
  if (hasUncommittedChanges(s)) {
    const n = s.stagedCount + s.unstagedCount;
    parts.push(n ? `${n} 个变更` : "有未提交改动");
  }
  if (s.ahead) parts.push(`领先 ${s.ahead}`);
  if (s.behind) parts.push(`落后 ${s.behind}`);
  return parts.join(" · ");
}

function operationLabel(op: string) {
  const labels: Record<string, string> = {
    rebase: "变基中",
    merge: "合并中",
    "cherry-pick": "摘取中",
  };
  return labels[op] ?? op;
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
    return { repoKey, label, projects: list, totalProjects: list.length };
  });
});

const statusFilters = computed(() => {
  const projects = store.activeWorkspace?.projects ?? [];
  const options: Array<{ key: ProjectStatusFilter; label: string }> = [
    { key: "all", label: "全部" },
    { key: "changed", label: "变更" },
    { key: "sync", label: "同步" },
    { key: "conflict", label: "操作" },
  ];
  return options.map((option) => ({
    ...option,
    count: projects.filter((project) =>
      projectMatchesStatus(project, option.key),
    ).length,
  }));
});

const activeStatusFilter = computed(
  () => statusFilters.value.find((item) => item.key === statusFilter.value)!,
);

const hasProjectFilter = computed(
  () => !!projectQuery.value.trim() || statusFilter.value !== "all",
);

const filteredProjectGroups = computed<ProjectGroup[]>(() => {
  const query = projectQuery.value.trim().toLocaleLowerCase();
  return projectGroups.value
    .map((group) => ({
      ...group,
      projects: group.projects.filter(
        (project) =>
          projectMatchesStatus(project, statusFilter.value) &&
          (!query ||
            [
              project.name,
              project.branch,
              project.path,
              project.remoteLabel,
              project.summary.remoteShort,
              project.summary.upstream,
            ].some((value) => value?.toLocaleLowerCase().includes(query))),
      ),
    }))
    .filter((group) => group.projects.length > 0);
});

function clearProjectFilters() {
  projectQuery.value = "";
  statusFilter.value = "all";
}

const filteredProjectCount = computed(() =>
  filteredProjectGroups.value.reduce((total, group) => total + group.projects.length, 0),
);

const filteredProjects = computed(() =>
  filteredProjectGroups.value.flatMap((group) =>
    groupIsCollapsed(group.repoKey) ? [] : group.projects,
  ),
);

function groupIsCollapsed(repoKey: string) {
  if (hasProjectFilter.value) return false;
  return !!collapsedGroups.value[repoKey];
}

function toggleGroup(repoKey: string) {
  collapsedGroups.value = {
    ...collapsedGroups.value,
    [repoKey]: !collapsedGroups.value[repoKey],
  };
}

function addWorktree(group: ProjectGroup) {
  const source = group.projects.find((p) => !p.isWorktree) ?? group.projects[0];
  if (source) store.openAddProject({ sourcePath: source.path, branch: source.branch });
}

const activeRepoKey = computed(() => {
  const project = store.activeProject;
  return project?.repoKey || project?.path || null;
});

watch(activeRepoKey, (repoKey) => {
  if (!repoKey || projectQuery.value.trim()) return;
  if (collapsedGroups.value[repoKey]) {
    collapsedGroups.value = { ...collapsedGroups.value, [repoKey]: false };
  }
});

async function refreshProjects() {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    await store.refreshAllProjects();
  } catch (e) {
    message.error(`刷新项目状态失败：${e}`);
  } finally {
    refreshing.value = false;
  }
}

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
    { label: "查看变更", key: "changes" },
    { label: "浏览分支", key: "branches" },
    { label: "浏览文件", key: "files" },
    { type: "divider", key: "project-copy" },
    { label: "复制项目路径", key: "copy-path" },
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
  if (key === "copy-path") { void writeClipboard(p.path).then(() => message.success("已复制路径")).catch(e => message.error(String(e))); return; }
  if (key === "changes" || key === "branches" || key === "files") {
    store.selectProject(p.id);
    store.setMainView(key);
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
    statusFilter.value = "all";
    collapsedGroups.value = {};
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
    <nav class="workspace-nav" aria-label="工作区导航">
      <span class="workspace-label">工作区</span>
      <button class="workspace-overview" :class="{ active: store.activeWorkspace.mainView === 'overview' }" :aria-current="store.activeWorkspace.mainView === 'overview' ? 'page' : undefined" @click="store.showOverview()">
        <NIcon :component="GridOutline" :size="17" />工作区总览
        <span>{{ store.activeWorkspace.projects.length }}</span>
      </button>
    </nav>
    <div class="section">
      <div class="section-head">
        <div class="section-title">
          <span>项目与工作树</span>
          <span class="total-count">{{ store.activeWorkspace.projects.length }}</span>
          <span v-if="hasProjectFilter" class="filtered-count">
            显示 {{ filteredProjectCount }}
          </span>
        </div>
        <div class="head-actions">
          <button type="button" class="icon-btn primary" title="添加项目" aria-label="添加项目" @click="openAdd">
            <NIcon :component="AddOutline" :size="15" />
          </button>
          <button
            type="button"
            class="icon-btn"
            :class="{ busy: refreshing }"
            title="刷新所有项目状态"
            :disabled="refreshing"
            @click="refreshProjects"
          >
            <NIcon :component="RefreshOutline" :size="14" />
          </button>
        </div>
      </div>
      <NInput
        v-if="store.activeWorkspace.projects.length >= 2"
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
      <div
        v-if="store.activeWorkspace.projects.length > 1"
        class="status-filters"
        role="group"
        aria-label="按项目状态筛选"
      >
        <button
          v-for="filter in statusFilters"
          :key="filter.key"
          type="button"
          class="status-filter"
          :class="{ active: statusFilter === filter.key }"
          :aria-pressed="statusFilter === filter.key"
          @click="statusFilter = filter.key"
        >
          <span>{{ filter.label }}</span>
          <span class="status-filter-count">{{ filter.count }}</span>
        </button>
      </div>
      <div class="project-list">
        <template v-for="g in filteredProjectGroups" :key="g.repoKey">
          <div
            v-if="g.totalProjects > 1"
            class="group-label"
            :class="{ collapsed: groupIsCollapsed(g.repoKey), active: activeRepoKey === g.repoKey }"
            :title="g.repoKey"
          >
            <button
              type="button"
              class="group-toggle"
              :aria-expanded="!groupIsCollapsed(g.repoKey)"
              :aria-label="`${groupIsCollapsed(g.repoKey) ? '展开' : '折叠'} ${g.label}`"
              @click="toggleGroup(g.repoKey)"
            >
              <NIcon
                :component="groupIsCollapsed(g.repoKey) ? ChevronForwardOutline : ChevronDownOutline"
                :size="13"
              />
            </button>
            <span class="group-icon"><NIcon :component="GitBranchOutline" :size="13" /></span>
            <span class="group-name">{{ g.label }}</span>
            <span class="group-count">
              {{ hasProjectFilter ? `${g.projects.length}/${g.totalProjects}` : g.totalProjects }}
            </span>
            <button
              type="button"
              class="group-add"
              :title="`为 ${g.label} 创建 worktree`"
              :aria-label="`为 ${g.label} 创建 worktree`"
              @click="addWorktree(g)"
            >
              <NIcon :component="AddOutline" :size="14" />
            </button>
          </div>
          <div
            v-for="p in g.projects"
            v-show="!groupIsCollapsed(g.repoKey) || hasProjectFilter"
            :key="p.id"
            class="project-row"
            :class="{ changed: hasUncommittedChanges(p.summary), conflicted: p.summary.conflicted, active: store.activeWorkspace.selectedProjectId === p.id, nested: g.totalProjects > 1 && p.isWorktree }"
            @contextmenu="openContext($event, p)"
          >
            <button
              :ref="(element) => setProjectRef(element, p.id)"
              type="button"
              class="project-select"
              :aria-current="store.activeWorkspace.selectedProjectId === p.id ? 'page' : undefined"
              :aria-label="`${p.name}, ${p.branch || '无分支'}${statusText(p) ? `, ${statusText(p)}` : ''}`"
              @click="store.selectProject(p.id)"
              @keydown="onProjectKeydown($event, p); keyboardContextMenu($event, e => openContext(e, p))"
            >
              <span class="project-mark" :class="{ worktree: p.isWorktree }" aria-hidden="true">
                <NIcon :component="p.isWorktree ? GitBranchOutline : FolderOutline" :size="17" />
              </span>
              <span class="project-main">
                <span class="p-name" :title="p.name">{{ p.name }}</span>
                <span class="p-branch" :title="p.branch || '未检出分支'">{{ p.branch || "未检出分支" }}</span>
                <ProjectStatus :summary="p.summary" compact />
              </span>
            </button>
            <button
              type="button"
              class="project-more"
              :title="`${p.name} 的更多操作`"
              :aria-label="`${p.name} 的更多操作`"
              @click="openContext($event, p)"
            >
              <NIcon :component="EllipsisHorizontalOutline" :size="16" />
            </button>
          </div>
        </template>
        <div v-if="hasProjectFilter && !filteredProjectCount" class="empty search-empty">
          <span v-if="projectQuery && statusFilter !== 'all'">没有匹配“{{ projectQuery }}”且属于“{{ activeStatusFilter.label }}”的项目</span>
          <span v-else-if="projectQuery">没有匹配“{{ projectQuery }}”的项目</span>
          <span v-else>没有属于“{{ activeStatusFilter.label }}”的项目</span>
          <button type="button" class="empty-action center" @click="clearProjectFilters">
            清除筛选
          </button>
        </div>
        <div v-else-if="!store.activeWorkspace.projects.length" class="empty">
          未发现 Git 项目
          <button type="button" class="empty-action" @click="openAdd">添加项目</button>
        </div>
      </div>
    </div>

    <div v-if="store.activeWorkspace.workspaceFiles.length" class="section files">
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
    <ContextMenu
      v-model:show="menuShow"
      :x="menuX"
      :y="menuY"
      :options="menuOptions"
      @select="onMenuSelect"
    />
  </aside>
</template>

<style scoped>
.workspace-nav { padding: 14px 10px 4px; display: grid; gap: 12px; }
.workspace-label { padding: 0 10px; font-size: 10px; color: var(--text-dim); letter-spacing: 1.7px; }
.workspace-overview { display: flex; align-items: center; gap: 11px; padding: 11px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--text-dim); cursor: pointer; font: inherit; }
.workspace-overview span { margin-left: auto; font: 11px var(--mono); }
.workspace-overview.active { background: var(--accent-soft); border-color: var(--selected-border); color: var(--accent-deep); }
.workspace-overview:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.p-status.clean { color: var(--ok); }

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
  padding: 12px 8px 8px;
  flex: 1;
  min-height: 150px;
  overflow-y: auto;
}

.section.files {
  flex: 0 1 34%;
  min-height: 120px;
  overflow: auto;
  border-top: 1px solid var(--border);
  margin-top: 0;
  padding-top: 8px;
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 30px;
  padding: 0 5px 5px 7px;
  font-size: 12px;
  font-weight: 650;
  color: var(--text);
}

.section-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.total-count,
.group-count {
  min-width: 19px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: 5px;
  color: var(--text-dim);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  font-weight: 500;
}

.filtered-count {
  min-width: 0;
  color: var(--text-faint);
  font-size: 11px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.project-search {
  margin: 0 2px 6px;
  width: calc(100% - 4px);
}

.project-search :deep(.n-input__input-el) {
  font-size: 12px;
}

.status-filters {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 2px;
  margin: 0 2px 7px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-panel);
}

.status-filter {
  min-width: 0;
  height: 25px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 0 4px;
  border: 0;
  border-radius: 4px;
  color: var(--text-faint);
  background: transparent;
  cursor: pointer;
  font-size: 10px;
}

.status-filter:hover {
  color: var(--text);
  background: var(--bg-hover);
}

.status-filter.active {
  color: var(--text);
  background: var(--bg-active);
  box-shadow: inset 0 0 0 1px var(--border);
}

.status-filter-count {
  min-width: 12px;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
}

.status-filter.active .status-filter-count {
  color: var(--accent);
  font-weight: 600;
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

.icon-btn.primary {
  color: var(--accent);
  background: var(--bg-active);
  box-shadow: inset 0 0 0 1px var(--selected-border);
}

.icon-btn:disabled {
  cursor: default;
  opacity: 0.55;
}

.icon-btn.busy :deep(svg) {
  animation: project-refresh 0.8s linear infinite;
}

@keyframes project-refresh {
  to { transform: rotate(360deg); }
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.project-list {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.group-label {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  min-height: 30px;
  margin: 8px 2px 2px;
  padding: 0 5px;
  border-radius: var(--radius);
  color: var(--text-dim);
  background: color-mix(in srgb, var(--bg-panel) 50%, transparent);
}

.group-label:first-child {
  margin-top: 2px;
}

.group-label.active {
  color: var(--text);
}

.group-toggle,
.group-add {
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 5px;
  color: var(--text-faint);
  background: transparent;
  cursor: pointer;
}

.group-toggle:hover,
.group-add:hover {
  color: var(--text);
  background: var(--bg-hover);
}

.group-icon {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  color: var(--accent);
}

.group-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  font-weight: 600;
}

.group-count {
  min-width: 18px;
  height: 17px;
  margin-left: auto;
  border-color: transparent;
  background: var(--bg-hover);
}

.group-add {
  color: var(--accent);
}

.group-label.collapsed {
  margin-bottom: 3px;
}

.project-summary {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px 7px;
  color: var(--text-faint);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.summary-mark {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 2px;
  background: var(--accent);
}

.summary-separator {
  color: var(--border-strong);
}

.project-row {
  position: relative;
  display: flex;
  align-items: stretch;
  min-width: 0;
  margin: 0 2px;
  border-radius: 6px;
  border: 1px solid transparent;
}

.project-row.nested {
  margin-left: 13px;
}

.project-row.active {
  border-color: var(--selected-border);
  background: var(--bg-hover);
}

.project-row.active::before {
  content: "";
  position: absolute;
  left: 0;
  top: 8px;
  bottom: 8px;
  width: 3px;
  border-radius: 0 2px 2px 0;
  background: var(--accent);
}

.project-row.changed::before {
  content: "";
  position: absolute;
  left: 0;
  top: 8px;
  bottom: 8px;
  width: 3px;
  border-radius: 0 2px 2px 0;
  background: var(--status-changed);
}

.project-row.changed .project-mark { color: var(--status-changed); }
.project-row.conflicted::before { background: var(--danger); }
.project-row.conflicted .project-mark { color: var(--danger); }
.project-main :deep(.project-statuses) { justify-content: flex-start; margin-top: 3px; }

.project-row:hover:not(.active) {
  background: var(--bg-hover);
}

.project-select {
  flex: 1;
  min-width: 0;
  min-height: 58px;
  display: grid;
  grid-template-columns: 17px minmax(0, 1fr);
  align-items: center;
  gap: 9px;
  padding: 10px 5px 10px 10px;
  border: none;
  border-radius: 6px;
  color: var(--text);
  background: transparent;
  cursor: pointer;
  text-align: left;
}

.project-select:focus-visible,
.project-more:focus-visible,
.group-toggle:focus-visible,
.group-add:focus-visible,
.empty-action:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.project-mark { align-self: start; padding-top: 2px; color: var(--text-dim); }

.project-mark.worktree {
  color: var(--info);
}

.p-name {
  font-size: 12px;
  font-weight: 600;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.project-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.p-branch {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-dim);
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.p-meta {
  min-height: 13px;
  display: flex;
  align-items: center;
  gap: 5px;
  overflow: hidden;
  font-size: 10px;
  color: var(--text-faint);
}

.tag {
  flex-shrink: 0;
  font-size: 10px;
  line-height: 1.2;
  color: var(--text-faint);
}

.tag.dim {
  font-family: var(--mono);
  font-weight: 500;
}

.tag.warn {
  color: var(--warn);
}

.p-status {
  align-self: start;
  padding-top: 7px;
  max-width: 94px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--text-faint);
  font-size: 10px;
  line-height: 1.3;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.p-status > span:last-child {
  overflow: hidden;
  text-overflow: ellipsis;
}

.status-dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 50%;
  background: currentColor;
}

.p-status.warn {
  color: var(--warn);
}

.p-status.danger {
  color: var(--danger);
}

.project-more {
  width: 27px;
  min-height: 58px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  margin-right: 2px;
  border: 0;
  border-radius: 5px;
  color: var(--text-faint);
  background: transparent;
  cursor: pointer;
  opacity: 0.65;
}

.project-more:hover,
.project-row:focus-within .project-more,
.project-row:hover .project-more {
  color: var(--text);
  background: var(--bg-hover);
  opacity: 1;
}

.project-row.active .project-more:hover {
  background: color-mix(in srgb, var(--accent) 14%, var(--bg-panel));
}

@container (max-width: 235px) {
  .project-select {
    grid-template-columns: 22px minmax(0, 1fr);
    gap: 5px;
    padding-left: 6px;
  }

  .project-mark {
    width: 21px;
    height: 21px;
  }

  .p-status {
    display: none;
  }

  .project-more {
    width: 24px;
  }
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

.empty-action {
  display: block;
  margin-top: 8px;
  padding: 0;
  border: 0;
  color: var(--accent);
  background: transparent;
  font: inherit;
  cursor: pointer;
}

.empty-action.center {
  margin-inline: auto;
}

</style>
