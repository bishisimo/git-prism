<script setup lang="ts">
import { computed, watch } from "vue";
import { useProjectStatusWatch } from "../../composables/useProjectStatusWatch";
import { useAppStore } from "../../stores/app";
import WorkspaceTabBar from "./WorkspaceTabBar.vue";
import ProjectSidebar from "./ProjectSidebar.vue";
import EmptyState from "./EmptyState.vue";
import ProjectMain from "../git/ProjectMain.vue";
import BlueprintsView from "../git/BlueprintsView.vue";
import ChangeBrowser from "../git/ChangeBrowser.vue";
import ConflictOverviewModal from "../git/ConflictOverviewModal.vue";
import { NSpin } from "naive-ui";
import { loadWorkingTreeSession } from "../../utils/changeSession";
import { useAutoRefreshOnFocus } from "../../composables/useAutoRefreshOnFocus";

const store = useAppStore();
useProjectStatusWatch();

const appFocus = computed(
  () => !!store.changeSession && store.changeBrowserMode === "focus",
);

/** 冲突会话不得留在 Changes 嵌入态。 */
watch(
  () =>
    [
      store.changeSession?.source.kind,
      store.changeBrowserMode,
      !!store.conflictOverview,
    ] as const,
  ([kind, mode, overviewOpen]) => {
    if (overviewOpen) return;
    if (kind === "conflict" && mode === "embedded") {
      store.setChangeBrowserMode("focus");
    }
  },
);

const focusWorkingChrome = computed(() => {
  const k = store.changeSession?.source.kind;
  return k === "workingTree" || k === "conflict";
});

const workspaceOpen = computed(
  () => !!store.activeWorkspace && !store.blueprintsPageOpen,
);

/**
 * 切回窗口时刷新侧栏全部项目摘要（dirty / ahead / behind），
 * Focus 工作区模式下同步重载当前变更列表。
 */
async function onWindowFocused() {
  if (!workspaceOpen.value) return;
  try {
    await store.refreshAllProjects();
    if (appFocus.value && focusWorkingChrome.value) {
      await loadWorkingTreeSession(store);
    }
  } catch {
    // ignore
  }
}

useAutoRefreshOnFocus(() => onWindowFocused(), {
  enabled: workspaceOpen,
});

/** AppShell 收到 close 时 session 多半已关；仅兜底退出 focus。 */
function onBrowserClose() {
  if (store.changeBrowserMode === "focus") {
    store.setChangeBrowserMode("embedded");
  }
}

async function onFocusRefreshed() {
  const kind = store.changeSession?.source.kind;
  if (kind === "workingTree" || kind === "conflict") {
    try {
      await loadWorkingTreeSession(store);
      await store.refreshActiveProject();
    } catch {
      // ignore
    }
  }
}
</script>

<template>
  <div class="shell">
    <ConflictOverviewModal />
    <div v-if="appFocus" class="app-focus">
      <ChangeBrowser
        :working-tree-chrome="focusWorkingChrome"
        :show-close="false"
        @refreshed="onFocusRefreshed"
        @close="onBrowserClose"
      />
    </div>
    <template v-else>
      <WorkspaceTabBar />
      <div
        v-if="store.busy && !store.booting"
        class="busy-status"
        role="status"
        aria-live="polite"
      >
        <span class="busy-dot" aria-hidden="true" />
        正在更新工作区
      </div>

      <NSpin
        :show="store.booting"
        class="body-spin"
        :class="{ 'is-busy': store.busy && !store.booting }"
        :aria-busy="store.booting || store.busy"
      >
        <div v-if="store.blueprintsPageOpen && !store.activeWorkspace" class="body">
          <BlueprintsView />
        </div>
        <div v-else-if="!store.activeWorkspace" class="body">
          <EmptyState />
        </div>
        <div v-else class="body">
          <ProjectSidebar
            v-if="!store.blueprintsPageOpen && store.activeWorkspace.mainView !== 'blueprints'"
          />
          <ProjectMain />
        </div>
      </NSpin>
    </template>
  </div>
</template>

<style scoped>
.shell {
  position: relative;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: transparent;
}

.busy-status {
  position: absolute;
  top: 52px;
  right: 14px;
  z-index: 20;
  height: 28px;
  padding: 0 10px;
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--text-dim);
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow-elevated);
  font-size: 12px;
  pointer-events: none;
}

.busy-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  animation: busy-pulse 0.9s ease-in-out infinite alternate;
}

@keyframes busy-pulse {
  from { opacity: 0.35; transform: scale(0.8); }
  to { opacity: 1; transform: scale(1); }
}

.app-focus {
  flex: 1;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-window);
}

.body-spin {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.body-spin.is-busy :deep(.n-spin-content) {
  pointer-events: none;
  user-select: none;
}

.body-spin :deep(.n-spin-container),
.body-spin :deep(.n-spin-content) {
  height: 100%;
  max-height: 100%;
}

.body {
  height: 100%;
  display: flex;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-window);
  border-top: none;
}
</style>
