<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { NButton, NDropdown, NIcon, NSpin, useMessage } from "naive-ui";
import type { DropdownOption } from "naive-ui";
import { CopyOutline, OpenOutline } from "@vicons/ionicons5";
import { openPath } from "@tauri-apps/plugin-opener";
import { api } from "../../api/tauri";
import { useAppStore } from "../../stores/app";
import type {
  ConflictAiContext,
  ConflictExplainResult,
  ConflictHunkSuggestion,
} from "../../types";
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
/** 冲突块内展开的局部共同祖先预览。 */
const expandedBaseHunks = ref<Record<number, boolean>>({});
/** 当前聚焦的冲突块（0-based），用于导航。 */
const activeConflictIndex = ref(0);

const leftScroll = ref<HTMLElement | null>(null);
const midScroll = ref<HTMLElement | null>(null);
const rightScroll = ref<HTMLElement | null>(null);

/**
 * 三栏联动：只认当前手势的主导栏，从动栏的程序化 scroll 事件一律忽略，
 * 避免比例同步在高度不等时互相顶、滚完又往回跳。
 */
let scrollLeader: "left" | "mid" | "right" | null = null;
let scrollLeaderTimer: ReturnType<typeof setTimeout> | null = null;

/** 当前已加载左右侧的文件；换文件时清空，解决后保留便于 review。 */
let sidesForFile: string | null = null;

/** AI：解释抽屉 */
const explainOpen = ref(false);
const explainLoading = ref(false);
const explainError = ref("");
const explainResult = ref<ConflictExplainResult | null>(null);

type HunkAiState = {
  loadingSuggest?: boolean;
  loadingDraft?: boolean;
  suggestion?: ConflictHunkSuggestion | null;
  suggestError?: string;
  draft?: string | null;
  draftError?: string;
};

const hunkAi = ref<Record<number, HunkAiState>>({});
const pendingDraft = ref<{ index: number; text: string } | null>(null);

const conflictSource = computed(() => {
  const s = store.changeSession?.source;
  return s?.kind === "conflict" ? s : null;
});

const aiAssistEnabled = computed(() => store.settings.ai.assistConflicts);

const layout = computed(() =>
  conflictMergeLayout(conflictSource.value, store.activeProject?.branch),
);

const remaining = computed(() => countConflictHunks(resultDraft.value));

const fileResolved = computed(() => {
  if (!props.file) return false;
  const entry = store.changeSession?.files.find((f) => f.path === props.file);
  if (entry) return !entry.conflicted;
  return remaining.value === 0 && !!resultDraft.value;
});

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

function buildAiCtx(file: string): ConflictAiContext | null {
  const src = conflictSource.value;
  if (!src) return null;
  let direction = "";
  if (src.headName && src.onto) direction = `${src.headName} → ${src.onto}`;
  else if (src.onto) direction = `onto ${src.onto}`;
  else if (src.headName) direction = src.headName;
  const currentCommit = src.currentHash
    ? src.currentSubject
      ? `${src.currentHash} ${src.currentSubject}`
      : src.currentHash
    : (src.currentSubject ?? null);
  return {
    op: src.op,
    direction,
    stepLabel: src.stepLabel ?? null,
    currentCommit,
    file,
  };
}

function openAiSettings() {
  store.openSettings("ai");
}

function patchHunkAi(index: number, patch: Partial<HunkAiState>) {
  hunkAi.value = {
    ...hunkAi.value,
    [index]: { ...(hunkAi.value[index] ?? {}), ...patch },
  };
}

function suggestionActionLabel(action: string): string {
  switch (action) {
    case "take_current":
      return `按建议：用${layout.value.left.shortLabel}`;
    case "take_baseline":
      return `按建议：用${layout.value.right.shortLabel}`;
    case "take_both":
      return "按建议：两侧都要";
    default:
      return "";
  }
}

