<script setup lang="ts">
import { keyboardContextMenu } from "../../utils/contextMenu";
import { NIcon } from "naive-ui";
import {
  CloudDownloadOutline,
  FolderOutline,
  GitBranchOutline,
  Star,
  StarOutline,
  SyncOutline,
} from "@vicons/ionicons5";
import type { BranchNode } from "../../utils/branchTree";
import { countBranchLeaves } from "../../utils/branchTree";
import type { BranchInfo } from "../../types";
import BranchTree from "./BranchTree.vue";
import { normalizePath, pathBasename } from "../../utils/repoPath";

const props = defineProps<{
  nodes: BranchNode[];
  collapsed: Record<string, boolean>;
  selectedName: string | null;
  favorites?: Set<string>;
  /** 正在执行更新的分支名，用于禁用对应图标 */
  updatingName?: string | null;
  currentPath?: string | null;
  depth?: number;
}>();

const emit = defineEmits<{
  toggle: [key: string];
  folderContext: [payload: { event: MouseEvent; node: BranchNode }];
  select: [branch: BranchInfo];
  contextmenu: [payload: { event: MouseEvent; branch: BranchInfo }];
  toggleFavorite: [branch: BranchInfo];
  update: [branch: BranchInfo];
}>();

const depth = props.depth ?? 0;
const INDENT = 16;

function padStyle() {
  return { paddingLeft: `${8 + depth * INDENT}px` };
}

function isFav(name: string) {
  return props.favorites?.has(name) ?? false;
}

/** 本地分支已设上游且落后时，显示快捷更新入口。 */
function needsUpdate(branch: BranchInfo) {
  return !branch.isRemote && !!branch.upstream && branch.behind > 0;
}

function trackTitle(branch: BranchInfo) {
  if (!branch.upstream) return "";
  const bits: string[] = [];
  if (branch.ahead) bits.push(`↑${branch.ahead} 待推送`);
  if (branch.behind) bits.push(`↓${branch.behind} 待更新`);
  if (!bits.length) return `与 ${branch.upstream} 齐平`;
  return `相对 ${branch.upstream}：${bits.join("，")}`;
}

function updateTitle(branch: BranchInfo) {
  if (props.updatingName === branch.name) return "正在同步…";
  return `从上游更新 · ${branch.upstream}`;
}

function isUpdating(branch: BranchInfo) {
  return props.updatingName === branch.name;
}

function occupyLabel(branch: BranchInfo): string | null {
  if (branch.isRemote || !branch.checkedOutPath || !props.currentPath) return null;
  if (normalizePath(branch.checkedOutPath) === normalizePath(props.currentPath)) return null;
  return pathBasename(branch.checkedOutPath);
}

function onRowKeydown(e: KeyboardEvent, branch: BranchInfo) {
  if (e.target !== e.currentTarget) return;
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  emit("select", branch);
}
</script>

<template>
  <div class="tree" :class="{ root: depth === 0 }">
    <template v-for="node in nodes" :key="node.key">
      <template v-if="!node.branch">
        <button
          type="button"
          class="folder"
          :style="padStyle()"
          :title="node.path"
          @click="emit('toggle', node.key)"
          :aria-expanded="!collapsed[node.key]"
          @contextmenu.prevent="emit('folderContext', { event: $event, node })"
          @keydown="keyboardContextMenu($event, event => emit('folderContext', { event, node }))"
        >
          <span class="twist">{{ collapsed[node.key] ? "▸" : "▾" }}</span>
          <NIcon class="folder-ico" :component="FolderOutline" :size="14" />
          <span class="folder-name">{{ node.label }}</span>
          <span class="count">{{ countBranchLeaves(node) }}</span>
        </button>
        <BranchTree
          v-if="!collapsed[node.key]"
          :nodes="node.children"
          :collapsed="collapsed"
          :selected-name="selectedName"
          :favorites="favorites"
          :updating-name="updatingName"
          :depth="depth + 1"
          :current-path="currentPath"
          @toggle="emit('toggle', $event)"
          @select="emit('select', $event)"
          @contextmenu="emit('contextmenu', $event)"
          @folder-context="emit('folderContext', $event)"
          @toggle-favorite="emit('toggleFavorite', $event)"
          @update="emit('update', $event)"
        />
      </template>
      <div
        v-else-if="node.branch"
        class="row"
        role="button"
        tabindex="0"
        :class="{
          current: node.branch.isCurrent,
          selected: selectedName === node.branch.name,
          favorited: isFav(node.branch.name),
        }"
        :style="padStyle()"
        :title="node.branch.name"
        @click="emit('select', node.branch)"
        @keydown="onRowKeydown($event, node.branch); keyboardContextMenu($event, event => emit('contextmenu', { event, branch: node.branch! }))"
        @contextmenu.prevent="emit('contextmenu', { event: $event, branch: node.branch })"
      >
        <span class="twist spacer" aria-hidden="true" />
        <span class="mark-slot">
          <NIcon :component="GitBranchOutline" :size="14" />
        </span>
        <span class="name">{{ node.label }}</span>
        <span
          v-if="!node.branch.isRemote && node.branch.upstream && (node.branch.ahead || node.branch.behind)"
          class="track"
          :title="trackTitle(node.branch)"
        >
          <button
            v-if="needsUpdate(node.branch)"
            type="button"
            class="update"
            :class="{ busy: isUpdating(node.branch) }"
            :disabled="!!updatingName"
            :title="updateTitle(node.branch)"
            :aria-label="updateTitle(node.branch)"
            @click.stop="emit('update', node.branch)"
          >
            <NIcon
              class="update-ico"
              :component="isUpdating(node.branch) ? SyncOutline : CloudDownloadOutline"
              :size="13"
            />
          </button>
          <span v-if="node.branch.ahead" class="ahead">↑{{ node.branch.ahead }}</span>
          <span v-if="node.branch.behind" class="behind">↓{{ node.branch.behind }}</span>
        </span>
        <span v-if="occupyLabel(node.branch)" class="meta occupy" :title="node.branch.checkedOutPath ?? ''">
          @{{ occupyLabel(node.branch) }}
        </span>
        <span v-if="node.branch.isCurrent" class="meta">当前</span>
        <button
          type="button"
          class="star"
          :class="{ on: isFav(node.branch.name) }"
          :title="isFav(node.branch.name) ? '取消收藏' : '收藏'"
          @click.stop="emit('toggleFavorite', node.branch)"
        >
          <NIcon
            :component="isFav(node.branch.name) ? Star : StarOutline"
            :size="14"
          />
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.tree.root {
  display: flex;
  flex-direction: column;
}

