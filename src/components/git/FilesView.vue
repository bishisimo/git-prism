<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { NSpin, NSwitch, NIcon, useMessage } from "naive-ui";
import { DocumentOutline, FolderOutline } from "@vicons/ionicons5";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import type { BlameCommitInfo, BlamePayload, BlameRange, TreeNode } from "../../types";
import { useDragWidth } from "../../composables/useDragWidth";

const LINE_H = 12.5 * 1.55; // must match .code line-height
const OVERSCAN = 40;

const store = useAppStore();
const message = useMessage();
const loading = ref(false);
const nodes = ref<TreeNode[]>([]);
const expanded = ref<Record<string, TreeNode[]>>({});
const preview = ref("");
const previewPath = ref<string | null>(null);
const blameOn = ref(false);
const blameLoading = ref(false);
const blamePayload = ref<BlamePayload | null>(null);
/** Bumps on each open/toggle so stale async results are ignored. */
let loadGen = 0;
/** Per-project relative path → blame payload (cleared on project switch). */
const blameCache = new Map<string, BlamePayload>();

const { width: treeWidth, onHandleDown: onTreeResize } = useDragWidth(280, {
  min: 160,
  max: 560,
});
const { width: blameWidth, onHandleDown: onBlameResize } = useDragWidth(128, {
  min: 72,
  max: 320,
});

const previewRows = computed(() => {
  if (!preview.value) return [] as string[];
  return preview.value.split("\n");
});

const codeEl = ref<HTMLElement | null>(null);
const scrollTop = ref(0);
const viewportH = ref(600);

const virtualWindow = computed(() => {
  const total = previewRows.value.length;
  if (total === 0) {
    return { start: 0, end: 0, total, padTop: 0, padBottom: 0 };
  }
  const start = Math.max(0, Math.floor(scrollTop.value / LINE_H) - OVERSCAN);
  const visible = Math.ceil(viewportH.value / LINE_H) + OVERSCAN * 2;
  const end = Math.min(total, start + visible);
  return {
    start,
    end,
    total,
    padTop: start * LINE_H,
    padBottom: Math.max(0, (total - end) * LINE_H),
  };
});

/** Binary search inclusive blame range for a 1-based line number. */
function findBlameRange(ranges: BlameRange[], lineNo: number): BlameRange | undefined {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid]!;
    if (lineNo < r.start) hi = mid - 1;
    else if (lineNo > r.end) lo = mid + 1;
    else return r;
  }
  return undefined;
}

/** Stable muted palette (avoid purple-dominant defaults). */
const BLAME_HUES = [200, 165, 25, 145, 350, 190, 55, 175, 15, 210, 130, 40];

