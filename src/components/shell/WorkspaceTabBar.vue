<script setup lang="ts">
import { useAppStore } from "../../stores/app";
import { NButton, NDropdown } from "naive-ui";
import type { DropdownOption } from "naive-ui";
import { computed, nextTick, ref } from "vue";
import { AddOutline, SettingsOutline, ChevronDownOutline } from "@vicons/ionicons5";
import { NIcon } from "naive-ui";
import BlueprintWizardModal from "./BlueprintWizardModal.vue";
import NewWorkspaceModal from "./NewWorkspaceModal.vue";
import WatchBell from "./WatchBell.vue";
import ErrorBell from "./ErrorBell.vue";
import { useBranchWatchPoller } from "../../composables/useBranchWatchPoller";
import { useAutoRefreshOnFocus } from "../../composables/useAutoRefreshOnFocus";

import ContextMenu from "../common/ContextMenu.vue";
import { keyboardContextMenu } from "../../utils/contextMenu";
import { writeClipboard } from "../../utils/clipboard";
import { useNotify } from "../../composables/useNotify";

const store = useAppStore();
const message = useNotify();
const menuShow = ref(false);
const menuX = ref(0);
const menuY = ref(0);
const menuId = ref<string | null>(null);
const menuOptions = computed<DropdownOption[]>(() => [
  { key: 'overview', label: '工作区总览' },
  { key: 'add-project', label: '添加项目…' },
  { key: 'copy-path', label: '复制工作区路径' },
  { type: 'divider', key: 'workspace-actions' },
  { key: 'close', label: '关闭工作区' },
]);
function openContext(event: MouseEvent, id: string) {
  event.preventDefault();
  menuId.value = id;
  menuX.value = event.clientX;
  menuY.value = event.clientY;
  menuShow.value = true;
}
async function onMenuSelect(key: string | number) {
  const workspace = store.workspaces.find(w => w.id === menuId.value);
  if (!workspace) return;
  try {
    if (key === 'copy-path') { await writeClipboard(workspace.rootPath); message.success('已复制路径'); }
    if (key === 'close') await store.closeWorkspace(workspace.id);
    if (key === 'overview' || key === 'add-project') {
      store.selectWorkspace(workspace.id);
      if (key === 'overview') store.showOverview();
      else store.openAddProject();
    }
  } catch (error) { message.error(String(error)); }
}
const wizardShow = ref(false);
const newWsShow = ref(false);
const tabRefs: HTMLButtonElement[] = [];

const watchEnabled = computed(() => store.settings.watchedBaselines.length > 0);
const { probing, probeNow } = useBranchWatchPoller({
  enabled: watchEnabled,
});

useAutoRefreshOnFocus(() => {
  if (watchEnabled.value) void probeNow();
}, { debounceMs: 400 });

const recentOptions = computed<DropdownOption[]>(() => [
  ...store.workspaces.map(w => ({ label: `${w.name}${w.id === store.activeWorkspaceId ? ' · 当前' : ''}`, key: `active:${w.id}` })),
  { type: 'divider', key: 'recent-divider' },
  ...store.settings.recentWorkspaces.filter(path => !store.workspaces.some(w => w.rootPath === path))
    .map(path => ({ label: path.split(/[/\\]/).pop() || path, key: `recent:${path}` })),
  { key: 'open-other', label: '打开其他工作区…' },
]);

function recentMenuProps() {
  return { style: "max-height: 360px; overflow-y: auto;" };
}

const addOptions = computed<DropdownOption[]>(() => [
  { label: "打开工作区…", key: "open" },
  { label: "新建工作区…", key: "new" },
  { label: "从蓝图创建…", key: "blueprint" },
  { label: "管理蓝图…", key: "manage" },
]);

function onRecentSelect(key: string) {
  if (key === 'open-other') void store.pickAndOpenWorkspace();
  else if (key.startsWith('active:')) store.selectWorkspace(key.slice(7));
  else if (key.startsWith('recent:')) void store.openWorkspacePath(key.slice(7));
}