/* 子树不额外占一层块布局，缩进由 paddingLeft + depth 控制 */
.tree:not(.root) {
  display: contents;
}

.folder,
.row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  box-sizing: border-box;
  border: none;
  background: transparent;
  border-radius: 0;
  cursor: pointer;
  text-align: left;
}

.folder {
  padding-top: 6px;
  padding-right: 10px;
  padding-bottom: 6px;
  color: var(--text-dim);
  font-size: 12px;
  font-weight: 500;
}

.folder:hover {
  background: var(--bg-hover);
  color: var(--text);
}

.twist {
  width: 12px;
  flex-shrink: 0;
  color: var(--text-faint);
  font-size: 11px;
  text-align: center;
}

.twist.spacer {
  visibility: hidden;
}

.folder-ico {
  flex-shrink: 0;
  width: 14px;
  color: var(--folder);
}

.folder-name {
  font-family: var(--mono);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.count {
  margin-left: auto;
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-faint);
  font-family: var(--sans);
}

.row {
  padding-top: 7px;
  padding-right: 6px;
  padding-bottom: 7px;
  font-family: var(--mono);
  font-size: 12.5px;
  color: var(--text);
}

.row:hover {
  background: var(--bg-hover);
}

.row.selected {
  background: var(--bg-active);
  box-shadow: inset 0 0 0 1px var(--selected-border);
  border-radius: var(--radius);
}

.row.current {
  color: var(--text);
  font-weight: 500;
}

.row.current.selected {
  background: var(--bg-active);
  box-shadow: inset 2px 0 0 var(--accent);
}

.mark-slot {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.mark {
  width: 7px;
  height: 7px;
  border-radius: 0;
  border: 1px solid var(--border-strong);
  flex-shrink: 0;
  box-sizing: border-box;
}

.row.current .mark {
  background: var(--accent);
  border-color: var(--accent);
}

.name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.track {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-family: var(--sans);
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
}

.track .ahead {
  color: var(--warn);
}

.track .behind {
  color: var(--accent-deep);
}

.update {
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  margin-right: 1px;
  border: none;
  background: transparent;
  border-radius: 4px;
  color: var(--info);
  cursor: pointer;
  display: grid;
  place-items: center;
  padding: 0;
}

.update:hover:not(:disabled) {
  background: var(--info-soft);
  color: var(--info);
}

.update:disabled {
  cursor: default;
  opacity: 0.45;
}

.update.busy:disabled {
  opacity: 1;
  cursor: wait;
  color: var(--info);
  background: var(--info-soft);
}

.update.busy .update-ico {
  animation: update-spin 0.8s linear infinite;
}

@keyframes update-spin {
  to {
    transform: rotate(360deg);
  }
}

.meta {
  flex-shrink: 0;
  font-family: var(--sans);
  font-size: 12px;
  color: var(--text-faint);
  font-weight: 400;
}

.meta.occupy {
  font-family: var(--mono);
  font-size: 11px;
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.star {
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  border: none;
  background: transparent;
  border-radius: 4px;
  color: var(--text-faint);
  opacity: 0;
  cursor: pointer;
  display: grid;
  place-items: center;
  padding: 0;
}

.row:hover .star,
.star.on {
  opacity: 1;
}

.star:hover {
  background: var(--bg-muted);
  color: var(--warn);
}

.star.on {
  color: var(--warn);
}
</style>
