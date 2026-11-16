<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import {
  NButton,
  NCheckbox,
  NDropdown,
  NIcon,
  NInput,
  NSpin,
  NRadioGroup,
  NRadioButton,
} from "naive-ui";
import { useNotify } from "../../composables/useNotify";
import type { DropdownOption } from "naive-ui";
import {
  CopyOutline,
  DocumentTextOutline,
  OpenOutline,
  PencilOutline,
  SearchOutline,
} from "@vicons/ionicons5";
import { openPath } from "@tauri-apps/plugin-opener";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";

const props = defineProps<{
  file: string | null;
  text: string;
  loading: boolean;
  sideBySide: boolean;
  /** workingTree 且未暂存时可 stage hunk */
  canStageHunk?: boolean;
  /** workingTree 且已暂存时可 unstage hunk */
  canUnstageHunk?: boolean;
  /** 当前工作区文件可在变更详情中直接编辑。 */
  canEdit?: boolean;
  /**
   * 受控「忽略空白」。传入时不读写 changeSession，
   * 供 Files 文件历史等无 ChangeSession 的场景使用。
   */
  ignoreWhitespace?: boolean;
}>();

const emit = defineEmits<{
  staged: [];
  edit: [];
  "update:ignoreWhitespace": [value: boolean];
}>();

const store = useAppStore();
const message = useNotify();

const bodyRef = ref<HTMLElement | null>(null);
const searchOpen = ref(false);
const searchQuery = ref("");
const searchInput = ref<{ focus: () => void } | null>(null);
const hunkIndex = ref(0);
/** 无 changeSession 且未受控时的本地忽略空白开关。 */
const localIgnoreWs = ref(false);
const ignoreWs = computed({
  get: () => {
    if (props.ignoreWhitespace !== undefined) return props.ignoreWhitespace;
    return store.changeSession?.ignoreWhitespace ?? localIgnoreWs.value;
  },
  set: (v: boolean) => {
    if (props.ignoreWhitespace !== undefined) {
      emit("update:ignoreWhitespace", v);
      return;
    }
    if (store.changeSession) {
      store.patchChangeSession({ ignoreWhitespace: v });
    } else {
      localIgnoreWs.value = v;
    }
    emit("update:ignoreWhitespace", v);
  },
});

async function copyPath(absolute: boolean) {
  if (!props.file) return;
  const project = store.activeProject;
  const text = absolute
    ? project
      ? `${project.path.replace(/\/$/, "")}/${props.file}`
      : props.file
    : props.file;
  try {
    await navigator.clipboard.writeText(text);
    message.success(absolute ? "已复制绝对路径" : "已复制相对路径");
  } catch {
    message.error("复制失败");
  }
}

const copyPathOptions: DropdownOption[] = [
  { label: "复制相对路径", key: "rel" },
  { label: "复制绝对路径", key: "abs" },
];

function onCopyPathSelect(key: string | number) {
  void copyPath(key === "abs");
}

async function openExternal() {
  const project = store.activeProject;
  if (!project || !props.file) return;
  const full = `${project.path.replace(/\/$/, "")}/${props.file}`;
  const editor = store.settings.externalEditor.trim();
  try {
    await openPath(full, editor || undefined);
  } catch (e) {
    message.error(`无法打开：${e}`);
  }
}

/** 切换到 Files 视图并预览工作区中该文件的当前内容。 */
function openInFiles() {
  if (!props.file) return;
  store.openInFilesView(props.file);
}

interface DiffLine {
  type: "hunk" | "add" | "del" | "ctx";
  text: string;
  a?: string;
  b?: string;
  raw?: string;
}

interface SideRow {
  kind: "hunk" | "change";
  hunk?: string;
  hunkIdx?: number;
  leftNum?: string;
  leftText?: string;
  leftType?: "del" | "ctx" | "empty";
  rightNum?: string;
  rightText?: string;
  rightType?: "add" | "ctx" | "empty";
}

function stripPrefix(raw: string): string {
  if (!raw) return "";
  return raw.startsWith("+") || raw.startsWith("-") || raw.startsWith(" ")
    ? raw.slice(1)
    : raw;
}

function isMeta(raw: string): boolean {
  return (
    raw.startsWith("diff ") ||
    raw.startsWith("index ") ||
    raw.startsWith("--- ") ||
    raw.startsWith("+++ ") ||
    raw.startsWith("new file") ||
    raw.startsWith("deleted file") ||
    raw.startsWith("similarity ") ||
    raw.startsWith("rename ") ||
    raw.startsWith("old mode") ||
    raw.startsWith("new mode") ||
    raw.startsWith("Binary files") ||
    raw.startsWith("GIT binary")
  );
}

