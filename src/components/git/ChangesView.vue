<script setup lang="ts">
import { ref, watch } from "vue";
import { useMessage } from "naive-ui";
import { useAppStore } from "../../stores/app";
import ChangeBrowser from "./ChangeBrowser.vue";
import { loadWorkingTreeSession } from "../../utils/changeSession";

const store = useAppStore();
const message = useMessage();
const browserRef = ref<InstanceType<typeof ChangeBrowser> | null>(null);

async function reload() {
  try {
    await loadWorkingTreeSession(store, {
      includeIgnored: browserRef.value?.showIgnored ?? false,
    });
    await store.refreshActiveProject();
  } catch (e) {
    message.error(String(e));
  }
}

watch(
  () => store.activeProject?.path,
  () => {
    void reload();
  },
  { immediate: true },
);

watch(
  () => store.activeWorkspace?.mainView,
  (v) => {
    if (v === "changes") void reload();
  },
);
</script>

<template>
  <div class="changes">
    <ChangeBrowser
      ref="browserRef"
      working-tree-chrome
      :show-close="false"
      @refreshed="reload"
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