async function runExplain() {
  if (!props.file || !aiAssistEnabled.value) return;
  const ctx = buildAiCtx(props.file);
  if (!ctx) {
    message.warning("当前不在冲突会话中");
    return;
  }
  explainOpen.value = true;
  explainLoading.value = true;
  explainError.value = "";
  explainResult.value = null;
  try {
    explainResult.value = await api.explainConflict(
      ctx,
      layout.value.left.shortLabel,
      layout.value.right.shortLabel,
      leftText.value,
      rightText.value,
    );
  } catch (e) {
    explainError.value = String(e);
  } finally {
    explainLoading.value = false;
  }
}

async function runSuggest(index: number) {
  if (!props.file || !aiAssistEnabled.value || busy.value) return;
  const ctx = buildAiCtx(props.file);
  if (!ctx) return;
  const segs = parseConflictSegments(resultDraft.value);
  let c = 0;
  let ours = "";
  let theirs = "";
  for (const seg of segs) {
    if (seg.kind !== "conflict") continue;
    if (c === index) {
      ours = seg.ours;
      theirs = seg.theirs;
      break;
    }
    c += 1;
  }
  const currentHunk = sideText(layout.value.left.gitSide, ours, theirs);
  const baselineHunk = sideText(layout.value.right.gitSide, ours, theirs);
  patchHunkAi(index, {
    loadingSuggest: true,
    suggestError: "",
    suggestion: null,
  });
  try {
    const suggestion = await api.suggestConflictHunk(
      ctx,
      layout.value.left.shortLabel,
      layout.value.right.shortLabel,
      currentHunk,
      baselineHunk,
    );
    patchHunkAi(index, { suggestion, loadingSuggest: false });
  } catch (e) {
    patchHunkAi(index, {
      loadingSuggest: false,
      suggestError: String(e),
    });
  }
}

async function runDraft(index: number) {
  if (!props.file || !aiAssistEnabled.value || busy.value) return;
  const ctx = buildAiCtx(props.file);
  if (!ctx) return;
  const segs = parseConflictSegments(resultDraft.value);
  let c = 0;
  let ours = "";
  let theirs = "";
  for (const seg of segs) {
    if (seg.kind !== "conflict") continue;
    if (c === index) {
      ours = seg.ours;
      theirs = seg.theirs;
      break;
    }
    c += 1;
  }
  const currentHunk = sideText(layout.value.left.gitSide, ours, theirs);
  const baselineHunk = sideText(layout.value.right.gitSide, ours, theirs);
  patchHunkAi(index, { loadingDraft: true, draftError: "" });
  try {
    const text = await api.draftConflictHunk(
      ctx,
      layout.value.left.shortLabel,
      layout.value.right.shortLabel,
      currentHunk,
      baselineHunk,
    );
    pendingDraft.value = { index, text };
    patchHunkAi(index, { loadingDraft: false, draft: text });
  } catch (e) {
    patchHunkAi(index, {
      loadingDraft: false,
      draftError: String(e),
    });
  }
}

function applySuggestion(index: number) {
  const s = hunkAi.value[index]?.suggestion;
  if (!s) return;
  if (s.action === "take_current") acceptHunk(index, "left");
  else if (s.action === "take_baseline") acceptHunk(index, "right");
  else if (s.action === "take_both") acceptHunk(index, "both");
  else message.info("建议手改此块，请直接编辑合并结果");
}

function adoptPendingDraft() {
  const d = pendingDraft.value;
  if (!d) return;
  const next = resolveConflictAt(resultDraft.value, d.index, d.text);
  const from = d.index;
  pendingDraft.value = null;
  void applyDraft(next, "已采用草案", { fromConflictIndex: from });
}

function dismissPendingDraft() {
  pendingDraft.value = null;
}

function sideText(side: GitConflictSide, ours: string, theirs: string) {
  return side === "ours" ? ours : theirs;
}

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

async function persist(content: string, stage: boolean) {
  const project = store.activeProject;
  if (!project || !props.file) return;
  await api.writeWorktreeFile(project.path, props.file, content, stage);
  resultDraft.value = content;
  dirty.value = false;
}

