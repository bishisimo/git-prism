<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { NButton, NSpin } from "naive-ui";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import type { CommitItem } from "../../types";
import { useDragWidth } from "../../composables/useDragWidth";
import DiffPane from "./DiffPane.vue";

const props = defineProps<{
  filePath: string;
  commits: CommitItem[];
  loading: boolean;
  error: string | null;
  /** 整文件或行选区历史。 */
  mode: "file" | "selection";
  lineStart?: number | null;
  lineEnd?: number | null;
}>();

const emit = defineEmits<{
  close: [];
}>();

const store = useAppStore();
const { width: listWidth, onHandleDown: onListResize } = useDragWidth(260, {
  min: 180,
  max: 420,
});

const activeHash = ref<string | null>(null);
const diffText = ref("");
const diffLoading = ref(false);
const ignoreWhitespace = ref(false);
let diffGen = 0;

const activeCommit = computed(
  () => props.commits.find((c) => c.hash === activeHash.value) ?? null,
);

const activeIndex = computed(() => {
  if (!activeHash.value) return -1;
  return props.commits.findIndex((c) => c.hash === activeHash.value);
});

async function loadDiff(hash: string) {
  const project = store.activeProject;
  const file = props.filePath;
  if (!project || !file || !hash) {
    diffText.value = "";
    return;
  }
  const gen = ++diffGen;
  diffLoading.value = true;
  try {
    const text = await api.getCommitFileDiff(
      project.path,
      hash,
      file,
      0,
      ignoreWhitespace.value,
    );
    if (gen !== diffGen) return;
    diffText.value = text;
  } catch (e) {
    if (gen !== diffGen) return;
    diffText.value = String(e);
  } finally {
    if (gen === diffGen) diffLoading.value = false;
  }
}

function selectCommit(commit: CommitItem) {
  if (activeHash.value === commit.hash) return;
  activeHash.value = commit.hash;
}

function moveCommit(delta: number) {
  if (!props.commits.length) return;
  const cur = activeIndex.value;
  const next = cur < 0 ? 0 : Math.min(props.commits.length - 1, Math.max(0, cur + delta));
  const c = props.commits[next];
  if (c) selectCommit(c);
}

function onListKeydown(e: KeyboardEvent) {
  if (e.key === "ArrowDown" || e.key === "j") {
    e.preventDefault();
    moveCommit(1);
  } else if (e.key === "ArrowUp" || e.key === "k") {
    e.preventDefault();
    moveCommit(-1);
  }
}

watch(
  () => props.commits,
  (list) => {
    if (!list.length) {
      activeHash.value = null;
      diffText.value = "";
      return;
    }
    const still = activeHash.value && list.some((c) => c.hash === activeHash.value);
    if (!still) {
      activeHash.value = list[0]!.hash;
    }
  },
  { immediate: true },
);

watch(
  [activeHash, ignoreWhitespace, () => props.filePath],
  ([hash]) => {
    if (hash) void loadDiff(hash);
    else diffText.value = "";
  },
);
</script>

