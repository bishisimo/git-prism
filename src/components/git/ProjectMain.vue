<script setup lang="ts">
import { computed } from "vue";
import { useAppStore } from "../../stores/app";
import ProjectToolbar from "./ProjectToolbar.vue";
import ProjectOverviewView from "./ProjectOverviewView.vue";
import ChangesView from "./ChangesView.vue";
import BranchesView from "./BranchesView.vue";
import FilesView from "./FilesView.vue";
import ReflogView from "./ReflogView.vue";
import OverviewView from "./OverviewView.vue";
import FilePreviewView from "./FilePreviewView.vue";
import BlueprintsView from "./BlueprintsView.vue";
import { NTabs, NTabPane } from "naive-ui";
import type { MainView } from "../../types";

const store = useAppStore();

const projectViews = new Set<MainView>([
  "project-overview",
  "changes",
  "branches",
  "files",
  "reflog",
]);

const view = computed({
  get: () => {
    const v = store.activeWorkspace?.mainView;
    if (v && projectViews.has(v)) return v;
    return "project-overview";
  },
  set: (v: string) =>
    store.setMainView(
      v as "project-overview" | "changes" | "branches" | "files" | "reflog",
    ),
});
</script>

<template>
  <section class="main">
    <BlueprintsView v-if="store.blueprintsPageOpen || store.activeWorkspace?.mainView === 'blueprints'" />
    <OverviewView v-else-if="store.activeWorkspace?.mainView === 'overview'" />
    <FilePreviewView v-else-if="store.activeWorkspace?.mainView === 'file-preview'" />
    <template v-else-if="store.activeProject">
      <ProjectToolbar />
      <NTabs v-model:value="view" type="line" size="small" class="view-tabs">
        <NTabPane name="project-overview" tab="概览" display-directive="show:lazy">
          <ProjectOverviewView />
        </NTabPane>
        <NTabPane name="changes" tab="变更" display-directive="show:lazy">
          <ChangesView />
        </NTabPane>
        <NTabPane name="branches" tab="分支" display-directive="show:lazy">
          <BranchesView />
        </NTabPane>
        <NTabPane name="files" tab="文件" display-directive="show:lazy">
          <FilesView />
        </NTabPane>
        <NTabPane name="reflog" tab="引用日志" display-directive="show:lazy">
          <ReflogView />
        </NTabPane>
      </NTabs>
    </template>
    <div v-else class="pick">
      <div class="pick-inner">
        <span class="pick-mark" aria-hidden="true" />
        <p>选择左侧项目开始管理 Git</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-window);
}

.view-tabs {
  flex: 1;
  min-height: 0;
  height: 100%;
  display: flex !important;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-editor);
}

.view-tabs :deep(.n-tabs-nav) {
  padding: 0 16px;
  flex-shrink: 0;
  background: var(--bg-toolbar);
}

.view-tabs :deep(.n-tabs-nav-scroll-content) {
  border-bottom-color: var(--border) !important;
}

.view-tabs :deep(.n-tabs-pane-wrapper) {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.view-tabs :deep(.n-tab-pane) {
  flex: 1;
  min-height: 0;
  height: 100%;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.view-tabs :deep(.n-tabs-content) {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.pick {
  flex: 1;
  display: grid;
  place-items: center;
  color: var(--text-dim);
  background: var(--bg-editor);
}

.pick-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.pick-mark {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  background: linear-gradient(135deg, var(--accent) 0%, var(--accent-deep) 60%, #c47a12 140%);
  opacity: 0.85;
  box-shadow: var(--shadow-soft);
}

.pick p {
  margin: 0;
  font-size: 13.5px;
  color: var(--text-dim);
}
</style>
