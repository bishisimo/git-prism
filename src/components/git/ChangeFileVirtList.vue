<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { NCheckbox, NIcon, NSpin } from "naive-ui";
import {
  DocumentOutline,
  DocumentTextOutline,
  FolderOutline,
  PencilOutline,
} from "@vicons/ionicons5";
import type { ChangeFile, ChangeFileEntry } from "../../types";
import {
  buildChangeTree,
  collectFiles,
  flattenChangeTree,
  type ChangeTreeNode,
} from "../../utils/changeGroups";
import type { ChangeContextTarget } from "./ChangeFileTree.vue";

export type VirtSection = {
  key: string;
  title: string;
  list: ChangeFileEntry[];
  staged: boolean;
  showCheckbox: boolean;
};

const ROW_H = 30;
const SECTION_H = 34;
const OVERSCAN = 10;

type VirtRow =
  | {
      kind: "section";
      key: string;
      sectionKey: string;
      title: string;
      count: number;
      collapsed: boolean;
      showCheckbox: boolean;
      staged: boolean;
      height: number;
    }
  | {
      kind: "dir";
      key: string;
      sectionKey: string;
      name: string;
      depth: number;
      collapsed: boolean;
      node: ChangeTreeNode;
      showCheckbox: boolean;
      staged: boolean;
      height: number;
    }
  | {
      kind: "file";
      key: string;
      sectionKey: string;
      name: string;
      depth: number;
      flat: boolean;
      file: ChangeFile;
      showCheckbox: boolean;
      staged: boolean;
      showDiscard: boolean;
      height: number;
    };

const props = defineProps<{
  sections: VirtSection[];
  listMode: "directory" | "flat";
  loading?: boolean;
  dirCollapsed: Record<string, boolean>;
  sectionCollapsed: Record<string, boolean>;
  selectedPath: string | null;
  selectedStaged: boolean | null;
  canDiscard: boolean;
  canEdit?: boolean;
}>();

const emit = defineEmits<{
  toggleSection: [key: string];
  toggleDir: [key: string];
  select: [file: ChangeFile];
  toggleFile: [file: ChangeFile, checked: boolean];
  toggleFiles: [files: ChangeFile[], checked: boolean];
  discard: [files: ChangeFile[], label: string, scope: "file" | "dir" | "section"];
  openInFiles: [file: ChangeFile];
  edit: [file: ChangeFile];
  contextmenu: [sectionKey: string, payload: ChangeContextTarget];
}>();

const scrollEl = ref<HTMLElement | null>(null);
const scrollTop = ref(0);
const viewportH = ref(480);

const sectionTrees = computed(() => {
  const map = new Map<string, ChangeTreeNode[]>();
  if (props.listMode !== "directory") return map;
  for (const s of props.sections) {
    map.set(
      s.key,
      buildChangeTree(
        s.list.map((f) => ({
          path: f.path,
          status: f.status,
          staged: !!f.staged,
          isDir: f.isDir,
          conflicted: f.conflicted,
          oldPath: f.oldPath,
        })),
      ),
    );
  }
  return map;
});