function colorForCommit(commit: string): string {
  if (!commit || /^0+$/.test(commit)) return "#94a3b8";
  let h = 2166136261;
  for (let i = 0; i < commit.length; i++) {
    h ^= commit.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const u = h >>> 0;
  const hue = BLAME_HUES[u % BLAME_HUES.length]!;
  const sat = 40 + (u % 16);
  const light = 46 + ((u >>> 8) % 10);
  return `hsl(${hue} ${sat}% ${light}%)`;
}

const commitColors = computed(() => {
  const map = new Map<string, string>();
  const payload = blamePayload.value;
  if (!payload) return map;
  for (const commit of Object.keys(payload.commits)) {
    map.set(commit, colorForCommit(commit));
  }
  for (const r of payload.ranges) {
    if (!map.has(r.commit)) map.set(r.commit, colorForCommit(r.commit));
  }
  return map;
});

function shortAuthor(author: string): string {
  const raw = author.trim();
  if (!raw) return "";
  const base = raw.includes("@") ? raw.split("@")[0]! : raw;
  const first = base.split(/[\s._-]+/).filter(Boolean)[0] ?? base;
  return first.length > 10 ? `${first.slice(0, 9)}…` : first;
}

type VisibleRow = {
  text: string;
  lineNo: number;
  stripe: string;
  label: string;
};

const visibleRows = computed((): VisibleRow[] => {
  const { start, end } = virtualWindow.value;
  const rows = previewRows.value;
  const payload = blameOn.value ? blamePayload.value : null;
  const colors = commitColors.value;
  const out: VisibleRow[] = [];
  for (let i = start; i < end; i++) {
    const lineNo = i + 1;
    let stripe = "";
    let label = "";
    if (payload) {
      const range = findBlameRange(payload.ranges, lineNo);
      if (range) {
        stripe = colors.get(range.commit) ?? colorForCommit(range.commit);
        if (range.start === lineNo) {
          const info = payload.commits[range.commit];
          if (info) {
            label = [info.time, shortAuthor(info.author)].filter(Boolean).join(" ");
          }
        }
      }
    }
    out.push({ text: rows[i] ?? "", lineNo, stripe, label });
  }
  return out;
});

type BlameHover = {
  line: number;
  info: BlameCommitInfo;
  shortCommit: string;
  color: string;
  top: number;
  left: number;
};

const blameHover = ref<BlameHover | null>(null);

function bumpGen(): number {
  loadGen += 1;
  return loadGen;
}

function finishBlameLoad(gen: number) {
  if (gen === loadGen) blameLoading.value = false;
}

async function loadRoot() {
  const project = store.activeProject;
  if (!project) return;
  bumpGen();
  blameLoading.value = false;
  loading.value = true;
  try {
    nodes.value = await api.listTree(project.path);
    expanded.value = {};
    preview.value = "";
    previewPath.value = null;
    blamePayload.value = null;
    blameHover.value = null;
    blameCache.clear();
    scrollTop.value = 0;
  } catch (e) {
    message.error(String(e));
  } finally {
    loading.value = false;
  }
}

async function toggleDir(node: TreeNode) {
  if (!node.isDir) return;
  if (expanded.value[node.path]) {
    const next = { ...expanded.value };
    delete next[node.path];
    expanded.value = next;
    return;
  }
  const project = store.activeProject;
  if (!project) return;
  try {
    const children = await api.listTree(project.path, node.path);
    expanded.value = { ...expanded.value, [node.path]: children };
  } catch (e) {
    message.error(String(e));
  }
}

async function fetchBlame(projectPath: string, rel: string, gen: number) {
  const cached = blameCache.get(rel);
  if (cached) {
    if (gen === loadGen) {
      blamePayload.value = cached;
      blameLoading.value = false;
    }
    return;
  }
  blameLoading.value = true;
  try {
    const payload = await api.blameFile(projectPath, rel);
    if (gen !== loadGen) return;
    blameCache.set(rel, payload);
    // Clear spinner first so UI can paint before attaching blame data
    blameLoading.value = false;
    await nextTick();
    if (gen !== loadGen) return;
    blamePayload.value = payload;
  } catch (e) {
    if (gen !== loadGen) return;
    blamePayload.value = null;
    message.warning(`Blame 不可用：${e}`);
  } finally {
    finishBlameLoad(gen);
  }
}

async function openFile(node: TreeNode) {
  if (node.isDir) {
    await toggleDir(node);
    return;
  }
  const project = store.activeProject;
  if (!project) return;

  const gen = bumpGen();
  const rel = node.path;
  previewPath.value = rel;
  blameHover.value = null;
  scrollTop.value = 0;
  if (codeEl.value) codeEl.value.scrollTop = 0;

  if (blameOn.value) {
    blameLoading.value = true;
    blamePayload.value = null;
    try {
      const [contentRes, blameRes] = await Promise.allSettled([
        api.readFile(project.path, rel),
        (async () => {
          const cached = blameCache.get(rel);
          if (cached) return cached;
          const payload = await api.blameFile(project.path, rel);
          blameCache.set(rel, payload);
          return payload;
        })(),
      ]);
      if (gen !== loadGen) return;

      if (contentRes.status === "fulfilled") {
        preview.value = contentRes.value;
      } else {
        preview.value = String(contentRes.reason);
        blamePayload.value = null;
        return;
      }

      blameLoading.value = false;
      await nextTick();
      if (gen !== loadGen) return;

      if (blameRes.status === "fulfilled") {
        blamePayload.value = blameRes.value;
      } else {
        blamePayload.value = null;
        message.warning(`Blame 不可用：${blameRes.reason}`);
      }
    } finally {
      finishBlameLoad(gen);
    }
  } else {
    blamePayload.value = null;
    blameLoading.value = false;
    try {
      const content = await api.readFile(project.path, rel);
      if (gen !== loadGen) return;
      preview.value = content;
    } catch (e) {
      if (gen !== loadGen) return;
      preview.value = String(e);
    }
  }
}

async function onBlameToggle(v: boolean) {
  blameOn.value = v;
  blameHover.value = null;
  if (!v) {
    bumpGen();
    blamePayload.value = null;
    blameLoading.value = false;
    return;
  }
  if (!previewPath.value) return;
  const project = store.activeProject;
  if (!project) return;
  const gen = bumpGen();
  await fetchBlame(project.path, previewPath.value, gen);
}

function onGutterEnter(ev: MouseEvent, lineNo: number) {
  const payload = blamePayload.value;
  if (!payload) {
    blameHover.value = null;
    return;
  }
  const range = findBlameRange(payload.ranges, lineNo);
  if (!range) {
    blameHover.value = null;
    return;
  }
  const info = payload.commits[range.commit];
  if (!info) {
    blameHover.value = null;
    return;
  }
  const el = ev.currentTarget as HTMLElement;
  const er = el.getBoundingClientRect();
  blameHover.value = {
    line: lineNo,
    info,
    shortCommit: info.shortCommit,
    color: commitColors.value.get(range.commit) ?? colorForCommit(range.commit),
    top: er.top,
    left: er.right + 8,
  };
}

function onGutterLeave() {
  blameHover.value = null;
}

function onCodeScroll(ev: Event) {
  blameHover.value = null;
  const el = ev.target as HTMLElement;
  scrollTop.value = el.scrollTop;
  viewportH.value = el.clientHeight;
}

function measureViewport() {
  if (!codeEl.value) return;
  viewportH.value = codeEl.value.clientHeight || 600;
}

let ro: ResizeObserver | null = null;
watch(codeEl, (el) => {
  ro?.disconnect();
  ro = null;
  if (!el) return;
  measureViewport();
  ro = new ResizeObserver(() => measureViewport());
  ro.observe(el);
});

onBeforeUnmount(() => {
  ro?.disconnect();
});

watch(
  () => store.activeProject?.path,
  () => void loadRoot(),
  { immediate: true },
);
</script>

<template>
  <div class="files" :style="{ '--tree-w': `${treeWidth}px` }">
    <NSpin :show="loading" class="tree-pane">
      <div v-for="node in nodes" :key="node.path" class="node-block">
        <button type="button" class="node" @click="openFile(node)">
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
        <div v-if="expanded[node.path]" class="children">
          <button
            v-for="child in expanded[node.path]"
            :key="child.path"
            type="button"
            class="node"
            @click="openFile(child)"
          >
            <span class="twist">{{ child.isDir ? (expanded[child.path] ? "▾" : "▸") : "" }}</span>
            <NIcon
              class="ico"
              :class="child.isDir ? 'folder' : 'file'"
              :component="child.isDir ? FolderOutline : DocumentOutline"
              :size="14"
            />
            <span class="name">{{ child.name }}</span>
            <span v-if="child.gitStatus" class="st">{{ child.gitStatus }}</span>
          </button>
        </div>
      </div>
    </NSpin>

    <div class="splitter" title="拖拽调整目录宽度" @mousedown="onTreeResize" />

    <div class="preview">
      <div class="preview-head">
        <span class="path">{{ previewPath || "选择文件预览" }}</span>
        <div class="head-actions">
          <span class="blame-label">Blame</span>
          <NSpin v-if="blameLoading" :size="14" stroke="#64748b" />
          <NSwitch
            size="small"
            :value="blameOn"
            :disabled="!previewPath"
            @update:value="onBlameToggle"
          />
        </div>
      </div>

      <div class="code-spin">
        <div v-if="!previewPath" class="empty">选择文件查看内容</div>
        <div
          v-else
          class="code-wrap"
          :class="{ withBlame: blameOn }"
          :style="{ '--blame-w': `${blameWidth}px` }"
        >
          <div
            ref="codeEl"
            class="code"
            :class="{ withBlame: blameOn }"
            @scroll="onCodeScroll"
          >
            <div class="virt-space" :style="{ height: `${virtualWindow.padTop}px` }" />
            <div
              v-for="row in visibleRows"
              :key="row.lineNo"
              class="code-row"
            >
              <div
                v-if="blameOn"
                class="gutter"
                :class="{ hasStripe: !!row.stripe }"
                :style="row.stripe ? { '--blame-stripe': row.stripe } : undefined"
                @mouseenter="onGutterEnter($event, row.lineNo)"
                @mouseleave="onGutterLeave"
              >
                <span class="gutter-label">{{ row.label }}</span>
              </div>
              <div class="ln">{{ row.lineNo }}</div>
              <pre class="text">{{ row.text }}</pre>
            </div>
            <div class="virt-space" :style="{ height: `${virtualWindow.padBottom}px` }" />
          </div>
          <Teleport to="body">
            <div
              v-if="blameHover"
              class="blame-pop"
              :style="{ top: `${blameHover.top}px`, left: `${blameHover.left}px` }"
            >
              <div class="blame-pop-meta">
                <span
                  class="blame-swatch"
                  :style="{ background: blameHover.color }"
                />
                <strong>{{ blameHover.info.author }}</strong>
                <span>{{ blameHover.info.time }}</span>
                <span class="hash">{{ blameHover.shortCommit }}</span>
              </div>
              <div class="blame-pop-summary">{{ blameHover.info.summary }}</div>
            </div>
          </Teleport>
          <div
            v-if="blameOn"
            class="blame-splitter"
            title="拖拽调整 Blame 宽度"
            @mousedown="onBlameResize"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.files {
  flex: 1;
  min-height: 0;
  height: 100%;
  display: grid;
  grid-template-columns: var(--tree-w, 280px) 4px 1fr;
  overflow: hidden;
}

.tree-pane {
  overflow: auto;
  padding: 8px;
  background: var(--bg-panel);
  min-width: 0;
}

.splitter {
  cursor: col-resize;
  background: var(--splitter);
  position: relative;
  z-index: 2;
  transition: background 0.12s ease;
}

.splitter:hover,
.splitter:active {
  background: var(--splitter-active);
}

.blame-splitter {
  position: absolute;
  top: 0;
  bottom: 0;
  left: var(--blame-w, 128px);
  width: 4px;
  margin-left: -2px;
  cursor: col-resize;
  z-index: 3;
  background: transparent;
}

.blame-splitter:hover,
.blame-splitter:active {
  background: var(--splitter-active);
}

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

.preview {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #fafbfc;
  overflow: hidden;
}

.preview-head {
  padding: 8px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-panel);
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}

