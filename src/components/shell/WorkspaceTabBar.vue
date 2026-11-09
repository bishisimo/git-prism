<script setup lang="ts">
import { useAppStore } from "../../stores/app";
import { NButton, NDropdown } from "naive-ui";
import type { DropdownOption } from "naive-ui";
import { computed, nextTick, ref } from "vue";
import { AddOutline, SettingsOutline, GridOutline, ChevronDownOutline } from "@vicons/ionicons5";
import { NIcon } from "naive-ui";
import BlueprintWizardModal from "./BlueprintWizardModal.vue";
import NewWorkspaceModal from "./NewWorkspaceModal.vue";
import WatchBell from "./WatchBell.vue";
import ErrorBell from "./ErrorBell.vue";
import { useBranchWatchPoller } from "../../composables/useBranchWatchPoller";
import { useAutoRefreshOnFocus } from "../../composables/useAutoRefreshOnFocus";

const store = useAppStore();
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
      <span class="brand-mark" aria-hidden="true"><i /><i /><i /><i /></span>
      <span class="brand-name">PRISM</span>
    </div>

    <div class="tab-strip" role="tablist" aria-label="Workspace">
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
          @keydown="onTabKeydown($event, index)"
        >
          <span class="dot" :class="{ dirty: workspaceDirty(ws.id) }" />
          <span class="name">{{ ws.name }}</span>
        </button>
        <button
          type="button"
          class="close"
          :aria-label="`关闭 Workspace ${ws.name}`"
          title="关闭 Workspace"
          @click="closeWorkspace(ws.id, index)"
        >×</button>
      </div>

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
    </div>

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
      <ErrorBell />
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
  height: 44px;
  background: var(--bg-chrome);
  border-bottom: 1px solid color-mix(in srgb, var(--bg-chrome) 82%, white);
  display: flex;
  align-items: center;
  padding: 0 10px;
  gap: 10px;
  flex-shrink: 0;
}

.brand-lockup {
  height: 28px;
  padding-right: 12px;
  border-right: 1px solid rgba(255, 255, 255, 0.12);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  color: var(--text-on-chrome);
}

.brand-mark {
  width: 18px;
  height: 18px;
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 2px;
  transform: rotate(45deg) scale(0.8);
}

.brand-mark i {
  display: block;
  border-radius: 1px;
}

.brand-mark i:nth-child(1) { background: #51cf66; }
.brand-mark i:nth-child(2) { background: #4dabf7; }
.brand-mark i:nth-child(3) { background: #ffd43b; }
.brand-mark i:nth-child(4) { background: #ff6b6b; }

.brand-name {
  font-size: 11px;
  line-height: 1;
  font-weight: 700;
  letter-spacing: 0.12em;
}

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
  height: 28px;
  max-width: 180px;
  border-radius: var(--radius);
  color: var(--text-on-chrome-dim);
}

.ws-tab {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  height: 28px;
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
  background: rgba(255, 255, 255, 0.08);
  color: var(--text-on-chrome);
}

.ws-tab-wrap.active {
  background: rgba(255, 255, 255, 0.13);
  color: var(--text-on-chrome);
}

.ws-tab-wrap.active::after {
  content: "";
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: -5px;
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
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.close {
  position: absolute;
  right: 6px;
  top: 6px;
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
  background: rgba(255, 255, 255, 0.1);
  color: var(--text-on-chrome);
}

.ws-add {
  width: 28px;
  height: 28px;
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
  background: rgba(255, 255, 255, 0.08);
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
  background: rgba(255, 255, 255, 0.08);
}

@media (max-width: 760px) {
  .brand-name { display: none; }
  .brand-lockup { padding-right: 8px; }
  .actions :deep(.n-button__content > span:not(.n-icon)) { display: none; }
}
</style>