<template>
  <div class="fh-browser" tabindex="0" @keydown="onListKeydown">
    <div class="fh-toolbar">
      <span class="fh-title">
        <template v-if="mode === 'selection' && lineStart != null && lineEnd != null">
          选区历史 · L{{ lineStart }}–L{{ lineEnd }}
        </template>
        <template v-else>文件历史</template>
      </span>
      <span class="fh-path" :title="filePath">{{ filePath }}</span>
      <span v-if="!loading && !error" class="fh-count">{{ commits.length }}</span>
      <NSpin v-if="loading" :size="14" stroke="#64748b" />
      <div class="fh-nav">
        <NButton
          size="tiny"
          quaternary
          :disabled="activeIndex <= 0"
          title="上一个提交 ↑"
          @click="moveCommit(-1)"
        >
          ⟨
        </NButton>
        <NButton
          size="tiny"
          quaternary
          :disabled="activeIndex < 0 || activeIndex >= commits.length - 1"
          title="下一个提交 ↓"
          @click="moveCommit(1)"
        >
          ⟩
        </NButton>
      </div>
      <NButton size="tiny" quaternary @click="emit('close')">关闭</NButton>
    </div>

    <div class="fh-main" :style="{ '--list-w': `${listWidth}px` }">
      <aside class="fh-list">
        <div v-if="error" class="fh-empty error">{{ error }}</div>
        <div v-else-if="loading && !commits.length" class="fh-empty">加载中…</div>
        <div v-else-if="!commits.length" class="fh-empty">暂无相关提交</div>
        <button
          v-for="c in commits"
          :key="c.hash"
          type="button"
          class="fh-row"
          :class="{ active: activeHash === c.hash }"
          @click="selectCommit(c)"
        >
          <span class="hash">{{ c.shortHash }}</span>
          <span class="subject" :title="c.subject">{{ c.subject }}</span>
          <span class="meta">{{ c.author }} · {{ c.relativeTime }}</span>
        </button>
      </aside>

      <div class="fh-splitter" title="拖拽调整列表宽度" @mousedown="onListResize" />

      <div class="fh-diff">
        <div v-if="activeCommit" class="fh-diff-meta">
          <span class="hash">{{ activeCommit.shortHash }}</span>
          <span class="subject">{{ activeCommit.subject }}</span>
          <span class="meta">{{ activeCommit.author }} · {{ activeCommit.relativeTime }}</span>
        </div>
        <DiffPane
          class="fh-diff-pane"
          :file="filePath"
          :text="diffText"
          :loading="diffLoading || (loading && !commits.length)"
          :side-by-side="store.settings.diffMode === 'side-by-side'"
          :ignore-whitespace="ignoreWhitespace"
          @update:ignore-whitespace="ignoreWhitespace = $event"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.fh-browser {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: var(--bg-panel);
  outline: none;
}

.fh-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.fh-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  flex-shrink: 0;
}

.fh-path {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 1;
}

.fh-count {
  font-size: 11px;
  color: var(--text-faint);
  font-family: var(--mono);
}

.fh-nav {
  display: flex;
  gap: 2px;
}

.fh-main {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: var(--list-w, 260px) 4px 1fr;
  overflow: hidden;
}

.fh-list {
  min-width: 0;
  overflow: auto;
  background: var(--bg-editor);
  border-right: 1px solid var(--border);
}

.fh-splitter {
  cursor: col-resize;
  background: transparent;
}

.fh-splitter:hover,
.fh-splitter:active {
  background: color-mix(in srgb, var(--info) 35%, transparent);
}

.fh-empty {
  padding: 20px 14px;
  text-align: center;
  font-size: 12px;
  color: var(--text-faint);
}

.fh-empty.error {
  color: var(--warn);
}

.fh-row {
  display: grid;
  grid-template-columns: 1fr;
  gap: 2px;
  width: 100%;
  padding: 8px 12px;
  border: 0;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
  background: transparent;
  text-align: left;
  cursor: pointer;
  font: inherit;
  color: var(--text);
}

.fh-row:hover {
  background: color-mix(in srgb, var(--text) 4%, transparent);
}

.fh-row.active {
  background: color-mix(in srgb, var(--info) 12%, transparent);
}

.fh-row .hash {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--info);
}

.fh-row .subject {
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fh-row .meta {
  font-size: 11px;
  color: var(--text-faint);
}

.fh-diff {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.fh-diff-meta {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
  font-size: 12px;
  min-width: 0;
}

.fh-diff-meta .hash {
  font-family: var(--mono);
  color: var(--info);
  flex-shrink: 0;
}

.fh-diff-meta .subject {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  font-weight: 550;
}

.fh-diff-meta .meta {
  margin-left: auto;
  color: var(--text-faint);
  font-size: 11px;
  flex-shrink: 0;
  white-space: nowrap;
}

.fh-diff-pane {
  flex: 1;
  min-height: 0;
}
</style>
