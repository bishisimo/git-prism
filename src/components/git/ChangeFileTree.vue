<script setup lang="ts">
import { NCheckbox, NIcon } from "naive-ui";
import { DocumentOutline, DocumentTextOutline, FolderOutline } from "@vicons/ionicons5";
import type { ChangeFile } from "../../types";
import type { ChangeTreeNode } from "../../utils/changeGroups";
import { collectFiles } from "../../utils/changeGroups";
import ChangeFileTree from "./ChangeFileTree.vue";

export type ChangeContextTarget = {
  event: MouseEvent;
  kind: "file" | "dir" | "section";
  path: string;
  files: ChangeFile[];
  isDir: boolean;
};

const props = defineProps<{
  nodes: ChangeTreeNode[];
  /** staged | unstaged | untracked | ignored */
  sectionKey?: string;
  sectionStaged: boolean;
  /** Ignored 分组不显示 stage checkbox */
  showCheckbox?: boolean;
  selectedPath: string | null;
  selectedStaged: boolean | null;
  collapsed: Record<string, boolean>;
  depth?: number;
}>();

const emit = defineEmits<{
  select: [file: ChangeFile];
  toggleFile: [file: ChangeFile, checked: boolean];
  toggleFiles: [files: ChangeFile[], checked: boolean];
  discard: [files: ChangeFile[], label: string, scope: "file" | "dir" | "section"];
  openInFiles: [file: ChangeFile];
  toggleDir: [key: string];
  contextmenu: [payload: ChangeContextTarget];
}>();

const depth = props.depth ?? 0;
const showCheckbox = props.showCheckbox !== false;

function isSelected(f: ChangeFile) {
  return props.selectedPath === f.path && props.selectedStaged === f.staged;
}

function canOpenInFiles(f: ChangeFile) {
  return !f.isDir && f.status !== "D";
}

function onDirCheck(node: ChangeTreeNode, checked: boolean) {
  emit("toggleFiles", collectFiles(node), checked);
}

function onDirContext(e: MouseEvent, node: ChangeTreeNode) {
  e.preventDefault();
  emit("contextmenu", {
    event: e,
    kind: "dir",
    path: node.key,
    files: collectFiles(node),
    isDir: true,
  });
}

function onFileContext(e: MouseEvent, file: ChangeFile) {
  e.preventDefault();
  emit("contextmenu", {
    event: e,
    kind: "file",
    path: file.path,
    files: [file],
    isDir: !!file.isDir,
  });
}
</script>

<template>
  <div class="tree" :class="sectionKey ? `section-${sectionKey}` : undefined">
    <template v-for="node in nodes" :key="node.key">
      <!-- 目录 -->
      <div
        v-if="!node.file"
        class="dir-row"
        :style="{ paddingLeft: `${8 + depth * 14}px` }"
        @contextmenu="onDirContext($event, node)"
      >
        <button
          type="button"
          class="twist-btn"
          @click="emit('toggleDir', node.key)"
        >
          <span class="twist">{{ collapsed[node.key] ? "▸" : "▾" }}</span>
        </button>
        <NCheckbox
          v-if="showCheckbox"
          :checked="sectionStaged"
          @click.stop
          @update:checked="(v: boolean) => onDirCheck(node, v)"
        />
        <button type="button" class="dir-btn" @click="emit('toggleDir', node.key)">
          <NIcon class="ico folder" :component="FolderOutline" :size="14" />
          <span class="dir-name">{{ node.name }}</span>
          <span class="count">{{ node.fileCount }}</span>
        </button>
      </div>
      <ChangeFileTree
        v-if="!node.file && !collapsed[node.key]"
        :nodes="node.children"
        :section-key="sectionKey"
        :section-staged="sectionStaged"
        :show-checkbox="showCheckbox"
        :selected-path="selectedPath"
        :selected-staged="selectedStaged"
        :collapsed="collapsed"
        :depth="depth + 1"
        @select="emit('select', $event)"
        @toggle-file="(f, c) => emit('toggleFile', f, c)"
        @toggle-files="(fs, c) => emit('toggleFiles', fs, c)"
        @discard="(files, label, scope) => emit('discard', files, label, scope)"
        @open-in-files="emit('openInFiles', $event)"
        @toggle-dir="emit('toggleDir', $event)"
        @contextmenu="emit('contextmenu', $event)"
      />

      <!-- 文件：twist-spacer 与目录行展开箭头同宽，保证同级图标/名称对齐 -->
      <div
        v-else-if="node.file"
        class="row"
        :class="{ selected: isSelected(node.file) }"
        :style="{ paddingLeft: `${8 + depth * 14}px` }"
        @click="emit('select', node.file)"
        @contextmenu="onFileContext($event, node.file)"
      >
        <span class="twist-spacer" aria-hidden="true" />
        <NCheckbox
          v-if="showCheckbox"
          :checked="sectionStaged"
          @click.stop
          @update:checked="(v: boolean) => emit('toggleFile', node.file!, v)"
        />
        <span v-else class="check-spacer" />
        <NIcon class="ico file" :component="DocumentOutline" :size="14" />
        <span class="path" :title="node.file.path">{{ node.name }}</span>
        <span class="badge" :class="node.file.status === 'U' ? 'A' : node.file.status">
          {{ node.file.status === "U" ? "A" : node.file.status === "I" ? "I" : node.file.status }}
        </span>
        <button
          v-if="canOpenInFiles(node.file)"
          type="button"
          class="row-action"
          title="查看当前文件"
          @click.stop="emit('openInFiles', node.file)"
        >
          <NIcon :component="DocumentTextOutline" :size="13" />
        </button>
        <button
          v-if="sectionKey !== 'ignored'"
          type="button"
          class="row-action discard"
          :title="sectionKey === 'untracked' ? '删除未跟踪文件' : '丢弃更改'"
          @click.stop="emit('discard', [node.file], node.file.path, 'file')"
        >
          ↩
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.dir-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px 4px 0;
  border-radius: var(--radius);
}