const rows = computed((): VirtRow[] => {
  const out: VirtRow[] = [];
  for (const s of props.sections) {
    const collapsed = !!props.sectionCollapsed[s.key];
    out.push({
      kind: "section",
      key: `sec:${s.key}`,
      sectionKey: s.key,
      title: s.title,
      count: s.list.length,
      collapsed,
      showCheckbox: s.showCheckbox,
      staged: s.staged,
      height: SECTION_H,
    });
    if (collapsed) continue;

    if (props.listMode === "flat") {
      for (const f of s.list) {
        const file: ChangeFile = {
          path: f.path,
          status: f.status,
          staged: !!f.staged,
          isDir: f.isDir,
          conflicted: f.conflicted,
          oldPath: f.oldPath,
        };
        out.push({
          kind: "file",
          key: `f:${s.key}:${f.staged ? "s" : "u"}:${f.path}`,
          sectionKey: s.key,
          name: `${f.path}${f.isDir ? "/" : ""}`,
          depth: 0,
          flat: true,
          file,
          showCheckbox: s.showCheckbox,
          staged: s.staged,
          showDiscard:
            props.canDiscard &&
            s.key !== "ignored" &&
            s.key !== "conflicts" &&
            s.key !== "resolved",
          height: ROW_H,
        });
      }
      continue;
    }

    const tree = sectionTrees.value.get(s.key) ?? [];
    const flat = flattenChangeTree(tree, props.dirCollapsed);
    for (const row of flat) {
      if (row.kind === "dir") {
        out.push({
          kind: "dir",
          key: `d:${s.key}:${row.node.key}`,
          sectionKey: s.key,
          name: row.name,
          depth: row.depth,
          collapsed: row.collapsed,
          node: row.node,
          showCheckbox: s.showCheckbox,
          staged: s.staged,
          height: ROW_H,
        });
      } else {
        out.push({
          kind: "file",
          key: `f:${s.key}:${row.key}`,
          sectionKey: s.key,
          name: row.name,
          depth: row.depth,
          flat: false,
          file: row.file,
          showCheckbox: s.showCheckbox,
          staged: s.staged,
          showDiscard:
            props.canDiscard &&
            s.key !== "ignored" &&
            s.key !== "conflicts" &&
            s.key !== "resolved",
          height: ROW_H,
        });
      }
    }
  }
  return out;
});

const totalHeight = computed(() =>
  rows.value.reduce((sum, r) => sum + r.height, 0),
);

/** 前缀和，便于二分定位窗口起点 */
const prefixHeights = computed(() => {
  const pref: number[] = new Array(rows.value.length + 1);
  pref[0] = 0;
  for (let i = 0; i < rows.value.length; i += 1) {
    pref[i + 1] = pref[i]! + rows.value[i]!.height;
  }
  return pref;
});