const isBinary = computed(() => {
  const t = props.text;
  return (
    t.includes("Binary files ") ||
    t.includes("GIT binary patch") ||
    /\0/.test(t)
  );
});

const isHuge = computed(() => props.text.length > 800_000);

const lines = computed<DiffLine[]>(() => {
  if (!props.text || isBinary.value) return [];
  const out: DiffLine[] = [];
  let a = 0;
  let b = 0;
  for (const raw of props.text.split("\n")) {
    if (isMeta(raw)) continue;
    if (raw.startsWith("@@")) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(raw);
      if (m) {
        a = Number(m[1]) - 1;
        b = Number(m[2]) - 1;
      }
      out.push({ type: "hunk", text: raw, raw });
      continue;
    }
    if (raw.startsWith("+")) {
      b += 1;
      out.push({ type: "add", text: stripPrefix(raw), a: "", b: String(b), raw });
    } else if (raw.startsWith("-")) {
      a += 1;
      out.push({ type: "del", text: stripPrefix(raw), a: String(a), b: "", raw });
    } else if (raw.startsWith("\\")) {
      continue;
    } else {
      a += 1;
      b += 1;
      out.push({
        type: "ctx",
        text: stripPrefix(raw.startsWith(" ") ? raw : ` ${raw}`),
        a: String(a),
        b: String(b),
        raw: raw.startsWith(" ") ? raw : ` ${raw}`,
      });
    }
  }
  return out;
});

const hunkStarts = computed(() =>
  lines.value
    .map((l, i) => (l.type === "hunk" ? i : -1))
    .filter((i) => i >= 0),
);

const hunkCount = computed(() => hunkStarts.value.length);

const sideRows = computed<SideRow[]>(() => {
  const rows: SideRow[] = [];
  const src = lines.value;
  let i = 0;
  let hunkIdx = 0;
  while (i < src.length) {
    const line = src[i]!;
    if (line.type === "hunk") {
      rows.push({ kind: "hunk", hunk: line.text, hunkIdx });
      hunkIdx += 1;
      i += 1;
      continue;
    }
    if (line.type === "ctx") {
      rows.push({
        kind: "change",
        leftNum: line.a,
        leftText: line.text,
        leftType: "ctx",
        rightNum: line.b,
        rightText: line.text,
        rightType: "ctx",
      });
      i += 1;
      continue;
    }
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < src.length && src[i]!.type === "del") {
      dels.push(src[i]!);
      i += 1;
    }
    while (i < src.length && src[i]!.type === "add") {
      adds.push(src[i]!);
      i += 1;
    }
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k += 1) {
      const d = dels[k];
      const a = adds[k];
      rows.push({
        kind: "change",
        leftNum: d?.a,
        leftText: d?.text,
        leftType: d ? "del" : "empty",
        rightNum: a?.b,
        rightText: a?.text,
        rightType: a ? "add" : "empty",
      });
    }
  }
  return rows;
});

const mode = computed({
  get: () => (store.settings.diffMode === "side-by-side" ? "side" : "unified"),
  set: async (v: string) => {
    store.settings.diffMode = v === "side" ? "side-by-side" : "unified";
    await store.persistSettings();
  },
});

function signOf(type: DiffLine["type"]): string {
  if (type === "add") return "+";
  if (type === "del") return "-";
  return " ";
}

