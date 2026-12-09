<script setup lang="ts">
import { computed, defineAsyncComponent, type Component } from "vue";
import { useAppStore } from "../../stores/app";
import ProjectToolbar from "./ProjectToolbar.vue";
import ProjectOverviewView from "./ProjectOverviewView.vue";
import ChangesView from "./ChangesView.vue";
import BranchesView from "./BranchesView.vue";
import FilesView from "./FilesView.vue";
import CommandsView from "./CommandsView.vue";
import ReflogView from "./ReflogView.vue";
// 统计页依赖 ECharts（体积较大），首次打开该 Tab 时再加载。
const StatsView = defineAsyncComponent(() => import("./StatsView.vue"));
import OverviewView from "./OverviewView.vue";
import FilePreviewView from "./FilePreviewView.vue";
import BlueprintsView from "./BlueprintsView.vue";
import type { MainView } from "../../types";

const store = useAppStore();

const projectViews = new Set<MainView>([
  "project-overview",
  "changes",
  "branches",
  "files",
  "commands",
  "reflog",
  "stats",
]);

const VIEW_COMPONENTS: Record<string, Component> = {
  "project-overview": ProjectOverviewView,
  changes: ChangesView,
  branches: BranchesView,
  files: FilesView,
  commands: CommandsView,
  reflog: ReflogView,
  stats: StatsView,
};

const view = computed(() => {
  const v = store.activeWorkspace?.mainView;
  if (v && projectViews.has(v)) return v;
  return "changes";
});

const viewComp = computed(() => VIEW_COMPONENTS[view.value] ?? ChangesView);
</script>

<template>
  <section class="main">
    <BlueprintsView v-if="store.blueprintsPageOpen || store.activeWorkspace?.mainView === 'blueprints'" />
    <OverviewView v-else-if="store.activeWorkspace?.mainView === 'overview'" />
    <FilePreviewView v-else-if="store.activeWorkspace?.mainView === 'file-preview'" />
    <template v-else-if="store.activeProject">
      <ProjectToolbar />
      <div class="view-stage">
        <KeepAlive :max="5">
          <component :is="viewComp" :key="view" />
        </KeepAlive>
      </div>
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

.view-stage {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-window);
}

.view-stage > * {
  flex: 1;
  min-height: 0;
  min-width: 0;
  height: 100%;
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
  width: 8px;
  height: 8px;
  background: var(--text-faint);
}

.pick p {
  margin: 0;
  font-size: 13.5px;
  color: var(--text-dim);
}
</style>