function findStartIndex(offset: number): number {
  const pref = prefixHeights.value;
  let lo = 0;
  let hi = pref.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pref[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return Math.min(lo, Math.max(0, rows.value.length - 1));
}

const windowSlice = computed(() => {
  const list = rows.value;
  const n = list.length;
  if (n === 0) {
    return { start: 0, end: 0, padTop: 0, padBottom: 0, items: [] as VirtRow[] };
  }
  const top = Math.max(0, scrollTop.value);
  let start = findStartIndex(top);
  // overscan upward by roughly OVERSCAN rows
  start = Math.max(0, start - OVERSCAN);
  let end = start;
  let y = prefixHeights.value[start]!;
  const limit = top + viewportH.value + OVERSCAN * ROW_H;
  while (end < n && y < limit) {
    y += list[end]!.height;
    end += 1;
  }
  end = Math.min(n, end + OVERSCAN);
  return {
    start,
    end,
    padTop: prefixHeights.value[start]!,
    padBottom: Math.max(0, totalHeight.value - prefixHeights.value[end]!),
    items: list.slice(start, end),
  };
});

function onScroll() {
  if (!scrollEl.value) return;
  scrollTop.value = scrollEl.value.scrollTop;
}

function measure() {
  if (!scrollEl.value) return;
  viewportH.value = scrollEl.value.clientHeight || 480;
  scrollTop.value = scrollEl.value.scrollTop;
}

let ro: ResizeObserver | null = null;

onMounted(() => {
  measure();
  if (scrollEl.value) {
    ro = new ResizeObserver(() => measure());
    ro.observe(scrollEl.value);
  }
});

onUnmounted(() => {
  ro?.disconnect();
  ro = null;
});

watch(
  () => [props.sections, props.listMode, props.dirCollapsed, props.sectionCollapsed],
  async () => {
    await nextTick();
    measure();
  },
);

function isSelected(f: ChangeFile) {
  return (
    props.selectedPath === f.path &&
    (props.selectedStaged == null || props.selectedStaged === !!f.staged)
  );
}

function canOpenInFiles(f: ChangeFile) {
  return !f.isDir && f.status !== "D";
}

function statusLetter(f: ChangeFile, sectionKey: string) {
  if (sectionKey === "resolved") return "✓";
  if (f.conflicted) return "!";
  if (f.status === "U") return "A";
  return f.status.charAt(0);
}

function statusClass(f: ChangeFile, sectionKey: string) {
  if (sectionKey === "resolved") return "resolved";
  if (f.conflicted) return "conflict";
  if (f.status === "U") return "A";
  return f.status.charAt(0);
}

function onDirContext(e: MouseEvent, sectionKey: string, node: ChangeTreeNode) {
  e.preventDefault();
  emit("contextmenu", sectionKey, {
    event: e,
    kind: "dir",
    path: node.key,
    files: collectFiles(node),
    isDir: true,
  });
}

function onFileContext(e: MouseEvent, sectionKey: string, file: ChangeFile) {
  e.preventDefault();
  emit("contextmenu", sectionKey, {
    event: e,
    kind: "file",
    path: file.path,
    files: [file],
    isDir: !!file.isDir,
  });
}

function onSectionCheck(sectionKey: string, checked: boolean) {
  emit("toggleFiles", sectionFiles(sectionKey), checked);
}

function sectionFiles(sectionKey: string): ChangeFile[] {
  const section = props.sections.find((s) => s.key === sectionKey);
  if (!section) return [];
  return section.list.map((f) => ({
    path: f.path,
    status: f.status,
    staged: !!f.staged,
    isDir: f.isDir,
    conflicted: f.conflicted,
    oldPath: f.oldPath,
  }));
}

function onSectionContext(e: MouseEvent, sectionKey: string) {
  e.preventDefault();
  const files = sectionFiles(sectionKey);
  const section = props.sections.find((s) => s.key === sectionKey);
  emit("contextmenu", sectionKey, {
    event: e,
    kind: "section",
    path: section?.title ?? sectionKey,
    files,
    isDir: false,
  });
}

</script>

<template>
  <NSpin :show="!!loading" class="virt-spin">
    <div ref="scrollEl" class="virt-scroll" @scroll="onScroll">
      <div v-if="!rows.length" class="empty">
        <slot name="empty">无变更文件</slot>
      </div>
      <div
        v-else
        class="virt-inner"
        :style="{ height: `${totalHeight}px` }"
      >
        <div class="virt-space" :style="{ height: `${windowSlice.padTop}px` }" />
        <template v-for="row in windowSlice.items" :key="row.key">
          <!-- section -->
          <div
            v-if="row.kind === 'section'"
            class="section-title"
            :class="`section-${row.sectionKey}`"
            :style="{ height: `${row.height}px` }"
            @contextmenu="onSectionContext($event, row.sectionKey)"
          >
            <button
              type="button"
              class="twist-btn"
              @click="emit('toggleSection', row.sectionKey)"
            >
              <span class="twist">{{ row.collapsed ? "▸" : "▾" }}</span>
            </button>
            <NCheckbox
              v-if="row.showCheckbox"
              :checked="row.staged"
              @click.stop
              @update:checked="(v: boolean) => onSectionCheck(row.sectionKey, v)"
            />
            <button
              type="button"
              class="section-btn"
              @click="emit('toggleSection', row.sectionKey)"
            >
              <span class="section-name">{{ row.title }}</span>
              <span class="section-count">{{ row.count }}</span>
            </button>
          </div>

          <!-- dir -->
          <div
            v-else-if="row.kind === 'dir'"
            class="dir-row"
            :class="`section-${row.sectionKey}`"
            :style="{
              height: `${row.height}px`,
              paddingLeft: `${8 + row.depth * 14}px`,
            }"
            @contextmenu="onDirContext($event, row.sectionKey, row.node)"
          >
            <button
              type="button"
              class="twist-btn"
              @click="emit('toggleDir', row.node.key)"
            >
              <span class="twist">{{ row.collapsed ? "▸" : "▾" }}</span>
            </button>
            <NCheckbox
              v-if="row.showCheckbox"
              :checked="row.staged"
              @click.stop
              @update:checked="(v: boolean) => emit('toggleFiles', collectFiles(row.node), v)"
            />
            <button
              type="button"
              class="dir-btn"
              @click="emit('toggleDir', row.node.key)"
            >
              <NIcon class="ico folder" :component="FolderOutline" :size="14" />
              <span class="dir-name">{{ row.name }}</span>
              <span class="count">{{ row.node.fileCount }}</span>
            </button>
          </div>

          <!-- file -->
          <div
            v-else
            class="row"
            :class="[
              `section-${row.sectionKey}`,
              { selected: isSelected(row.file), conflict: row.file.conflicted },
            ]"
            :style="{
              height: `${row.height}px`,
              paddingLeft: row.flat ? undefined : `${8 + row.depth * 14}px`,
            }"
            @click="emit('select', row.file)"
            @contextmenu="onFileContext($event, row.sectionKey, row.file)"
          >
            <span v-if="!row.flat" class="twist-spacer" aria-hidden="true" />
            <NCheckbox
              v-if="row.showCheckbox"
              :checked="row.staged"
              @click.stop
              @update:checked="(v: boolean) => emit('toggleFile', row.file, v)"
            />
            <span v-else class="check-spacer" />
            <NIcon class="ico file" :component="DocumentOutline" :size="14" />
            <span class="path" :title="row.file.path">{{ row.name }}</span>
            <span class="badge" :class="statusClass(row.file, row.sectionKey)">
              {{ statusLetter(row.file, row.sectionKey) }}
            </span>
            <button
              v-if="canEdit && canOpenInFiles(row.file) && !row.file.conflicted"
              type="button"
              class="row-action"
              title="在变更中编辑"
              @click.stop="emit('edit', row.file)"
            >
              <NIcon :component="PencilOutline" :size="13" />
            </button>
            <button
              v-else-if="canOpenInFiles(row.file)"
              type="button"
              class="row-action"
              title="查看当前文件"
              @click.stop="emit('openInFiles', row.file)"
            >
              <NIcon :component="DocumentTextOutline" :size="13" />
            </button>
            <button
              v-if="row.showDiscard"
              type="button"
              class="row-action discard"
              :title="row.sectionKey === 'untracked' ? '删除未跟踪文件' : '丢弃更改'"
              @click.stop="emit('discard', [row.file], row.file.path, 'file')"
            >
              ↩
            </button>
          </div>
        </template>
        <div class="virt-space" :style="{ height: `${windowSlice.padBottom}px` }" />
      </div>
    </div>
  </NSpin>