.dir-row:hover {
  background: var(--bg-hover);
}

.twist-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  padding: 0;
  color: inherit;
}

.dir-btn {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  padding: 0;
  color: var(--text-dim);
  font-size: 12px;
  font-weight: 600;
  text-align: left;
}

.twist {
  width: 12px;
  color: var(--text-faint);
  font-size: 11px;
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

.dir-name {
  font-family: var(--mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.count {
  margin-left: auto;
  font-family: var(--sans);
  font-size: 11px;
  font-weight: 500;
  color: var(--text-faint);
}

.row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px 5px 0;
  border-radius: var(--radius);
  cursor: pointer;
  font-size: 13px;
  min-width: 0;
}

.twist-spacer {
  width: 12px;
  flex-shrink: 0;
}

.check-spacer {
  width: 18px;
  flex-shrink: 0;
}

.row:hover {
  background: var(--bg-hover);
}

.row.selected {
  background: var(--accent-soft);
}

.path {
  font-family: var(--mono);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text);
  flex: 1;
  min-width: 0;
}

.section-unstaged .path {
  color: var(--info);
}

.section-unstaged .ico.file {
  color: color-mix(in srgb, var(--info) 55%, var(--text-faint));
}

.section-unstaged .dir-name,
.section-unstaged .ico.folder {
  color: color-mix(in srgb, var(--info) 45%, var(--text-dim));
}

.section-untracked .path {
  color: var(--danger);
}

.section-untracked .ico.file {
  color: color-mix(in srgb, var(--danger) 50%, var(--text-faint));
}

.section-untracked .dir-name,
.section-untracked .ico.folder {
  color: color-mix(in srgb, var(--danger) 40%, var(--text-dim));
}

.section-staged .path {
  color: color-mix(in srgb, var(--ok) 35%, var(--text));
}

.section-staged .dir-name,
.section-staged .ico.folder {
  color: color-mix(in srgb, var(--ok) 25%, var(--text-dim));
}

.section-ignored .path,
.section-ignored .dir-name,
.section-ignored .ico.folder,
.section-ignored .ico.file {
  color: var(--text-faint);
}

.row.selected .path {
  font-weight: 500;
}

.badge {
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 600;
  color: var(--warn);
  width: 14px;
  text-align: center;
  flex-shrink: 0;
}

.badge.A {
  color: var(--ok);
}

.badge.D {
  color: var(--danger);
}

.badge.I {
  color: var(--text-faint);
}

.row-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: var(--text-faint);
  cursor: pointer;
  opacity: 0;
  flex-shrink: 0;
  padding: 0;
  width: 18px;
  height: 18px;
}

.row:hover .row-action {
  opacity: 1;
}

.row-action:hover {
  color: var(--text);
}
</style>
