<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useAppStore } from "../../stores/app";
import ChangeBrowser from "./ChangeBrowser.vue";
import { loadWorkingTreeSession } from "../../utils/changeSession";
import { api } from "../../api/tauri";
import { overviewFromOpState, withConflictScan } from "../../utils/conflictFlow";
import { useAutoRefreshOnFocus } from "../../composables/useAutoRefreshOnFocus";
import { useNotify } from "../../composables/useNotify";

const store = useAppStore();
const message = useNotify();
const browserRef = ref<InstanceType<typeof ChangeBrowser> | null>(null);

/**
 * Changes 页刷新：有冲突时只弹概览，绝不在嵌入 ChangeBrowser 里打开冲突会话。
 * 已在全屏解冲突时，仅就地刷新 session。
 */
async function reload(opts?: { offerOverview?: boolean }) {
  const project = store.activeProject;
  if (!project) return;

  try {
    const inFocusConflict =
      store.changeBrowserMode === "focus" &&
      store.changeSession?.source.kind === "conflict";

    if (inFocusConflict) {
      await loadWorkingTreeSession(store, {
        includeIgnored: browserRef.value?.showIgnored ?? false,
        preferFocusOnConflict: true,
      });
      await store.refreshActiveProject();
      return;
    }

    const state = await api.repoOpState(project.path);
    const overview = overviewFromOpState(project.path, state);

    if (overview) {
      await store.refreshActiveProject();
      // 清掉误挂的嵌入冲突会话
      if (
        store.changeSession?.source.kind === "conflict" &&
        store.changeBrowserMode !== "focus"
      ) {
        store.closeChangeSession();
      }
      if (opts?.offerOverview !== false && !store.conflictOverview) {
        store.clearConflictOverviewDeferred();
        store.openConflictOverview(await withConflictScan(project.path, overview));
      }
      return;
    }

    await loadWorkingTreeSession(store, {
      includeIgnored: browserRef.value?.showIgnored ?? false,
    });
    await store.refreshActiveProject();
  } catch (e) {
    message.error(String(e));
  }
}

const onChangesTab = computed(
  () =>
    store.activeWorkspace?.mainView === "changes" &&
    !!store.activeProject &&
    store.changeBrowserMode !== "focus",
);

/** 切回窗口时重载；冲突进行中则走概览，不嵌入 MergePane。 */
useAutoRefreshOnFocus(() => reload({ offerOverview: true }), {
  enabled: onChangesTab,
});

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
