<script setup lang="ts">
import { keyboardContextMenu } from "../../utils/contextMenu";
import { NIcon } from "naive-ui";
import {
  ChevronForwardOutline,
  DocumentOutline,
  FolderOutline,
} from "@vicons/ionicons5";
import type { TreeNode } from "../../types";
import ProjectFileTree from "./ProjectFileTree.vue";

withDefaults(
  defineProps<{
    nodes: TreeNode[];
    expanded: Record<string, TreeNode[]>;
    selectedPath?: string | null;
    depth?: number;
  }>(),
  { depth: 0, selectedPath: null },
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
        :class="{ selected: !node.isDir && selectedPath === node.path }"
        @click="emit('open', node)"
        :aria-expanded="node.isDir ? !!expanded[node.path] : undefined"
        @keydown="keyboardContextMenu($event, event => emit('contextmenu', { event, node }))"
        @contextmenu.prevent="emit('contextmenu', { event: $event, node })"
      >
        <NIcon
          v-if="node.isDir"
          class="twist"
          :class="{ open: !!expanded[node.path] }"
          :component="ChevronForwardOutline"
          :size="12"
        />
        <span v-else class="twist" />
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
          :selected-path="selectedPath"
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
  transition: background 0.12s ease, color 0.12s ease;
}

.node:hover {
  background: var(--bg-hover);
}

.node.selected {
  box-shadow: inset 0 0 0 1px var(--selected-border);
  background: var(--bg-active);
  color: var(--accent-deep);
}

.node.selected:hover {
  background: var(--bg-active);
}

.node.selected .ico.file {
  color: var(--accent);
}

.twist {
  color: var(--text-faint);
  width: 12px;
  height: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: transform 0.14s ease;
}

.twist.open {
  transform: rotate(90deg);
}

.ico {
  flex-shrink: 0;
}

.ico.folder {
  color: var(--folder);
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
