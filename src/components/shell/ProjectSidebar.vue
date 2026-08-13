<script setup lang="ts">
import { ref, watch } from "vue";
import { useAppStore } from "../../stores/app";
import { NButton, useMessage } from "naive-ui";
import type { FileEntry, ProjectRef } from "../../types";
import { api } from "../../api/tauri";
import AddProjectModal from "./AddProjectModal.vue";
import WorkspaceFileTree from "./WorkspaceFileTree.vue";
import { useDragWidth } from "../../composables/useDragWidth";

const store = useAppStore();
const message = useMessage();
const addShow = ref(false);
const expanded = ref<Record<string, FileEntry[]>>({});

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
          <button type="button" class="link" @click="addShow = true">添加</button>
          <button type="button" class="link" @click="store.refreshAllProjects()">刷新</button>
        </div>
      </div>
      <div class="project-list">
        <button
          v-for="p in store.activeWorkspace.projects"
          :key="p.id"
          type="button"
          class="project-item"
          :class="{ active: store.activeWorkspace.selectedProjectId === p.id }"
          @click="store.selectProject(p.id)"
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
      <NButton dashed block size="small" @click="addShow = true">
        + 添加项目
      </NButton>
    </div>

    <div
      class="splitter"
      title="拖拽调整侧栏宽度"
      @mousedown="onSidebarResize"
    />

    <AddProjectModal v-model:show="addShow" />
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
  padding: 12px 8px 8px;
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
  gap: 2px 8px;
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
  padding: 0 5px;
  border-radius: 3px;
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
  background: var(--bg-muted);
}
</style>