function scrollToHunk(idx: number) {
  const starts = hunkStarts.value;
  if (!starts.length) return;
  const i = ((idx % starts.length) + starts.length) % starts.length;
  hunkIndex.value = i;
  void nextTick(() => {
    const el = bodyRef.value?.querySelector(`[data-hunk="${i}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  });
}

/** 行在统一视图中的 hunk 序号；非 hunk 行返回 -1。 */
function hunkOrdinalAt(lineIdx: number): number {
  return hunkStarts.value.indexOf(lineIdx);
}

function goHunk(delta: number) {
  if (!hunkCount.value) return;
  scrollToHunk(hunkIndex.value + delta);
}

watch(
  () => props.text,
  () => {
    hunkIndex.value = 0;
  },
);

const matchLineIndexes = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return [] as number[];
  return lines.value
    .map((l, i) => (l.text.toLowerCase().includes(q) ? i : -1))
    .filter((i) => i >= 0);
});

const searchHit = ref(0);

function goSearchHit(delta: number) {
  const hits = matchLineIndexes.value;
  if (!hits.length) return;
  const next = ((searchHit.value + delta) % hits.length + hits.length) % hits.length;
  searchHit.value = next;
  const lineIdx = hits[next]!;
  void nextTick(() => {
    const el = bodyRef.value?.querySelector(`[data-line="${lineIdx}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  });
}

async function openDiffSearch() {
  searchOpen.value = true;
  await nextTick();
  searchInput.value?.focus?.();
}

function lineClass(i: number, type: string) {
  const hits = matchLineIndexes.value;
  const active =
    hits.length > 0 && hits[searchHit.value] === i && searchQuery.value.trim();
  const matched = hits.includes(i);
  return [type, matched ? "match" : "", active ? "match-active" : ""];
}

/** 从完整 diff 抽出第 idx 个 hunk，拼成可 apply 的 patch。 */
function buildHunkPatch(idx: number): string | null {
  const file = props.file;
  if (!file || !props.text) return null;
  const starts = hunkStarts.value;
  if (idx < 0 || idx >= starts.length) return null;
  const start = starts[idx]!;
  const end = idx + 1 < starts.length ? starts[idx + 1]! : lines.value.length;
  const hunkLines = lines.value.slice(start, end).map((l) => l.raw ?? l.text);
  const header =
    `diff --git a/${file} b/${file}\n` +
    `--- a/${file}\n` +
    `+++ b/${file}\n`;
  return header + hunkLines.join("\n") + "\n";
}

async function stageCurrentHunk() {
  const project = store.activeProject;
  const file = props.file;
  if (!project || !file) return;
  const patch = buildHunkPatch(hunkIndex.value);
  if (!patch) {
    message.warning("没有可暂存的 hunk");
    return;
  }
  try {
    if (props.canUnstageHunk) {
      await api.unstageHunk(project.path, file, patch);
      message.success("已取消暂存当前 hunk");
    } else {
      await api.stageHunk(project.path, file, patch);
      message.success("已暂存当前 hunk");
    }
    emit("staged");
  } catch (e) {
    message.error(String(e));
  }
}

defineExpose({
  goHunk,
  openDiffSearch,
  goSearchHit,
  hunkCount,
  hunkIndex,
});
</script>

<template>
  <div class="diff-pane">
    <div class="header">
      <div class="title">
        <span class="title-label">Diff</span>
        <strong class="path" :title="file || undefined">{{
          file || "选择文件查看 diff"
        }}</strong>
        <NDropdown
          v-if="file"
          trigger="click"
          placement="bottom-start"
          :options="copyPathOptions"
          @select="onCopyPathSelect"
        >
          <NButton
            size="tiny"
            quaternary
            class="path-action"
            title="复制路径"
          >
            <NIcon :component="CopyOutline" :size="14" />
          </NButton>
        </NDropdown>
        <NButton
          v-if="file && canEdit"
          size="tiny"
          quaternary
          class="path-action"
          title="编辑当前文件"
          @click="emit('edit')"
        >
          <NIcon :component="PencilOutline" :size="14" />
        </NButton>
        <NButton
          v-if="file"
          size="tiny"
          quaternary
          class="path-action"
          title="查看当前文件"
          @click="openInFiles"
        >
          <NIcon :component="DocumentTextOutline" :size="14" />
        </NButton>
        <NButton
          v-if="file"
          size="tiny"
          quaternary
          class="path-action"
          title="外部打开"
          @click="openExternal"
        >
          <NIcon :component="OpenOutline" :size="14" />
        </NButton>
      </div>
      <div class="header-tools">
        <template v-if="hunkCount > 0">
          <NButton size="tiny" quaternary title="上一 hunk p" @click="goHunk(-1)">
            ⟨
          </NButton>
          <span class="hunk-meta">{{ hunkIndex + 1 }}/{{ hunkCount }}</span>
          <NButton size="tiny" quaternary title="下一 hunk n" @click="goHunk(1)">
            ⟩
          </NButton>
        </template>
        <NButton
          v-if="canStageHunk || canUnstageHunk"
          size="tiny"
          secondary
          :disabled="!hunkCount"
          @click="stageCurrentHunk"
        >
          {{ canUnstageHunk ? "Unstage hunk" : "Stage hunk" }}
        </NButton>
        <label class="ws-toggle" title="忽略空白">
          <NCheckbox v-model:checked="ignoreWs" size="small" />
          <span>忽略空白</span>
        </label>
        <NButton
          size="tiny"
          quaternary
          title="搜索 ⌘F"
          @click="openDiffSearch"
        >
          <NIcon :component="SearchOutline" :size="14" />
        </NButton>
        <NRadioGroup v-model:value="mode" size="small">
          <NRadioButton value="unified">统一视图</NRadioButton>
          <NRadioButton value="side">左右视图</NRadioButton>
        </NRadioGroup>
      </div>
    </div>

    <div v-if="searchOpen" class="diff-search">
      <NInput
        ref="searchInput"
        size="small"
        clearable
        placeholder="在 Diff 中搜索…"
        v-model:value="searchQuery"
        @keydown.enter.prevent="goSearchHit(1)"
        @keydown.esc.prevent="searchOpen = false"
      />
      <span class="search-meta">
        {{
          searchQuery.trim()
            ? `${matchLineIndexes.length ? searchHit + 1 : 0}/${matchLineIndexes.length}`
            : ""
        }}
      </span>
      <NButton size="tiny" quaternary :disabled="!matchLineIndexes.length" @click="goSearchHit(-1)">
        ⟨
      </NButton>
      <NButton size="tiny" quaternary :disabled="!matchLineIndexes.length" @click="goSearchHit(1)">
        ⟩
      </NButton>
      <NButton size="tiny" quaternary @click="searchOpen = false">关闭</NButton>
    </div>

    <NSpin :show="loading" class="body">
      <div ref="bodyRef" class="body-scroll">
        <div v-if="!file" class="empty">选择文件查看 diff</div>
        <div v-else-if="isBinary" class="empty">二进制文件，无法显示文本 Diff</div>
        <div v-else-if="isHuge" class="empty">
          Diff 过大（{{ Math.round(text.length / 1024) }} KB），已跳过渲染以免卡顿
        </div>
        <div v-else-if="mode === 'side'" class="side">
          <div class="pane">
            <div class="gutter-col" aria-hidden="true">
              <div
                v-for="(row, i) in sideRows"
                :key="'lg' + i"
                class="gutter-line side-gutter"
                :class="row.kind === 'hunk' ? 'hunk' : row.leftType"
              >
                <span v-if="row.kind !== 'hunk'" class="ln" :data-n="row.leftNum || ''" />
              </div>
            </div>
            <div class="code-col">
              <div
                v-for="(row, i) in sideRows"
                :key="'lc' + i"
                class="code-line"
                :class="row.kind === 'hunk' ? 'hunk' : row.leftType"
                :data-hunk="row.kind === 'hunk' ? row.hunkIdx : undefined"
              >
                {{ row.kind === "hunk" ? row.hunk : (row.leftText ?? "") }}
              </div>
            </div>
          </div>
          <div class="pane pane-right">
            <div class="gutter-col" aria-hidden="true">
              <div
                v-for="(row, i) in sideRows"
                :key="'rg' + i"
                class="gutter-line side-gutter"
                :class="row.kind === 'hunk' ? 'hunk' : row.rightType"
              >
                <span v-if="row.kind !== 'hunk'" class="ln" :data-n="row.rightNum || ''" />
              </div>
            </div>
            <div class="code-col">
              <div
                v-for="(row, i) in sideRows"
                :key="'rc' + i"
                class="code-line"
                :class="row.kind === 'hunk' ? 'hunk' : row.rightType"
              >
                {{ row.kind === "hunk" ? row.hunk : (row.rightText ?? "") }}
              </div>
            </div>
          </div>
        </div>

        <div v-else class="unified">
          <div class="gutter-col" aria-hidden="true">
            <div
              v-for="(l, i) in lines"
              :key="'g' + i"
              class="gutter-line"
              :class="l.type"
            >
              <template v-if="l.type === 'hunk'">
                <span class="ln-spacer" />
              </template>
              <template v-else>
                <span class="ln" :data-n="l.a || ''" />
                <span class="ln" :data-n="l.b || ''" />
                <span class="sign" :data-sign="signOf(l.type)" />
              </template>
            </div>
          </div>
          <div class="code-col">
            <div
              v-for="(l, i) in lines"
              :key="'c' + i"
              class="code-line"
              :class="lineClass(i, l.type)"
              :data-line="i"
              :data-hunk="l.type === 'hunk' ? hunkOrdinalAt(i) : undefined"
            >
              {{ l.text }}
            </div>
          </div>
        </div>
      </div>
    </NSpin>
  </div>
</template>

<style scoped>
.diff-pane {
  min-width: 0;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-editor);
}

.header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-panel);
  flex-shrink: 0;
}

.header-tools {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  margin-left: auto;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.hunk-meta {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text-dim);
  min-width: 2.5em;
  text-align: center;
}

.ws-toggle {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--text-dim);
  cursor: pointer;
  user-select: none;
}

