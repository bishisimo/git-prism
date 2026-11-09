<script setup lang="ts">
import { NIcon } from "naive-ui";
import { DocumentOutline, FolderOutline } from "@vicons/ionicons5";
import type { FileEntry } from "../../types";
import WorkspaceFileTree from "./WorkspaceFileTree.vue";

withDefaults(
  defineProps<{
    nodes: FileEntry[];
    expanded: Record<string, FileEntry[]>;
    previewPath?: string | null;
    depth?: number;
  }>(),
  { depth: 0, previewPath: null },
);

const emit = defineEmits<{
  open: [entry: FileEntry];
}>();
</script>

<template>
  <div class="tree">
    <div v-for="entry in nodes" :key="entry.path" class="node-block">
      <button
        type="button"
        class="file-item"
        :class="{ active: previewPath === entry.path }"
        @click="emit('open', entry)"
      >
        <span class="twist">{{ entry.isDir ? (expanded[entry.path] ? "▾" : "▸") : "" }}</span>
        <NIcon
          class="ico"
          :component="entry.isDir ? FolderOutline : DocumentOutline"
          :size="14"
        />
        <span class="file-name">{{ entry.name }}{{ entry.isDir ? "/" : "" }}</span>
      </button>
      <div v-if="entry.isDir && expanded[entry.path]" class="children">
        <WorkspaceFileTree
          :nodes="expanded[entry.path]!"
          :expanded="expanded"
          :preview-path="previewPath"
          :depth="depth + 1"
          @open="emit('open', $event)"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.node-block {
  margin-bottom: 1px;
}

.file-item {
  display: grid;
  grid-template-columns: 12px 14px 1fr;
  gap: 6px;
  align-items: center;
  padding: 6px 10px;
  border-radius: var(--radius);
  font-size: 13px;
  color: var(--text-dim);
  border: none;
  background: transparent;
  width: 100%;
  text-align: left;
  cursor: pointer;
}

.file-item:hover {
  background: var(--bg-hover);
  color: var(--text);
}

.file-item.active {
  background: var(--bg-active);
  color: var(--text);
}

.twist {
  color: var(--text-faint);
  font-size: 11px;
  width: 12px;
  flex-shrink: 0;
}

.ico {
  flex-shrink: 0;
  color: var(--text-faint);
}

.file-item:hover .ico,
.file-item.active .ico {
  color: var(--text-dim);
}

.file-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.children {
  padding-left: 14px;
}
</style>
