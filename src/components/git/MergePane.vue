<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { NButton, NIcon, NSpin, useMessage } from "naive-ui";
import { CopyOutline, OpenOutline } from "@vicons/ionicons5";
import { openPath } from "@tauri-apps/plugin-opener";
import { api } from "../../api/tauri";
import { useAppStore } from "../../stores/app";
import {
  conflictMergeLayout,
  countConflictHunks,
  parseConflictSegments,
  resolveAllConflicts,
  resolveConflictAt,
  resolveConflictBoth,
  type GitConflictSide,
} from "../../utils/conflictLabels";
import { loadWorkingTreeSession } from "../../utils/changeSession";

const props = defineProps<{
  file: string | null;
}>();

const emit = defineEmits<{
  resolved: [];
}>();

const store = useAppStore();
const message = useMessage();

const loading = ref(false);
const busy = ref(false);
const leftText = ref("");
const rightText = ref("");
const resultDraft = ref("");
const editMode = ref(false);
const dirty = ref(false);

const leftScroll = ref<HTMLElement | null>(null);
const midScroll = ref<HTMLElement | null>(null);
const rightScroll = ref<HTMLElement | null>(null);
let syncingScroll = false;

const conflictSource = computed(() => {
  const s = store.changeSession?.source;
  return s?.kind === "conflict" ? s : null;
});

const layout = computed(() =>
  conflictMergeLayout(conflictSource.value, store.activeProject?.branch),
);

const remaining = computed(() => countConflictHunks(resultDraft.value));

const midBlocks = computed(() => {
  let conflictIndex = 0;
  return parseConflictSegments(resultDraft.value).map((seg) => {
    if (seg.kind === "plain") {
      return { ...seg, conflictIndex: -1 as number };
    }
    const idx = conflictIndex;
    conflictIndex += 1;
    return { ...seg, conflictIndex: idx };
  });
});

function sideText(side: GitConflictSide, ours: string, theirs: string) {
  return side === "ours" ? ours : theirs;
}