</template>

<style scoped>
.virt-spin {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.virt-spin :deep(.n-spin-container),
.virt-spin :deep(.n-spin-content) {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.virt-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.virt-inner {
  position: relative;
}

.virt-space {
  width: 100%;
  flex-shrink: 0;
  pointer-events: none;
}

.empty {
  padding: 24px 12px;
  text-align: center;
  color: var(--text-faint);
  font-size: 13px;
}

.section-title {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  box-sizing: border-box;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--text-faint);
}

.twist-btn,
.section-btn,
.dir-btn {
  border: none;
  background: transparent;
  cursor: pointer;
  padding: 0;
  color: inherit;
  font: inherit;
}

.section-btn {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  letter-spacing: inherit;
  text-transform: inherit;
  text-align: left;
}

.twist {
  width: 12px;
  color: var(--text-faint);
  font-size: 11px;
  flex-shrink: 0;
}

.section-count {
  font-weight: 500;
  color: var(--text-dim);
}

.dir-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-right: 8px;
  box-sizing: border-box;
  border-radius: var(--radius);
}

.dir-row:hover {
  background: var(--bg-hover);
}

.dir-btn {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--text-dim);
  font-size: 12px;
  font-weight: 600;
  text-align: left;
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
  padding-left: 8px;
  padding-right: 8px;
  box-sizing: border-box;
  border-radius: 0;
  cursor: pointer;
  font-size: 13px;
  min-width: 0;
}

.row:hover {
  background: var(--bg-hover);
}

.row.selected {
  background: var(--bg-active);
}

.twist-spacer {
  width: 12px;
  flex-shrink: 0;
}

.check-spacer {
  width: 18px;
  flex-shrink: 0;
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

.badge.conflict {
  color: var(--danger);
}

.row.conflict .path {
  color: var(--danger);
}

.section-conflicts .section-name {
  color: var(--danger);
}

.section-resolved .section-name {
  color: var(--ok);
}

.badge.resolved {
  color: var(--ok);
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