async function applyDraft(
  next: string,
  note: string,
  opts?: { fromConflictIndex?: number },
) {
  if (!props.file || busy.value) return;
  busy.value = true;
  try {
    const stage = countConflictHunks(next) === 0;
    await persist(next, stage);
    if (stage) {
      message.success(`${note} · 已标记解决，可继续调整合并结果`);
      // 刷新列表状态，但留在当前文件三栏中 review，不跳到下一冲突 / Diff
      const path = props.file;
      const staged = store.changeSession?.selectedStaged ?? null;
      await loadWorkingTreeSession(store);
      await store.refreshActiveProject();
      store.selectChangeFile(path, staged);
      if (store.changeBrowserMode !== "focus") {
        store.setChangeBrowserMode("focus");
      }
      const left = store.changeSession?.files.filter((f) => f.conflicted).length ?? 0;
      if (left === 0) {
        message.info("本提交冲突已解决 · 可继续 review，然后在底栏继续操作");
      }
      activeConflictIndex.value = 0;
    } else {
      message.success(note);
      emit("resolved");
      const left = countConflictHunks(resultDraft.value);
      if (left > 0 && opts?.fromConflictIndex != null) {
        const nextIdx = Math.min(opts.fromConflictIndex, left - 1);
        activeConflictIndex.value = nextIdx;
        await nextTick();
        scrollToConflict(nextIdx);
      }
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
  void applyDraft(next, label, { fromConflictIndex: index });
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
    activeConflictIndex.value = 0;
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
    const base = stages.base ?? "";
    const lay = conflictMergeLayout(
      store.changeSession?.source?.kind === "conflict"
        ? store.changeSession.source
        : null,
      store.activeProject?.branch,
    );
    const fileChanged = sidesForFile !== file;
    if (fileChanged) {
      sidesForFile = file;
      leftText.value = "";
      rightText.value = "";
      expandedBaseHunks.value = {};
      activeConflictIndex.value = 0;
    }
    // 标记解决后 index stage 会清空；同一文件保留左右侧，便于继续 review
    if (ours || theirs || base || fileChanged) {
      leftText.value =
        sideText(lay.left.gitSide, ours, theirs) || `（无 ${lay.left.label}）`;
      rightText.value =
        sideText(lay.right.gitSide, ours, theirs) || `（无 ${lay.right.label}）`;
    }
    if (!dirty.value) {
      resultDraft.value = worktree || "";
    }
    await nextTick();
    if (countConflictHunks(resultDraft.value) > 0) {
      const i = Math.min(
        activeConflictIndex.value,
        countConflictHunks(resultDraft.value) - 1,
      );
      activeConflictIndex.value = Math.max(0, i);
      scrollToConflict(activeConflictIndex.value);
    }
  } catch (e) {
    const err = String(e);
    if (!leftText.value) leftText.value = err;
    if (!rightText.value) rightText.value = err;
    if (!dirty.value) resultDraft.value = err;
  } finally {
    if (store.activeProject?.path === path && props.file === file) {
      loading.value = false;
    }
  }
}

/**
 * 仅在换文件 / 换项目 / 变基前进到下一提交时重载。
 * 不跟 session.subtitle（含冲突计数）——解决块时刷新列表不应把滚动条拽回顶部。
 */
watch(
  () => [
    props.file,
    store.activeProject?.path,
    conflictSource.value?.currentHash ?? "",
    conflictSource.value?.stepLabel ?? "",
  ],
  () => {
    dirty.value = false;
    editMode.value = false;
    explainOpen.value = false;
    explainResult.value = null;
    explainError.value = "";
    hunkAi.value = {};
    pendingDraft.value = null;
    activeConflictIndex.value = 0;
    void load();
  },
  { immediate: true },
);

function onScroll(source: "left" | "mid" | "right", ev: Event) {
  if (scrollLeader && scrollLeader !== source) return;
  scrollLeader = source;
  if (scrollLeaderTimer) clearTimeout(scrollLeaderTimer);
  scrollLeaderTimer = setTimeout(() => {
    scrollLeader = null;
    scrollLeaderTimer = null;
  }, 120);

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
  for (const t of targets) {
    if (!t) continue;
    const max = t.scrollHeight - t.clientHeight;
    const next = ratio * Math.max(max, 0);
    if (Math.abs(t.scrollTop - next) > 1) {
      t.scrollTop = next;
    }
  }
}

function linesOf(text: string) {
  return text.length ? text.split("\n") : [""];
}

/** 仅使用冲突标记内的局部 base（||||||| …），不回退整文件 stage :1。 */
function hunkBaseText(seg: { base?: string }): string {
  return seg.base != null && seg.base.length > 0 ? seg.base : "";
}

function toggleHunkBase(index: number) {
  expandedBaseHunks.value = {
    ...expandedBaseHunks.value,
    [index]: !expandedBaseHunks.value[index],
  };
}

function scrollToConflict(index: number) {
  const n = remaining.value;
  if (n <= 0) return;
  const i = Math.max(0, Math.min(index, n - 1));
  activeConflictIndex.value = i;
  const el = midScroll.value?.querySelector(
    `[data-conflict="${i}"]`,
  ) as HTMLElement | null;
  el?.scrollIntoView({ block: "center", behavior: "smooth" });
}

/** 上一 / 下一冲突块；供工具栏与 ChangeBrowser 快捷键 n/p。 */
function goConflict(delta: number) {
  const n = remaining.value;
  if (n <= 0) return;
  const next = (activeConflictIndex.value + delta + n) % n;
  scrollToConflict(next);
}

async function focusEdit() {
  editMode.value = true;
  await nextTick();
}

defineExpose({ goConflict });
</script>

<template>
  <div class="merge-pane">
    <div class="chrome">
      <div class="chrome-left">
        <span class="kicker">{{ layout.op === "rebase" ? "变基合并" : "冲突合并" }}</span>
        <strong class="path" :title="file || undefined">{{ file || "未选择文件" }}</strong>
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
            class="icon-btn"
            title="复制路径"
          >
            <NIcon :component="CopyOutline" :size="14" />
          </NButton>
        </NDropdown>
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
        <NButton
          v-if="aiAssistEnabled"
          size="tiny"
          quaternary
          :disabled="!file"
          :loading="explainLoading"
          @click="runExplain"
        >
          解释冲突
        </NButton>
      </div>
      <div class="actions-right">
        <template v-if="remaining > 0">
          <NButton
            size="tiny"
            quaternary
            title="上一冲突块 p"
            @click="goConflict(-1)"
          >
            ⟨
          </NButton>
          <span class="remain" title="冲突块导航">
            冲突 {{ activeConflictIndex + 1 }}/{{ remaining }}
          </span>
          <NButton
            size="tiny"
            quaternary
            title="下一冲突块 n"
            @click="goConflict(1)"
          >
            ⟩
          </NButton>
        </template>
        <span
          v-else
          class="remain"
          :class="{ done: fileResolved }"
        >
          {{ fileResolved ? "已解决 · 可调整结果" : "冲突块 0" }}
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
          {{ fileResolved && remaining === 0 ? "已解决" : "标记已解决" }}
        </NButton>
      </div>
    </div>

    <div v-if="fileResolved && remaining === 0" class="review-banner">
      合并结果可继续编辑或对照左右侧。确认后请在底栏继续操作；仍有其它冲突文件可从左侧列表切换。
    </div>

    <NSpin :show="loading" class="body">
      <div class="tri">
        <section class="col left-col">
          <header class="col-head left-head">
            <span>{{ layout.left.label }}</span>
            <span class="stage-tag">{{ layout.left.gitSide }}</span>
          </header>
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

          <div v-if="pendingDraft" class="draft-banner">
            <span class="draft-pill">草案 · 未采用</span>
            <span class="draft-meta">冲突 #{{ pendingDraft.index + 1 }}</span>
            <div class="draft-actions">
              <NButton size="tiny" type="primary" :disabled="busy" @click="adoptPendingDraft">
                采用草案
              </NButton>
              <NButton size="tiny" quaternary :disabled="busy" @click="dismissPendingDraft">
                丢弃
              </NButton>
            </div>
          </div>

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
              <div
                v-else
                class="hunk"
                :class="{ active: seg.conflictIndex === activeConflictIndex }"
                :data-conflict="seg.conflictIndex"
                @click="activeConflictIndex = seg.conflictIndex"
              >
                <div class="hunk-bar">
                  <span class="hunk-title">冲突 #{{ seg.conflictIndex + 1 }}</span>
                  <NButton
                    size="tiny"
                    quaternary
                    :disabled="!hunkBaseText(seg)"
                    :title="
                      hunkBaseText(seg) ? '展开本块共同祖先' : '无共同祖先'
                    "
                    @click="toggleHunkBase(seg.conflictIndex)"
                  >
                    {{ expandedBaseHunks[seg.conflictIndex] ? "收起祖先" : "共同祖先" }}
                  </NButton>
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
                  <template v-if="aiAssistEnabled">
                    <NButton
                      size="tiny"
                      quaternary
                      :disabled="busy"
                      :loading="hunkAi[seg.conflictIndex]?.loadingSuggest"
                      @click="runSuggest(seg.conflictIndex)"
                    >
                      AI 建议
                    </NButton>
                    <NButton
                      size="tiny"
                      quaternary
                      :disabled="busy"
                      :loading="hunkAi[seg.conflictIndex]?.loadingDraft"
                      @click="runDraft(seg.conflictIndex)"
                    >
                      生成草案
                    </NButton>
                  </template>
                </div>
                <div
                  v-if="expandedBaseHunks[seg.conflictIndex] && hunkBaseText(seg)"
                  class="hunk-base"
                >
                  <div class="hunk-side-label">本块祖先</div>
                  <div
                    v-for="(line, i) in linesOf(hunkBaseText(seg))"
                    :key="`hb-${si}-${i}`"
                    class="line"
                  >
                    {{ line || "\u00a0" }}
                  </div>
                </div>
                <div
                  v-if="hunkAi[seg.conflictIndex]?.suggestion || hunkAi[seg.conflictIndex]?.suggestError"
                  class="ai-card"
                >
                  <p v-if="hunkAi[seg.conflictIndex]?.suggestError" class="ai-err">
                    {{ hunkAi[seg.conflictIndex]?.suggestError }}
                  </p>
                  <template v-else-if="hunkAi[seg.conflictIndex]?.suggestion">
                    <p class="ai-reason">{{ hunkAi[seg.conflictIndex]?.suggestion?.reason }}</p>
                    <NButton
                      v-if="suggestionActionLabel(hunkAi[seg.conflictIndex]?.suggestion?.action ?? '')"
                      size="tiny"
                      secondary
                      :disabled="busy"
                      @click="applySuggestion(seg.conflictIndex)"
                    >
                      {{ suggestionActionLabel(hunkAi[seg.conflictIndex]?.suggestion?.action ?? "") }}
                    </NButton>
                    <span v-else class="ai-manual">建议手改</span>
                  </template>
                </div>
                <p v-if="hunkAi[seg.conflictIndex]?.draftError" class="ai-err ai-err-pad">
                  {{ hunkAi[seg.conflictIndex]?.draftError }}
                </p>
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
          <header class="col-head right-head">
            <span>{{ layout.right.label }}</span>
            <span class="stage-tag">{{ layout.right.gitSide }}</span>
          </header>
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

    <aside v-if="explainOpen" class="explain-drawer">
      <div class="explain-head">
        <strong>冲突说明</strong>
        <NButton size="tiny" quaternary @click="explainOpen = false">关闭</NButton>
      </div>
      <div class="explain-body">
        <NSpin :show="explainLoading">
          <p v-if="explainError" class="ai-err">{{ explainError }}</p>
          <template v-else-if="explainResult">
            <div class="explain-block">
              <div class="explain-label">当前侧 · {{ layout.left.shortLabel }}</div>
              <p>{{ explainResult.currentSide || "—" }}</p>
            </div>
            <div class="explain-block">
              <div class="explain-label">基线侧 · {{ layout.right.shortLabel }}</div>
              <p>{{ explainResult.baselineSide || "—" }}</p>
            </div>
            <div v-if="explainResult.focusPoints.length" class="explain-block">
              <div class="explain-label">关注点</div>
              <ul>
                <li v-for="(p, i) in explainResult.focusPoints" :key="i">{{ p }}</li>
              </ul>
            </div>
          </template>
          <p v-else-if="!explainLoading" class="ai-muted">点击「解释冲突」生成说明</p>
        </NSpin>
        <button type="button" class="ai-settings-link" @click="openAiSettings">
          打开 AI 设置
        </button>
      </div>
    </aside>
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

.review-banner {
  flex-shrink: 0;
  padding: 7px 12px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--accent-deep);
  background: color-mix(in srgb, var(--accent-soft) 75%, var(--bg-panel));
  border-bottom: 1px solid var(--border);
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

.body :deep(.n-spin-container),
.body :deep(.n-spin-content) {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.tri {
  flex: 1;
  height: 100%;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr) minmax(0, 1fr);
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

.stage-tag {
  font-weight: 500;
  font-size: 10px;
  color: var(--text-faint);
  text-transform: lowercase;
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
  background: var(--bg-editor);
}

.left-col .code {
  background: color-mix(in srgb, var(--diff-add-bg) 40%, var(--bg-editor));
}

.right-col .code {
  background: color-mix(in srgb, var(--diff-del-bg) 40%, var(--bg-editor));
}

.mid-code {
  background: var(--bg-editor);
}

.line {
  white-space: pre;
  min-height: 1.55em;
  width: max-content;
  min-width: 100%;
}

.hunk {
  margin: 8px 0;
  border: 1px solid var(--border);
  border-radius: 4px;
  overflow: hidden;
  background: var(--bg-panel);
}

.hunk.active {
  border-color: color-mix(in srgb, var(--warn) 55%, var(--border));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--warn) 35%, transparent);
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

.hunk-base {
  padding: 6px 8px;
  max-height: 160px;
  overflow: auto;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--text-faint) 14%, var(--bg-panel));
  font-size: 11.5px;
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
  background: var(--bg-input);
  outline: none;
}