async function copyPath() {
  if (!props.file) return;
  try {
    await navigator.clipboard.writeText(props.file);
    message.success("已复制路径");
  } catch {
    message.error("复制失败");
  }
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

async function persist(content: string, stage: boolean) {
  const project = store.activeProject;
  if (!project || !props.file) return;
  await api.writeWorktreeFile(project.path, props.file, content, stage);
  resultDraft.value = content;
  dirty.value = false;
}

async function applyDraft(next: string, note: string) {
  if (!props.file || busy.value) return;
  busy.value = true;
  try {
    const stage = countConflictHunks(next) === 0;
    await persist(next, stage);
    if (stage) {
      message.success(`${note} · 已标记解决`);
      await loadWorkingTreeSession(store);
      await store.refreshActiveProject();
      const conflicts = store.changeSession?.files.filter((f) => f.conflicted) ?? [];
      if (conflicts[0]) {
        store.selectChangeFile(conflicts[0].path, conflicts[0].staged ?? null);
      } else {
        message.info("本提交冲突已解决，可以继续变基");
      }
    } else {
      message.success(note);
      emit("resolved");
    }
  } catch (e) {
    message.error(String(e));
  } finally {
    busy.value = false;
  }
}

function acceptHunk(index: number, which: "left" | "right" | "both") {
  const leftSide = layout.value.left.gitSide;
  const rightSide = layout.value.right.gitSide;
  let next: string;
  if (which === "both") {
    next = resolveConflictBoth(resultDraft.value, index, leftSide);
  } else {
    const gitSide: GitConflictSide = which === "left" ? leftSide : rightSide;
    const segs = parseConflictSegments(resultDraft.value);
    let c = 0;
    let replacement = "";
    for (const seg of segs) {
      if (seg.kind !== "conflict") continue;
      if (c === index) {
        replacement = sideText(gitSide, seg.ours, seg.theirs);
        break;
      }
      c += 1;
    }
    next = resolveConflictAt(resultDraft.value, index, replacement);
  }
  const label =
    which === "left"
      ? `已采用${layout.value.left.shortLabel}`
      : which === "right"
        ? `已采用${layout.value.right.shortLabel}`
        : "已保留两侧";
  void applyDraft(next, label);
}

function acceptAll(which: "left" | "right") {
  const gitSide = which === "left" ? layout.value.left.gitSide : layout.value.right.gitSide;
  const next = resolveAllConflicts(resultDraft.value, gitSide);
  const label = which === "left" ? layout.value.left.adoptLabel : layout.value.right.adoptLabel;
  void applyDraft(next, label);
}

async function saveManual() {
  if (!props.file || busy.value) return;
  busy.value = true;
  try {
    const stage = remaining.value === 0;
    await persist(resultDraft.value, stage);
    message.success(stage ? "已保存并标记解决" : "已保存合并结果（仍有冲突标记）");
    editMode.value = false;
    emit("resolved");
  } catch (e) {
    message.error(String(e));
  } finally {
    busy.value = false;
  }
}

async function markResolved() {
  const project = store.activeProject;
  if (!project || !props.file || busy.value) return;
  if (remaining.value > 0) {
    message.warning(`仍有 ${remaining.value} 处冲突未解决`);
    return;
  }
  busy.value = true;
  try {
    if (dirty.value) {
      await persist(resultDraft.value, true);
    } else {
      await api.markResolved(project.path, [props.file]);
    }
    message.success("已标记解决");
    emit("resolved");
  } catch (e) {
    message.error(String(e));
  } finally {
    busy.value = false;
  }
}

async function load() {
  const project = store.activeProject;
  if (!project || !props.file) {
    leftText.value = "";
    rightText.value = "";
    resultDraft.value = "";
    loading.value = false;
    dirty.value = false;
    return;
  }
  loading.value = true;
  const path = project.path;
  const file = props.file;
  try {
    const [stages, worktree] = await Promise.all([
      api.readConflictStages(path, file),
      api.readFile(path, file).catch(() => ""),
    ]);
    if (store.activeProject?.path !== path || props.file !== file) return;
    const ours = stages.ours ?? "";
    const theirs = stages.theirs ?? "";
    const lay = conflictMergeLayout(
      store.changeSession?.source?.kind === "conflict"
        ? store.changeSession.source
        : null,
      store.activeProject?.branch,
    );
    leftText.value =
      sideText(lay.left.gitSide, ours, theirs) || `（无 ${lay.left.label}）`;
    rightText.value =
      sideText(lay.right.gitSide, ours, theirs) || `（无 ${lay.right.label}）`;
    if (!dirty.value) {
      resultDraft.value = worktree || "";
    }
  } catch (e) {
    const err = String(e);
    leftText.value = err;
    rightText.value = err;
    if (!dirty.value) resultDraft.value = err;
  } finally {
    if (store.activeProject?.path === path && props.file === file) {
      loading.value = false;
    }
  }
}

watch(
  () => [props.file, store.activeProject?.path, store.changeSession?.meta.subtitle],
  () => {
    dirty.value = false;
    editMode.value = false;
    void load();
  },
  { immediate: true },
);

function onScroll(source: "left" | "mid" | "right", ev: Event) {
  if (syncingScroll) return;
  const el = ev.target as HTMLElement;
  const ratio =
    el.scrollHeight <= el.clientHeight
      ? 0
      : el.scrollTop / (el.scrollHeight - el.clientHeight);
  const targets = [
    source !== "left" ? leftScroll.value : null,
    source !== "mid" ? midScroll.value : null,
    source !== "right" ? rightScroll.value : null,
  ];
  syncingScroll = true;
  for (const t of targets) {
    if (!t) continue;
    const max = t.scrollHeight - t.clientHeight;
    t.scrollTop = ratio * Math.max(max, 0);
  }
  requestAnimationFrame(() => {
    syncingScroll = false;
  });
}

function linesOf(text: string) {
  return text.length ? text.split("\n") : [""];
}

async function focusEdit() {
  editMode.value = true;
  await nextTick();
}
</script>

<template>
  <div class="merge-pane">
    <div class="chrome">
      <div class="chrome-left">
        <span class="kicker">{{ layout.op === "rebase" ? "变基合并" : "冲突合并" }}</span>
        <strong class="path" :title="file || undefined">{{ file || "未选择文件" }}</strong>
        <NButton
          v-if="file"
          size="tiny"
          quaternary
          class="icon-btn"
          title="复制路径"
          @click="copyPath"
        >
          <NIcon :component="CopyOutline" :size="14" />
        </NButton>
        <NButton
          v-if="file"
          size="tiny"
          quaternary
          class="icon-btn"
          title="外部打开"
          @click="openExternal"
        >
          <NIcon :component="OpenOutline" :size="14" />
        </NButton>
      </div>
      <div class="chrome-sub" :title="layout.legend">{{ layout.context }}</div>
    </div>

    <div class="actions">
      <div class="actions-left">
        <NButton
          size="tiny"
          secondary
          :loading="busy"
          :disabled="!file || remaining === 0"
          @click="acceptAll('left')"
        >
          {{ layout.left.adoptLabel }}
        </NButton>
        <NButton
          size="tiny"
          secondary
          :loading="busy"
          :disabled="!file || remaining === 0"
          @click="acceptAll('right')"
        >
          {{ layout.right.adoptLabel }}
        </NButton>
        <NButton
          size="tiny"
          quaternary
          :disabled="!file"
          @click="focusEdit"
        >
          编辑结果
        </NButton>
      </div>
      <div class="actions-right">
        <span class="remain" :class="{ done: remaining === 0 }">
          冲突块 {{ remaining }}
        </span>
        <NButton
          v-if="editMode || dirty"
          size="tiny"
          secondary
          :loading="busy"
          :disabled="!file"
          @click="saveManual"
        >
          保存结果
        </NButton>
        <NButton
          size="tiny"
          type="primary"
          :loading="busy"
          :disabled="!file || remaining > 0"
          @click="markResolved"
        >
          标记已解决
        </NButton>
      </div>
    </div>

    <NSpin :show="loading" class="body">
      <div class="tri">
        <section class="col left-col">
          <header class="col-head left-head">{{ layout.left.label }}</header>
          <div
            ref="leftScroll"
            class="code"
            @scroll="onScroll('left', $event)"
          >
            <div v-for="(line, i) in linesOf(leftText)" :key="`l-${i}`" class="line">
              {{ line || "\u00a0" }}
            </div>
          </div>
        </section>

        <section class="col mid-col">
          <header class="col-head mid-head">
            {{ layout.resultLabel }}
            <span class="mid-hint">可按块采用左右侧</span>
          </header>

          <div v-if="editMode" class="edit-wrap">
            <textarea
              v-model="resultDraft"
              class="editor"
              spellcheck="false"
              @input="dirty = true"
            />
          </div>
          <div
            v-else
            ref="midScroll"
            class="code mid-code"
            @scroll="onScroll('mid', $event)"
          >
            <template v-for="(seg, si) in midBlocks" :key="`s-${si}`">
              <template v-if="seg.kind === 'plain'">
                <div
                  v-for="(line, i) in linesOf(seg.text)"
                  :key="`p-${si}-${i}`"
                  class="line"
                >
                  {{ line || "\u00a0" }}
                </div>
              </template>
              <div v-else class="hunk">
                <div class="hunk-bar">
                  <span class="hunk-title">冲突 #{{ seg.conflictIndex + 1 }}</span>
                  <NButton
                    size="tiny"
                    secondary
                    :disabled="busy"
                    @click="acceptHunk(seg.conflictIndex, 'left')"
                  >
                    用{{ layout.left.shortLabel }}
                  </NButton>
                  <NButton
                    size="tiny"
                    secondary
                    :disabled="busy"
                    @click="acceptHunk(seg.conflictIndex, 'right')"
                  >
                    用{{ layout.right.shortLabel }}
                  </NButton>
                  <NButton
                    size="tiny"
                    quaternary
                    :disabled="busy"
                    @click="acceptHunk(seg.conflictIndex, 'both')"
                  >
                    两侧都要
                  </NButton>
                </div>
                <div class="hunk-preview">
                  <div class="hunk-side left-preview">
                    <div class="hunk-side-label">{{ layout.left.shortLabel }}</div>
                    <div
                      v-for="(line, i) in linesOf(sideText(layout.left.gitSide, seg.ours, seg.theirs))"
                      :key="`hl-${si}-${i}`"
                      class="line"
                    >
                      {{ line || "\u00a0" }}
                    </div>
                  </div>
                  <div class="hunk-side right-preview">
                    <div class="hunk-side-label">{{ layout.right.shortLabel }}</div>
                    <div
                      v-for="(line, i) in linesOf(sideText(layout.right.gitSide, seg.ours, seg.theirs))"
                      :key="`hr-${si}-${i}`"
                      class="line"
                    >
                      {{ line || "\u00a0" }}
                    </div>
                  </div>
                </div>
              </div>
            </template>
          </div>
        </section>

        <section class="col right-col">
          <header class="col-head right-head">{{ layout.right.label }}</header>
          <div
            ref="rightScroll"
            class="code"
            @scroll="onScroll('right', $event)"
          >
            <div v-for="(line, i) in linesOf(rightText)" :key="`r-${i}`" class="line">
              {{ line || "\u00a0" }}
            </div>
          </div>
        </section>
      </div>
    </NSpin>
  </div>
</template>

<style scoped>
.merge-pane {
  min-width: 0;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-muted);
}

