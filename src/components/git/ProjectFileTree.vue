<script setup lang="ts">
import { NIcon } from "naive-ui";
import { DocumentOutline, FolderOutline } from "@vicons/ionicons5";
import type { TreeNode } from "../../types";
import ProjectFileTree from "./ProjectFileTree.vue";

withDefaults(
  defineProps<{
    nodes: TreeNode[];
    expanded: Record<string, TreeNode[]>;
    depth?: number;
  }>(),
  { depth: 0 },
);

const emit = defineEmits<{
  open: [node: TreeNode];
  contextmenu: [payload: { event: MouseEvent; node: TreeNode }];
}>();
</script>

<template>
  <div class="tree">
    <div v-for="node in nodes" :key="node.path" class="node-block">
      <button
        type="button"
        class="node"
        @click="emit('open', node)"
        @contextmenu.prevent="emit('contextmenu', { event: $event, node })"
      >
        <span class="twist">{{ node.isDir ? (expanded[node.path] ? "▾" : "▸") : "" }}</span>
        <NIcon
          class="ico"
          :class="node.isDir ? 'folder' : 'file'"
          :component="node.isDir ? FolderOutline : DocumentOutline"
          :size="14"
        />
        <span class="name">{{ node.name }}</span>
        <span v-if="node.gitStatus" class="st">{{ node.gitStatus }}</span>
      </button>
      <div v-if="node.isDir && expanded[node.path]" class="children">
        <ProjectFileTree
          :nodes="expanded[node.path]!"
          :expanded="expanded"
          :depth="depth + 1"
          @open="emit('open', $event)"
          @contextmenu="emit('contextmenu', $event)"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.node-block {
  margin-bottom: 1px;
}

.node {
  display: grid;
  grid-template-columns: 12px 14px 1fr auto;
  gap: 6px;
  align-items: center;
  width: 100%;
  border: none;
  background: transparent;
  text-align: left;
  padding: 4px 8px;
  border-radius: var(--radius);
  cursor: pointer;
  font-size: 13px;
  color: var(--text);
}

.node:hover {
  background: var(--bg-hover);
}

.twist {
  color: var(--text-faint);
  font-size: 11px;
  width: 12px;
  flex-shrink: 0;
}

.ico {
  flex-shrink: 0;
}

.ico.folder {
  color: var(--text-dim);
}

.ico.file {
  color: var(--text-faint);
}

.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.st {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--warn);
}

.children {
  padding-left: 14px;
}
</style>
