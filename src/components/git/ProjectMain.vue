<script setup lang="ts">
import { computed, type Component } from "vue";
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
import type { MainView } from "../../types";

const store = useAppStore();

const projectViews = new Set<MainView>([
  "project-overview",
  "changes",
  "branches",
  "files",
  "reflog",
]);

const VIEW_COMPONENTS: Record<string, Component> = {
  "project-overview": ProjectOverviewView,
  changes: ChangesView,
  branches: BranchesView,
  files: FilesView,
  reflog: ReflogView,
};

const view = computed(() => {
  const v = store.activeWorkspace?.mainView;
  if (v && projectViews.has(v)) return v;
  return "project-overview";
});

const viewComp = computed(() => VIEW_COMPONENTS[view.value] ?? ProjectOverviewView);
</script>

<template>
  <section class="main">
    <BlueprintsView v-if="store.blueprintsPageOpen || store.activeWorkspace?.mainView === 'blueprints'" />
    <OverviewView v-else-if="store.activeWorkspace?.mainView === 'overview'" />
    <FilePreviewView v-else-if="store.activeWorkspace?.mainView === 'file-preview'" />
    <template v-else-if="store.activeProject">
      <ProjectToolbar />
      <div class="view-stage">
        <Transition name="view-pane" mode="out-in">
          <KeepAlive :max="5">
            <component :is="viewComp" :key="view" />
          </KeepAlive>
        </Transition>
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
  background: var(--bg-editor);
}

.view-stage > * {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.view-pane-enter-active,
.view-pane-leave-active {
  transition: opacity 140ms ease;
}

.view-pane-enter-from,
.view-pane-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .view-pane-enter-active,
  .view-pane-leave-active {
    transition: none;
  }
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