.chrome {
  padding: 8px 12px 6px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-panel);
  flex-shrink: 0;
}

.chrome-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 12.5px;
}

.kicker {
  flex-shrink: 0;
  font-weight: 700;
  color: var(--accent-deep);
  letter-spacing: 0.02em;
}

.kicker::after {
  content: "·";
  margin-left: 6px;
  color: var(--text-faint);
  font-weight: 400;
}

.path {
  font-family: var(--mono);
  font-weight: 550;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.icon-btn {
  color: var(--text-faint);
}

.chrome-sub {
  margin-top: 4px;
  font-size: 12px;
  font-family: var(--mono);
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-panel);
  flex-shrink: 0;
  flex-wrap: wrap;
}

.actions-left,
.actions-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.remain {
  font-size: 12px;
  color: var(--warn);
  font-variant-numeric: tabular-nums;
}

.remain.done {
  color: var(--ok);
}

.body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.tri {
  height: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr) minmax(0, 1fr);
  min-height: 0;
}

.col {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-right: 1px solid var(--border);
}

.col:last-child {
  border-right: none;
}

.col-head {
  flex-shrink: 0;
  padding: 6px 10px;
  font-size: 11.5px;
  font-weight: 650;
  font-family: var(--mono);
  border-bottom: 1px solid var(--border);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.left-head {
  background: var(--diff-add-bg);
}

.right-head {
  background: var(--diff-del-bg);
}

.mid-head {
  background: var(--accent-soft);
}

.mid-hint {
  font-weight: 400;
  font-size: 11px;
  color: var(--text-faint);
  font-family: var(--sans);
}

.code {
  margin: 0;
  padding: 8px 10px;
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.55;
  color: var(--text);
  overflow: auto;
  flex: 1;
  min-height: 0;
  background: #f7f9fb;
}

.left-col .code {
  background: color-mix(in srgb, var(--diff-add-bg) 40%, #f7f9fb);
}

.right-col .code {
  background: color-mix(in srgb, var(--diff-del-bg) 40%, #f7f9fb);
}

.mid-code {
  background: #fff;
}

.line {
  white-space: pre;
  min-height: 1.55em;
}

.hunk {
  margin: 8px 0;
  border: 1px solid var(--border);
  border-radius: 4px;
  overflow: hidden;
  background: var(--bg-panel);
}

.hunk-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 6px 8px;
  background: var(--warn-soft);
  border-bottom: 1px solid var(--border);
}

.hunk-title {
  font-size: 11px;
  font-weight: 650;
  color: var(--warn);
  margin-right: 4px;
}

.hunk-preview {
  display: grid;
  grid-template-columns: 1fr 1fr;
  max-height: 220px;
  overflow: auto;
}

.hunk-side {
  padding: 6px 8px;
  font-size: 11.5px;
  line-height: 1.5;
  overflow: auto;
  border-right: 1px solid var(--border);
}

.hunk-side:last-child {
  border-right: none;
}

.left-preview {
  background: color-mix(in srgb, var(--diff-add-bg) 55%, transparent);
}

.right-preview {
  background: color-mix(in srgb, var(--diff-del-bg) 55%, transparent);
}

.hunk-side-label {
  font-size: 10px;
  font-weight: 650;
  color: var(--text-dim);
  margin-bottom: 4px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.edit-wrap {
  flex: 1;
  min-height: 0;
  display: flex;
  padding: 0;
}

.editor {
  flex: 1;
  width: 100%;
  border: none;
  resize: none;
  padding: 10px 12px;
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.55;
  color: var(--text);
  background: #fff;
  outline: none;
}
</style>
