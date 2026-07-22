<script setup lang="ts">
import { useAppStore } from "../../stores/app";
import WorkspaceTabBar from "./WorkspaceTabBar.vue";
import ProjectSidebar from "./ProjectSidebar.vue";
import EmptyState from "./EmptyState.vue";
import ProjectMain from "../git/ProjectMain.vue";
import { NSpin } from "naive-ui";

const store = useAppStore();
</script>

<template>
  <div class="shell">
    <WorkspaceTabBar />

    <NSpin :show="store.booting || store.busy" class="body-spin">
      <div v-if="!store.activeWorkspace" class="body">
        <EmptyState />
      </div>
      <div v-else class="body">
        <ProjectSidebar />
        <ProjectMain />
      </div>
    </NSpin>
  </div>
</template>

<style scoped>
.shell {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: transparent;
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