.path {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.blame-label {
  font-size: 12px;
  color: var(--text-dim);
}

.blame-pop {
  position: fixed;
  z-index: 4000;
  max-width: 360px;
  padding: 8px 10px;
  border-radius: 6px;
  background: #1f2933;
  color: #f5f7fa;
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.28);
  pointer-events: none;
}

.blame-pop-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin-bottom: 4px;
  font-size: 12px;
}

.blame-swatch {
  width: 10px;
  height: 10px;
  border-radius: 2px;
  flex-shrink: 0;
}

.blame-pop-meta .hash {
  font-family: var(--mono);
  opacity: 0.85;
}

.blame-pop-summary {
  font-size: 12.5px;
  line-height: 1.4;
  white-space: normal;
}

.code-spin {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.code-wrap {
  position: relative;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

.code {
  height: 100%;
  overflow: auto;
  font-family: var(--mono);
  font-size: 12.5px;
  line-height: 1.55;
}

.virt-space {
  width: 100%;
  pointer-events: none;
}

.code-row {
  display: grid;
  grid-template-columns: 44px 1fr;
  height: 1.55em;
  min-height: 1.55em;
}

.code.withBlame .code-row {
  grid-template-columns: var(--blame-w, 128px) 44px 1fr;
}

.gutter {
  position: relative;
  width: 100%;
  padding: 0 8px 0 10px;
  color: var(--text-faint);
  font-size: 11px;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-right: 1px solid var(--border);
  user-select: none;
  background: #f3f6f8;
  box-sizing: border-box;
}

.gutter.hasStripe::before {
  content: "";
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
  background: var(--blame-stripe);
}

.gutter-label {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ln {
  padding: 0 8px;
  color: var(--text-faint);
  text-align: right;
  user-select: none;
  border-right: 1px solid var(--border);
}

.text {
  margin: 0;
  padding: 0 12px;
  white-space: pre;
  overflow: hidden;
}

.empty {
  padding: 40px;
  text-align: center;
  color: var(--text-faint);
}
</style>
