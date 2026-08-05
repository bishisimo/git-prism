<script setup lang="ts">
import { computed } from "vue";
import { useAppStore } from "../../stores/app";
import { highlightLines } from "../../utils/syntaxHighlight";

const store = useAppStore();

const highlightedHtml = computed(() => {
  const ws = store.activeWorkspace;
  if (!ws?.previewContent) return "";
  return highlightLines(ws.previewPath ?? ws.previewTitle, ws.previewContent).join(
    "\n",
  );
});
</script>

<template>
  <div class="preview">
    <h2>{{ store.activeWorkspace?.previewTitle || "文件预览" }}</h2>
    <p class="sub">Workspace File · 只读预览 · 无 Git 操作</p>
    <pre class="body hljs-code" v-html="highlightedHtml"></pre>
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

.body {
  margin: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-editor);
  padding: 16px 18px;
  font-family: var(--mono);
  font-size: 12.5px;
  line-height: 1.6;
  white-space: pre-wrap;
  color: var(--text);
}
</style>