.diff-search {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-panel);
  flex-shrink: 0;
}

.diff-search :deep(.n-input) {
  flex: 1;
  max-width: 320px;
}

.search-meta {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text-faint);
  min-width: 3em;
}

.title {
  display: flex;
  flex: 1 1 240px;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 12.5px;
  color: var(--text-dim);
}

.title-label {
  flex-shrink: 0;
}

.title-label::after {
  content: "·";
  margin-left: 6px;
  color: var(--text-faint);
}

.path {
  color: var(--text);
  font-family: var(--mono);
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.path-action {
  flex-shrink: 0;
  color: var(--text-faint);
}

.path-action:hover {
  color: var(--text);
}

.body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.55;
}

.body :deep(.n-spin-container),
.body :deep(.n-spin-content) {
  height: 100%;
  min-height: 100%;
  display: flex;
  flex-direction: column;
}

.body-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.unified {
  display: flex;
  /* 长行撑开宽度，由 body-scroll 横向滚动查看 */
  width: max-content;
  min-width: 100%;
  min-height: 100%;
  align-items: flex-start;
}

.gutter-col {
  flex: 0 0 auto;
  user-select: none;
  -webkit-user-select: none;
  position: sticky;
  left: 0;
  z-index: 1;
  background: var(--bg-editor);
  border-right: 1px solid color-mix(in srgb, var(--border) 80%, transparent);
}