.draft-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--accent-soft) 70%, var(--bg-panel));
  flex-shrink: 0;
}

.draft-pill {
  font-size: 11px;
  font-weight: 650;
  color: var(--accent-deep);
  background: var(--accent-soft);
  padding: 2px 8px;
  border-radius: 4px;
}

.draft-meta {
  font-size: 12px;
  color: var(--text-dim);
  flex: 1;
}

.draft-actions {
  display: flex;
  gap: 6px;
}

.ai-card {
  padding: 8px 10px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-muted);
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: flex-start;
}

.ai-reason {
  margin: 0;
  font-size: 12px;
  color: var(--text);
  line-height: 1.45;
}

.ai-manual {
  font-size: 12px;
  color: var(--text-dim);
}

.ai-err {
  margin: 0;
  font-size: 12px;
  color: var(--warn);
  line-height: 1.4;
}

.ai-err-pad {
  padding: 6px 10px;
}

.ai-muted {
  margin: 0;
  font-size: 12px;
  color: var(--text-faint);
}

.explain-drawer {
  flex-shrink: 0;
  max-height: 38%;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--border);
  background: var(--bg-panel);
}

.explain-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  font-size: 13px;
}

.explain-body {
  padding: 10px 12px 12px;
  overflow: auto;
  min-height: 72px;
}

.explain-block {
  margin-bottom: 10px;
}

.explain-block p {
  margin: 0;
  font-size: 13px;
  line-height: 1.45;
  color: var(--text);
}

.explain-block ul {
  margin: 0;
  padding-left: 1.15em;
  font-size: 13px;
  line-height: 1.45;
  color: var(--text);
}

.explain-label {
  font-size: 11px;
  font-weight: 650;
  color: var(--text-faint);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin-bottom: 4px;
}

.ai-settings-link {
  margin-top: 8px;
  border: none;
  background: none;
  padding: 0;
  font-size: 12px;
  color: var(--accent-deep);
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
}
</style>
