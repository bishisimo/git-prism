<script setup lang="ts">
import { computed, watch } from "vue";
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

      <NSpin :show="store.booting || store.busy" class="body-spin">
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
  height: 100%;
  display: flex;
  flex-direction: column;
  background: transparent;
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
