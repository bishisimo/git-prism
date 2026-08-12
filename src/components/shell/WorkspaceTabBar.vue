<script setup lang="ts">
import { useAppStore } from "../../stores/app";
import { NButton, NDropdown } from "naive-ui";
import type { DropdownOption } from "naive-ui";
import { computed, ref } from "vue";
import { AddOutline, SettingsOutline, GridOutline, ChevronDownOutline } from "@vicons/ionicons5";
import { NIcon } from "naive-ui";
import BlueprintWizardModal from "./BlueprintWizardModal.vue";
import NewWorkspaceModal from "./NewWorkspaceModal.vue";
import WatchBell from "./WatchBell.vue";
import { useBranchWatchPoller } from "../../composables/useBranchWatchPoller";
import { useAutoRefreshOnFocus } from "../../composables/useAutoRefreshOnFocus";

const store = useAppStore();
const wizardShow = ref(false);
const newWsShow = ref(false);

const watchEnabled = computed(() => store.settings.watchedBaselines.length > 0);
const { probing, probeNow } = useBranchWatchPoller({
  enabled: watchEnabled,
});

useAutoRefreshOnFocus(() => {
  if (watchEnabled.value) void probeNow();
}, { debounceMs: 400 });

const recentOptions = computed<DropdownOption[]>(() =>
  store.settings.recentWorkspaces.map((p) => ({
    label: p.split(/[/\\]/).pop() || p,
    key: p,
  })),
);

function recentMenuProps() {
  return { style: "max-height: 360px; overflow-y: auto;" };
}

const addOptions = computed<DropdownOption[]>(() => [
  { label: "打开 Workspace…", key: "open" },
  { label: "新建 Workspace…", key: "new" },
  { label: "从蓝图创建…", key: "blueprint" },
  { label: "管理蓝图…", key: "manage" },
]);

function onRecentSelect(key: string) {
  void store.openWorkspacePath(key);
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
</script>

<template>
  <div class="ws-tabs">
    <button
      v-for="ws in store.workspaces"
      :key="ws.id"
      type="button"
      class="ws-tab"
      :class="{ active: ws.id === store.activeWorkspaceId }"
      @click="store.selectWorkspace(ws.id)"
      @click.middle.prevent="store.closeWorkspace(ws.id)"
    >
      <span class="dot" :class="{ dirty: workspaceDirty(ws.id) }" />
      <span class="name">{{ ws.name }}</span>
      <span
        class="close"
        title="关闭"
        @click.stop="store.closeWorkspace(ws.id)"
      >×</span>
    </button>

    <NDropdown trigger="click" :options="addOptions" @select="onAddSelect">
      <button type="button" class="ws-add" title="打开 / 新建 / 从蓝图创建">
        <NIcon :component="AddOutline" :size="15" />
      </button>
    </NDropdown>
    <NDropdown
      v-if="recentOptions.length"
      trigger="click"
      :options="recentOptions"
      :menu-props="recentMenuProps"
      @select="onRecentSelect"
    >
      <button type="button" class="ws-add" title="最近打开">
        <NIcon :component="ChevronDownOutline" :size="14" />
      </button>
    </NDropdown>

    <div class="actions">
      <NButton
        quaternary
        size="tiny"
        :disabled="!store.activeWorkspace"
        @click="store.showOverview()"
      >
        <template #icon><NIcon :component="GridOutline" /></template>
        总览
      </NButton>
      <WatchBell :probing="probing" @probe="probeNow" />
      <NButton quaternary size="tiny" @click="store.openSettings()">
        <template #icon><NIcon :component="SettingsOutline" /></template>
      </NButton>
    </div>

    <BlueprintWizardModal v-model:show="wizardShow" />
    <NewWorkspaceModal v-model:show="newWsShow" />
  </div>
</template>

<style scoped>
.ws-tabs {
  height: 36px;
  background: var(--bg-chrome);
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: stretch;
  padding: 0 8px;
  gap: 2px;
  flex-shrink: 0;
}

.ws-tab {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 0 12px;
  margin-top: 5px;
  max-width: 180px;
  border: 1px solid transparent;
  border-bottom: none;
  background: transparent;
  color: var(--text-dim);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  border-radius: var(--radius) var(--radius) 0 0;
  position: relative;
}

.ws-tab:hover {
  background: var(--bg-hover);
  color: var(--text);
}

.ws-tab.active {
  background: var(--bg-panel);
  color: var(--text);
  border-color: var(--border);
  box-shadow: 0 1px 0 var(--bg-panel);
  z-index: 1;
}

.ws-tab.active::after {
  content: "";
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: 0;
  height: 2px;
  background: var(--accent);
  border-radius: 2px 2px 0 0;
}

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
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.close {
  opacity: 0;
  width: 16px;
  height: 16px;
  border-radius: 3px;
  display: grid;
  place-items: center;
  font-size: 13px;
  line-height: 1;
  color: var(--text-faint);
}

.ws-tab:hover .close,
.ws-tab.active .close {
  opacity: 1;
}

.close:hover {
  background: var(--bg-hover);
  color: var(--text);
}

.ws-add {
  width: 28px;
  height: 26px;
  margin: 5px 0 0 2px;
  border: none;
  background: transparent;
  color: var(--text-dim);
  cursor: pointer;
  border-radius: var(--radius);
  display: grid;
  place-items: center;
}

.ws-add:hover {
  background: var(--bg-hover);
  color: var(--text);
}

.actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 4px;
  padding-right: 2px;
}
</style>
