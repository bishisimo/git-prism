<script setup lang="ts">
import { computed } from "vue";
import { useAppStore } from "../../stores/app";
import WorktreeCodeEditor from "./WorktreeCodeEditor.vue";

const store = useAppStore();

const path = computed(
  () => store.activeWorkspace?.previewPath ?? store.activeWorkspace?.previewTitle ?? null,
);
const content = computed(() => store.activeWorkspace?.previewContent ?? "");
</script>

<template>
  <div class="preview">
    <h2>{{ store.activeWorkspace?.previewTitle || "文件预览" }}</h2>
    <p class="sub">Workspace File · 只读预览 · 无 Git 操作</p>
    <WorktreeCodeEditor :model-value="content" :path="path" readonly />
  </div>
</template>

<style scoped>
.preview {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 20px 24px 0;
  background: var(--bg-panel);
}

h2 {
  margin: 0 0 6px;
  font-size: 18px;
  flex-shrink: 0;
}

.sub {
  margin: 0 0 12px;
  color: var(--text-dim);
  font-size: 13px;
  flex-shrink: 0;
}
</style>