function onAddSelect(key: string) {
  if (key === "open") void store.pickAndOpenWorkspace();
  if (key === "new") newWsShow.value = true;
  if (key === "blueprint") wizardShow.value = true;
  if (key === "manage") {
    const ws = store.activeWorkspace;
    if (ws) {
      ws.selectedProjectId = null;
      ws.mainView = "blueprints";
    }
    store.blueprintsPageOpen = true;
  }
}

function workspaceDirty(id: string) {
  const ws = store.workspaces.find((w) => w.id === id);
  return ws?.projects.some(
    (p) => p.summary.dirty || p.summary.conflicted || (p.summary.op && p.summary.op !== "none"),
  ) ?? false;
}

function setTabRef(el: unknown, index: number) {
  if (el instanceof HTMLButtonElement) tabRefs[index] = el;
}

function onTabKeydown(event: KeyboardEvent, index: number) {
  const count = store.workspaces.length;
  if (!count) return;
  let next = -1;
  if (event.key === "ArrowRight") next = (index + 1) % count;
  else if (event.key === "ArrowLeft") next = (index - 1 + count) % count;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = count - 1;
  if (next < 0) return;
  event.preventDefault();
  store.selectWorkspace(store.workspaces[next].id);
  void nextTick(() => tabRefs[next]?.focus());
}

function closeWorkspace(id: string, index: number) {
  store.closeWorkspace(id);
  void nextTick(() => {
    const next = Math.min(index, store.workspaces.length - 1);
    if (next >= 0) tabRefs[next]?.focus();
  });
}
</script>

<template>
  <div class="ws-tabs">
    <div class="brand-lockup" aria-label="Git Prism">
      <svg class="brand-mark" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2 10 18H2Z" /><path d="m12 2 2 18M2 20l12-7 8 7" /></svg>
      <span class="brand-name">PRISM</span>
    </div>

    <div class="tab-strip" role="tablist" aria-label="工作区">
      <div
        v-for="(ws, index) in store.workspaces"
        :key="ws.id"
        class="ws-tab-wrap"
        :class="{ active: ws.id === store.activeWorkspaceId }"
      >
        <button
          :ref="(el) => setTabRef(el, index)"
          type="button"
          class="ws-tab"
          role="tab"
          :aria-selected="ws.id === store.activeWorkspaceId"
          :tabindex="ws.id === store.activeWorkspaceId ? 0 : -1"
          @click="store.selectWorkspace(ws.id)"
          @click.middle.prevent="closeWorkspace(ws.id, index)"
          @keydown="onTabKeydown($event, index); keyboardContextMenu($event, e => openContext(e, ws.id))"
          @contextmenu="openContext($event, ws.id)"
        >
          <span class="dot" :class="{ dirty: workspaceDirty(ws.id) }" />
          <span class="name" :title="ws.rootPath">{{ ws.name }}</span>
          <span v-if="ws.id === store.activeWorkspaceId" class="current-label">当前</span>
        </button>
        <button
          type="button"
          class="close"
          :aria-label="`关闭工作区 ${ws.name}`"
          title="关闭工作区"
          @click="closeWorkspace(ws.id, index)"
        >×</button>
      </div>

    </div>
    <div class="workspace-controls">
      <NDropdown trigger="click" :options="recentOptions" :menu-props="recentMenuProps" @select="onRecentSelect">
        <button type="button" class="ws-add" title="切换或打开工作区" aria-label="切换或打开工作区">
          <NIcon :component="ChevronDownOutline" :size="15" />
        </button>
      </NDropdown>
      <NDropdown trigger="click" :options="addOptions" @select="onAddSelect">
        <button type="button" class="ws-add" title="添加工作区" aria-label="添加工作区">
          <NIcon :component="AddOutline" :size="16" />
        </button>
      </NDropdown>
    </div>

    <div class="actions">
      <ErrorBell />
      <WatchBell :probing="probing" @probe="probeNow" />
      <NButton quaternary size="tiny" aria-label="设置" @click="store.openSettings()">
        <template #icon><NIcon :component="SettingsOutline" /></template>
      </NButton>
    </div>

    <ContextMenu v-model:show="menuShow" :x="menuX" :y="menuY" :options="menuOptions" @select="onMenuSelect" />
    <BlueprintWizardModal v-model:show="wizardShow" />
    <NewWorkspaceModal v-model:show="newWsShow" />
  </div>
