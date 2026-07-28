<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useMessage } from "naive-ui";
import { useAppStore } from "../../stores/app";
import ChangeBrowser from "./ChangeBrowser.vue";
import { loadWorkingTreeSession } from "../../utils/changeSession";
import { api } from "../../api/tauri";
import { overviewFromOpState } from "../../utils/conflictFlow";
import { useAutoRefreshOnFocus } from "../../composables/useAutoRefreshOnFocus";

const store = useAppStore();
const message = useMessage();
const browserRef = ref<InstanceType<typeof ChangeBrowser> | null>(null);

async function reload(opts?: { offerOverview?: boolean }) {
  try {
    await loadWorkingTreeSession(store, {
      includeIgnored: browserRef.value?.showIgnored ?? false,
    });
    await store.refreshActiveProject();
    if (opts?.offerOverview) await maybeOfferOverview();
  } catch (e) {
    message.error(String(e));
  }
}

/** 切入项目/Changes 时若有未解决冲突，弹出概览（稍后处理不会在刷新时反复弹出）。 */
async function maybeOfferOverview() {
  const project = store.activeProject;
  if (!project || store.conflictOverview) return;
  if (store.changeBrowserMode === "focus") return;
  if (store.conflictOverviewDeferred) return;
  try {
    const state = await api.repoOpState(project.path);
    const overview = overviewFromOpState(project.path, state);
    if (overview) store.openConflictOverview(overview);
  } catch {
    // ignore
  }
}

const onChangesTab = computed(
  () =>
    store.activeWorkspace?.mainView === "changes" &&
    !!store.activeProject &&
    store.changeBrowserMode !== "focus",
);

/** 切回窗口时重载当前工作区变更（侧栏摘要由 AppShell 统一 refreshAllProjects）。 */
useAutoRefreshOnFocus(async () => {
  try {
    await loadWorkingTreeSession(store, {
      includeIgnored: browserRef.value?.showIgnored ?? false,
    });
  } catch (e) {
    message.error(String(e));
  }
}, { enabled: onChangesTab });

watch(
  () => store.activeProject?.path,
  () => {
    store.clearConflictOverviewDeferred();
    void reload({ offerOverview: true });
  },
  { immediate: true },
);

watch(
  () => store.activeWorkspace?.mainView,
  (v) => {
    if (v === "changes") void reload({ offerOverview: true });
  },
);
</script>

<template>
  <div class="changes">
    <ChangeBrowser
      ref="browserRef"
      working-tree-chrome
      :show-close="false"
      @refreshed="reload()"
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
</style>
