<script setup lang="ts">
import { useAppStore } from "../../stores/app";

const store = useAppStore();
</script>

<template>
  <div class="preview">
    <h2>{{ store.activeWorkspace?.previewTitle || "文件预览" }}</h2>
    <p class="sub">Workspace File · 只读预览 · 无 Git 操作</p>
    <pre>{{ store.activeWorkspace?.previewContent }}</pre>
  </div>
</template>

<style scoped>
.preview {
  flex: 1;
  overflow: auto;
  padding: 28px 32px;
  background: var(--bg-panel);
}

h2 {
  margin: 0 0 6px;
  font-size: 18px;
}

.sub {
  margin: 0 0 16px;
  color: var(--text-dim);
  font-size: 13px;
}

pre {
  margin: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: #fafbfc;
  padding: 16px 18px;
  font-family: var(--mono);
  font-size: 12.5px;
  line-height: 1.6;
  white-space: pre-wrap;
}
</style>