</template>

<style scoped>
.ws-tabs {
  height: 48px;
  background: var(--bg-chrome);
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  padding: 0 10px;
  gap: 10px;
  flex-shrink: 0;
}

.brand-lockup {
  height: 32px;
  padding-right: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  color: var(--text-on-chrome);
}

.brand-mark { width: 25px; height: 25px; fill: none; stroke: var(--accent); stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.brand-name { font-size: 13px; font-weight: 750; letter-spacing: 3px; }

.tab-strip {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  scrollbar-width: none;
}

.tab-strip::-webkit-scrollbar { display: none; }

.ws-tab-wrap {
  position: relative;
  display: flex;
  align-items: center;
  height: 32px;
  max-width: 220px;
  flex-shrink: 0;
  border: 1px solid transparent;
  border-radius: var(--radius);
  color: var(--text-on-chrome-dim);
}

.ws-tab {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  height: 32px;
  padding: 0 30px 0 10px;
  border: none;
  border-radius: inherit;
  background: transparent;
  color: inherit;
  font-size: 13px;
  font-weight: 400;
  cursor: pointer;
}

.ws-tab-wrap:hover {
  background: var(--bg-hover);
  color: var(--text-on-chrome);
}

.ws-tab-wrap.active {
  background: var(--chrome-selected-bg);
  border-color: var(--selected-border);
  box-shadow: inset 0 2px var(--chrome-selected-edge);
  color: var(--chrome-selected-text);
}

.workspace-controls { display: flex; gap: 2px; flex-shrink: 0; }
.current-label { color: var(--chrome-selected-text); font-size: 10px; white-space: nowrap; }

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ok);
  opacity: 0.4;
  flex-shrink: 0;
}

.dot.dirty {
  background: var(--warn);
  opacity: 1;
}

.name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.close {
  position: absolute;
  right: 6px;
  top: 8px;
  opacity: 0;
  width: 16px;
  height: 16px;
  border-radius: 3px;
  display: grid;
  place-items: center;
  font-size: 13px;
  line-height: 1;
  color: var(--text-on-chrome-dim);
  border: none;
  padding: 0;
  background: transparent;
  cursor: pointer;
}

.ws-tab-wrap:hover .close,
.ws-tab-wrap.active .close,
.close:focus-visible {
  opacity: 1;
}

.close:hover {
  background: var(--bg-hover);
  color: var(--text-on-chrome);
}

.ws-add {
  width: 28px;
  height: 32px;
  margin: 0 0 0 2px;
  border: none;
  background: transparent;
  color: var(--text-on-chrome-dim);
  cursor: pointer;
  border-radius: var(--radius);
  display: grid;
  place-items: center;
}

.ws-add:hover {
  background: var(--bg-hover);
  color: var(--text-on-chrome);
}

.actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 4px;
  padding-right: 2px;
  color: var(--text-on-chrome-dim);
}

.actions :deep(.n-button) {
  color: var(--text-on-chrome-dim);
}

.actions :deep(.n-button:hover) {
  color: var(--text-on-chrome);
  background: var(--bg-hover);
}

@media (max-width: 760px) {
  .brand-name { display: none; }
  .brand-lockup { padding-right: 8px; }
  .actions :deep(.n-button__content > span:not(.n-icon)) { display: none; }
}
</style>
