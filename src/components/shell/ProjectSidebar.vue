<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useAppStore } from "../../stores/app";
import { NButton, NDropdown, useDialog } from "naive-ui";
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
        <span>Projects</span>
        <div class="head-actions">
          <button type="button" class="link" @click="openAdd">添加</button>
          <button type="button" class="link" @click="store.refreshAllProjects()">刷新</button>
        </div>
      </div>
      <div class="project-list">
        <template v-for="g in projectGroups" :key="g.repoKey">
          <div v-if="g.projects.length > 1" class="group-label" :title="g.repoKey">
            {{ g.label }}
          </div>
          <button
            v-for="p in g.projects"
            :key="p.id"
            type="button"
            class="project-item"
            :class="{
              active: store.activeWorkspace.selectedProjectId === p.id,
              nested: g.projects.length > 1 && p.isWorktree,
            }"
            @click="store.selectProject(p.id)"
            @contextmenu="openContext($event, p)"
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
        <div v-if="!store.activeWorkspace.projects.length" class="empty">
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

    <div class="footer">
      <NButton dashed block size="small" @click="openAdd">
        + 添加项目
      </NButton>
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
  padding: 14px 10px 10px;
}

.section.files {
  flex: 1;
  min-height: 0;
  overflow: auto;
  border-top: 1px solid var(--border);
  margin-top: 4px;
  padding-top: 10px;
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 8px 8px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--text-faint);
}

.link {
  border: none;
  background: none;
  color: var(--accent-deep);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  letter-spacing: 0;
  text-transform: none;
  padding: 0;
}

.link:hover {
  color: var(--accent);
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.project-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.group-label {
  margin: 8px 10px 2px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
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
  padding: 8px 10px 8px 12px;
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
  border-radius: 0 2px 2px 0;
}

.p-name {
  font-size: 13.5px;
  font-weight: 600;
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
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: var(--radius-pill);
  background: var(--bg-muted);
  color: var(--text-dim);
  margin-right: 4px;
}

.tag.dim {
  font-family: var(--mono);
  font-weight: 500;
}

.tag.warn {
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 12%, transparent);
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

.footer {
  margin-top: auto;
  padding: 10px;
  border-top: 1px solid var(--border);
}
</style>