.gutter-line {
  display: grid;
  grid-template-columns: 44px 44px 14px;
  padding: 0 0 0 8px;
  white-space: pre;
  min-height: 1.55em;
}

.gutter-line.hunk {
  background: var(--diff-hunk-bg);
  margin: 2px 0;
  min-height: calc(1.55em + 8px);
  padding-top: 4px;
  padding-bottom: 4px;
}

.gutter-line.del {
  background: var(--diff-del-bg);
}

.gutter-line.add {
  background: var(--diff-add-bg);
}

.ln-spacer {
  grid-column: 1 / -1;
}

.code-col {
  flex: 1 0 auto;
  min-width: 0;
}

.code-line {
  padding: 0 8px 0 4px;
  white-space: pre;
  min-height: 1.55em;
  width: max-content;
  min-width: 100%;
  box-sizing: border-box;
}

.code-line.hunk {
  color: var(--text-faint);
  background: var(--diff-hunk-bg);
  padding-top: 4px;
  padding-bottom: 4px;
  margin: 2px 0;
}

.code-line.del {
  background: var(--diff-del-bg);
}

.code-line.add {
  background: var(--diff-add-bg);
}

.code-line.match {
  outline: 1px solid color-mix(in srgb, var(--warn) 45%, transparent);
}

.code-line.match-active {
  outline: 2px solid var(--warn);
  background: color-mix(in srgb, var(--warn) 18%, transparent);
}

.sign {
  color: var(--text-faint);
}

.sign::before {
  content: attr(data-sign);
}

.ln {
  color: var(--text-faint);
  text-align: right;
  padding-right: 10px;
}

.ln::before {
  content: attr(data-n);
}

.side {
  display: grid;
  grid-template-columns: 1fr 1fr;
  min-height: 100%;
  width: 100%;
  align-items: start;
}

.pane {
  display: flex;
  min-width: 0;
  overflow-x: auto;
  border-right: 1px solid var(--border);
}

.pane .code-col {
  flex: 1 0 auto;
}

.pane .code-line {
  width: max-content;
  min-width: 100%;
}

.pane-right {
  border-right: none;
}

.side-gutter {
  grid-template-columns: 44px;
}

.gutter-line.empty,
.code-line.empty {
  background: var(--bg-muted);
}

.gutter-line.ctx,
.code-line.ctx {
  background: transparent;
}

.empty {
  padding: 48px 40px;
  text-align: center;
  color: var(--text-faint);
}
</style>
