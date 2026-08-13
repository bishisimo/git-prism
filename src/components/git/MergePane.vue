<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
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
  WorktreeFileFingerprint,
} from "../../types";
import { useAutoRefreshOnFocus } from "../../composables/useAutoRefreshOnFocus";
import {
  fileStaleMessage,
  fingerprintOf,
  fingerprintsEqual,
  isFileStaleError,
} from "../../utils/worktreeFile";
import {
  annotateSideLines,
  conflictLineCount,
  conflictMergeLayout,
  countConflictHunks,
  countConflictParts,
  midPartsToText,
  parseConflictSegments,
  renumberConflictParts,
  segmentsToMidParts,
  type GitConflictSide,
  type MidPart,
  type ResolveProvenance,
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
/** 中栏分段（含会话内出处）；与 resultDraft 在非编辑态同步。 */
const midParts = ref<MidPart[]>([]);
const editMode = ref(false);
const dirty = ref(false);
/** 工作区文件指纹；条件写与外部变更检测共用。 */
const worktreeFp = ref<WorktreeFileFingerprint | null>(null);
const externalStale = ref(false);
/** 冲突块内展开的局部共同祖先预览。 */
const expandedBaseHunks = ref<Record<number, boolean>>({});
/** AI 建议 reason 展开。 */
const expandedAiReason = ref<Record<number, boolean>>({});
/** 未解决冲突导航序号（0-based）。 */
const activeConflictIndex = ref(0);
/** 视口回顾焦点：采用后停在该块，可与未解决导航分离。 */
const reviewFocusId = ref<string | null>(null);
const draftPreviewOpen = ref(false);

const leftScroll = ref<HTMLElement | null>(null);
const midScroll = ref<HTMLElement | null>(null);
const rightScroll = ref<HTMLElement | null>(null);

/**
 * 三栏联动：只认当前手势的主导栏；导航程序化滚动用 nav 锁，避免互顶。
 */
let scrollLeader: "left" | "mid" | "right" | "nav" | null = null;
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

/** 当前工作区结果文本（编辑态用 textarea，否则由 midParts 合成）。 */
const workingText = computed(() =>
  editMode.value ? resultDraft.value : midPartsToText(midParts.value),
);

/** 自动检查：文本里是否仍有 <<<<<<< 冲突标记。 */
const conflictMarkerCount = computed(() => countConflictHunks(workingText.value));

/** 导航用：未解决冲突块数（以文本冲突标记为准）。 */
const remaining = computed(() => conflictMarkerCount.value);

/** 仓库侧是否已 git add（列表里不再标 conflicted）。 */
const fileResolved = computed(() => {
  if (!props.file) return false;
  const entry = store.changeSession?.files.find((f) => f.path === props.file);
  if (entry) return !entry.conflicted;
  return false;
});

/**
 * 可点「标记已解决」：无冲突标记，且尚未在仓库中标记。
 * 与是否点过「用当前/基线」无关——手改清掉标记后同样可点。
 */
const canMarkResolved = computed(
  () =>
    !!props.file &&
    !fileResolved.value &&
    conflictMarkerCount.value === 0 &&
    !busy.value,
);

const leftAnnotated = computed(() =>
  annotateSideLines(leftText.value, midParts.value, layout.value.left.gitSide),
);

const rightAnnotated = computed(() =>
  annotateSideLines(rightText.value, midParts.value, layout.value.right.gitSide),
);

function provenanceLabel(source: ResolveProvenance): string {
  if (source === "left") return layout.value.left.shortLabel;
  if (source === "right") return layout.value.right.shortLabel;
  if (source === "both") return "两侧";
  if (source === "ai") return "AI";
  return "手改";
}

function syncDraftFromParts() {
  resultDraft.value = midPartsToText(midParts.value);
}

function rebuildPartsFromDraft(text: string) {
  midParts.value = segmentsToMidParts(parseConflictSegments(text));
}

function sideText(side: GitConflictSide, ours: string, theirs: string) {
  return side === "ours" ? ours : theirs;
}

function hunkSummary(seg: Extract<MidPart, { kind: "conflict" }>): string {
  const leftN = conflictLineCount(
    sideText(layout.value.left.gitSide, seg.ours, seg.theirs),
  );
  const rightN = conflictLineCount(
    sideText(layout.value.right.gitSide, seg.ours, seg.theirs),
  );
  return `${layout.value.left.shortLabel} ${leftN} 行 · ${layout.value.right.shortLabel} ${rightN} 行`;
}

/** AI 建议映射到采用按钮；null 表示尚无建议。 */
function suggestWhich(
  index: number,
): "left" | "right" | "both" | "manual" | null {
  const action = hunkAi.value[index]?.suggestion?.action;
  if (action === "take_current") return "left";
  if (action === "take_baseline") return "right";
  if (action === "take_both") return "both";
  if (action === "manual") return "manual";
  return null;
}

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

function conflictHunkTexts(index: number): { current: string; baseline: string } {
  const part = midParts.value.find(
    (p) => p.kind === "conflict" && p.conflictIndex === index,
  );
  if (!part || part.kind !== "conflict") return { current: "", baseline: "" };
  return {
    current: sideText(layout.value.left.gitSide, part.ours, part.theirs),
    baseline: sideText(layout.value.right.gitSide, part.ours, part.theirs),
  };
}

async function runSuggest(index: number) {
  if (!props.file || !aiAssistEnabled.value || busy.value) return;
  const ctx = buildAiCtx(props.file);
  if (!ctx) return;
  const { current: currentHunk, baseline: baselineHunk } = conflictHunkTexts(index);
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
  const { current: currentHunk, baseline: baselineHunk } = conflictHunkTexts(index);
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
    draftPreviewOpen.value = false;
    patchHunkAi(index, { loadingDraft: false, draft: text });
  } catch (e) {
    patchHunkAi(index, {
      loadingDraft: false,
      draftError: String(e),
    });
  }
}

/** 将未解决冲突块改为已采用壳，返回块 id；失败返回 null。 */
function resolvePartAt(
  index: number,
  replacement: string,
  source: ResolveProvenance,
  bothRight?: string,
): string | null {
  const parts = [...midParts.value];
  const pi = parts.findIndex(
    (p) => p.kind === "conflict" && p.conflictIndex === index,
  );
  if (pi < 0) return null;
  const conflict = parts[pi];
  if (conflict.kind !== "conflict") return null;
  let text = replacement;
  if (source === "both" && bothRight != null) {
    text = [replacement, bothRight].filter((s) => s.length).join("\n");
  }
  parts[pi] = {
    kind: "resolved",
    id: conflict.id,
    text,
    source,
    ours: conflict.ours,
    theirs: conflict.theirs,
    base: conflict.base,
  };
  midParts.value = renumberConflictParts(parts);
  syncDraftFromParts();
  return conflict.id;
}

/** 撤销已采用，恢复为冲突块。 */
function undoResolved(id: string) {
  const parts = [...midParts.value];
  const pi = parts.findIndex((p) => p.kind === "resolved" && p.id === id);
  if (pi < 0) return;
  const r = parts[pi];
  if (r.kind !== "resolved") return;
  parts[pi] = {
    kind: "conflict",
    id: r.id,
    conflictIndex: 0,
    ours: r.ours,
    theirs: r.theirs,
    base: r.base,
  };
  midParts.value = renumberConflictParts(parts);
  syncDraftFromParts();
  const restored = midParts.value.find((p) => p.kind === "conflict" && p.id === id);
  const idx = restored && restored.kind === "conflict" ? restored.conflictIndex : 0;
  void applyDraft(resultDraft.value, "已撤销采用", {
    stayOnBlockId: id,
    conflictIndex: idx,
  });
}

/** 在已采用壳上改用另一侧（仍不 git add）。 */
function switchResolved(id: string, which: "left" | "right") {
  const parts = [...midParts.value];
  const pi = parts.findIndex((p) => p.kind === "resolved" && p.id === id);
  if (pi < 0) return;
  const r = parts[pi];
  if (r.kind !== "resolved") return;
  const gitSide =
    which === "left" ? layout.value.left.gitSide : layout.value.right.gitSide;
  const text = sideText(gitSide, r.ours, r.theirs);
  parts[pi] = { ...r, text, source: which };
  midParts.value = parts;
  syncDraftFromParts();
  const label =
    which === "left"
      ? `已改用${layout.value.left.shortLabel}`
      : `已改用${layout.value.right.shortLabel}`;
  void applyDraft(resultDraft.value, label, { stayOnBlockId: id });
}

function adoptPendingDraft() {
  const d = pendingDraft.value;
  if (!d) return;
  const from = d.index;
  const id = resolvePartAt(from, d.text, "ai");
  pendingDraft.value = null;
  draftPreviewOpen.value = false;
  void applyDraft(resultDraft.value, "已采用草案", {
    stayOnBlockId: id ?? undefined,
  });
}

function dismissPendingDraft() {
  pendingDraft.value = null;
  draftPreviewOpen.value = false;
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
  if (externalStale.value) {
    throw new Error("文件已被外部修改，请重新加载后再保存");
  }
  const expected = worktreeFp.value;
  if (!expected) {
    throw new Error("无法校验文件版本，请重新加载后再保存");
  }
  const nextFp = await api.writeWorktreeFile(project.path, props.file, content, {
    stage,
    expected,
  });
  worktreeFp.value = nextFp;
  resultDraft.value = content;
  dirty.value = false;
  externalStale.value = false;
}

async function checkWorktreeFreshness() {
  const project = store.activeProject;
  const file = props.file;
  const known = worktreeFp.value;
  if (!project || !file || !known || busy.value || loading.value) return;
  try {
    const live = await api.statWorktreeFile(project.path, file);
    if (fingerprintsEqual(known, live)) return;
    if (dirty.value) {
      externalStale.value = true;
      return;
    }
    const wasEdit = editMode.value;
    await load();
    if (wasEdit) editMode.value = true;
  } catch {
    // 删除等异常留给保存/加载报错
  }
}

useAutoRefreshOnFocus(checkWorktreeFreshness, {
  enabled: () => !!props.file && !!worktreeFp.value,
});

let mergeFreshTimer: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
  mergeFreshTimer = setInterval(() => {
    void checkWorktreeFreshness();
  }, 2000);
});
onUnmounted(() => {
  if (mergeFreshTimer) clearInterval(mergeFreshTimer);
  mergeFreshTimer = null;
});

async function reloadWorktreeDiscardingLocal() {
  if (dirty.value && !window.confirm("有未保存的修改，确定丢弃并重新加载？")) {
    return;
  }
  dirty.value = false;
  editMode.value = false;
  externalStale.value = false;
  await load();
}

/**
 * 写入合并结果内容（采用某一侧 / 草案），绝不 git add。
 * 默认停在刚改块，不滚到下一冲突、不刷新列表（避免跳顶）。
 */
async function applyDraft(
  next: string,
  note: string,
  opts?: {
    stayOnBlockId?: string;
    conflictIndex?: number;
    refreshList?: boolean;
  },
) {
  if (!props.file || busy.value) return;
  busy.value = true;
  try {
    await persist(next, false);
    message.success(note);
    if (opts?.conflictIndex != null) {
      activeConflictIndex.value = opts.conflictIndex;
    } else if (remaining.value > 0) {
      activeConflictIndex.value = Math.min(
        activeConflictIndex.value,
        remaining.value - 1,
      );
    }
    if (opts?.stayOnBlockId) {
      reviewFocusId.value = opts.stayOnBlockId;
      await nextTick();
      scrollToBlock(opts.stayOnBlockId);
    }
    if (opts?.refreshList) emit("resolved");
  } catch (e) {
    if (isFileStaleError(e)) {
      externalStale.value = true;
      message.error(fileStaleMessage(e));
    } else {
      message.error(String(e));
    }
  } finally {
    busy.value = false;
  }
}

function acceptHunk(index: number, which: "left" | "right" | "both") {
  const leftSide = layout.value.left.gitSide;
  const part = midParts.value.find(
    (p) => p.kind === "conflict" && p.conflictIndex === index,
  );
  if (!part || part.kind !== "conflict") return;

  let id: string | null = null;
  if (which === "both") {
    const a = sideText(leftSide, part.ours, part.theirs);
    const b = sideText(
      leftSide === "ours" ? "theirs" : "ours",
      part.ours,
      part.theirs,
    );
    id = resolvePartAt(index, a, "both", b);
  } else {
    const gitSide: GitConflictSide =
      which === "left" ? leftSide : layout.value.right.gitSide;
    const replacement = sideText(gitSide, part.ours, part.theirs);
    id = resolvePartAt(index, replacement, which);
  }
  const label =
    which === "left"
      ? `已采用${layout.value.left.shortLabel}`
      : which === "right"
        ? `已采用${layout.value.right.shortLabel}`
        : "已保留两侧";
  void applyDraft(resultDraft.value, label, {
    stayOnBlockId: id ?? undefined,
  });
}

function acceptAll(which: "left" | "right") {
  const gitSide =
    which === "left" ? layout.value.left.gitSide : layout.value.right.gitSide;
  const source: ResolveProvenance = which;
  let firstId: string | null = null;
  const parts = midParts.value.map((p) => {
    if (p.kind !== "conflict") return p;
    const body = sideText(gitSide, p.ours, p.theirs);
    if (!firstId) firstId = p.id;
    return {
      kind: "resolved" as const,
      id: p.id,
      text: body,
      source,
      ours: p.ours,
      theirs: p.theirs,
      base: p.base,
    };
  });
  midParts.value = renumberConflictParts(parts);
  syncDraftFromParts();
  const label =
    which === "left" ? layout.value.left.adoptLabel : layout.value.right.adoptLabel;
  void applyDraft(resultDraft.value, label, {
    stayOnBlockId: firstId ?? undefined,
    refreshList: true,
  });
}

async function saveManual() {
  if (!props.file || busy.value) return;
  busy.value = true;
  try {
    // 手改只落盘，不 git add
    await persist(resultDraft.value, false);
    rebuildPartsFromDraft(resultDraft.value);
    const left = countConflictHunks(resultDraft.value);
    message.success(
      left === 0
        ? "已保存结果 · 无冲突标记，可标记已解决"
        : `已保存结果 · 仍有 ${left} 处冲突标记，无法标记已解决`,
    );
    editMode.value = false;
  } catch (e) {
    if (isFileStaleError(e)) {
      externalStale.value = true;
      message.error(fileStaleMessage(e));
    } else {
      message.error(String(e));
    }
  } finally {
    busy.value = false;
  }
}

/** 唯一确认出口：检查无冲突标记后 git add。 */
async function markResolved() {
  const project = store.activeProject;
  if (!project || !props.file || busy.value) return;
  if (editMode.value) {
    message.warning("请先保存或退出编辑，再标记已解决");
    return;
  }
  if (externalStale.value) {
    message.warning("文件已被外部修改，请重新加载后再标记已解决");
    return;
  }
  const markers = countConflictHunks(workingText.value);
  if (markers > 0) {
    message.warning(`仍有 ${markers} 处冲突标记，无法标记已解决`);
    return;
  }
  if (fileResolved.value) {
    message.info("该文件已标记解决");
    return;
  }
  busy.value = true;
  try {
    await persist(workingText.value, true);
    const path = props.file;
    const staged = store.changeSession?.selectedStaged ?? null;
    await loadWorkingTreeSession(store);
    await store.refreshActiveProject();
    store.selectChangeFile(path, staged);
    if (store.changeBrowserMode !== "focus") {
      store.setChangeBrowserMode("focus");
    }
    message.success("已标记解决 · 可继续 review，然后在底栏继续操作");
    emit("resolved");
  } catch (e) {
    if (isFileStaleError(e)) {
      externalStale.value = true;
      message.error(fileStaleMessage(e));
    } else {
      message.error(String(e));
    }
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
    midParts.value = [];
    loading.value = false;
    dirty.value = false;
    activeConflictIndex.value = 0;
    return;
  }
  loading.value = true;
  const path = project.path;
  const file = props.file;
  try {
    const [stages, worktreeRes] = await Promise.all([
      api.readConflictStages(path, file),
      api.readFile(path, file).catch(() => null),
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
      externalStale.value = false;
    }
    // 标记解决后 index stage 会清空；同一文件保留左右侧，便于继续 review
    if (ours || theirs || base || fileChanged) {
      leftText.value =
        sideText(lay.left.gitSide, ours, theirs) || `（无 ${lay.left.label}）`;
      rightText.value =
        sideText(lay.right.gitSide, ours, theirs) || `（无 ${lay.right.label}）`;
    }
    if (worktreeRes) {
      worktreeFp.value = fingerprintOf(worktreeRes);
      if (!dirty.value) {
        resultDraft.value = worktreeRes.content;
        rebuildPartsFromDraft(resultDraft.value);
        externalStale.value = false;
      }
    } else if (!dirty.value) {
      worktreeFp.value = null;
      resultDraft.value = "";
      rebuildPartsFromDraft("");
    }
    await nextTick();
    if (countConflictParts(midParts.value) > 0 && fileChanged) {
      const n = countConflictParts(midParts.value);
      activeConflictIndex.value = 0;
      const first = midParts.value.find((p) => p.kind === "conflict");
      if (first && first.kind === "conflict") {
        reviewFocusId.value = first.id;
        scrollToBlock(first.id);
      } else {
        activeConflictIndex.value = Math.min(activeConflictIndex.value, n - 1);
      }
    }
  } catch (e) {
    const err = String(e);
    if (!leftText.value) leftText.value = err;
    if (!rightText.value) rightText.value = err;
    if (!dirty.value) {
      resultDraft.value = err;
      rebuildPartsFromDraft(err);
      worktreeFp.value = null;
    }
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
    expandedAiReason.value = {};
    draftPreviewOpen.value = false;
    activeConflictIndex.value = 0;
    reviewFocusId.value = null;
    midParts.value = [];
    void load();
  },
  { immediate: true },
);

function onScroll(source: "left" | "mid" | "right", ev: Event) {
  if (scrollLeader === "nav") return;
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

/** 三栏滚到指定块（未解决或已采用），并设为回顾焦点。 */
function scrollToBlock(blockId: string) {
  reviewFocusId.value = blockId;
  const conflict = midParts.value.find(
    (p) => p.kind === "conflict" && p.id === blockId,
  );
  if (conflict && conflict.kind === "conflict") {
    activeConflictIndex.value = conflict.conflictIndex;
  }
  scrollLeader = "nav";
  if (scrollLeaderTimer) clearTimeout(scrollLeaderTimer);
  const midEl = midScroll.value?.querySelector(
    `[data-block="${blockId}"]`,
  ) as HTMLElement | null;
  const leftEl = leftScroll.value?.querySelector(
    `[data-side-block="${blockId}"]`,
  ) as HTMLElement | null;
  const rightEl = rightScroll.value?.querySelector(
    `[data-side-block="${blockId}"]`,
  ) as HTMLElement | null;
  midEl?.scrollIntoView({ block: "center", behavior: "smooth" });
  leftEl?.scrollIntoView({ block: "center", behavior: "smooth" });
  rightEl?.scrollIntoView({ block: "center", behavior: "smooth" });
  scrollLeaderTimer = setTimeout(() => {
    scrollLeader = null;
    scrollLeaderTimer = null;
  }, 280);
}

function scrollToConflict(index: number) {
  const n = remaining.value;
  if (n <= 0) return;
  const i = Math.max(0, Math.min(index, n - 1));
  const part = midParts.value.find(
    (p) => p.kind === "conflict" && p.conflictIndex === i,
  );
  if (!part || part.kind !== "conflict") return;
  scrollToBlock(part.id);
}

function focusConflict(index: number) {
  activeConflictIndex.value = index;
  const part = midParts.value.find(
    (p) => p.kind === "conflict" && p.conflictIndex === index,
  );
  if (part && part.kind === "conflict") reviewFocusId.value = part.id;
}

function focusResolved(id: string) {
  reviewFocusId.value = id;
}

/** 上一 / 下一未解决冲突；供工具栏与 ChangeBrowser 快捷键 n/p。 */
function goConflict(delta: number) {
  const n = remaining.value;
  if (n <= 0) return;
  const next = (activeConflictIndex.value + delta + n) % n;
  scrollToConflict(next);
}

async function focusEdit() {
  syncDraftFromParts();
  editMode.value = true;
  await nextTick();
}

function toggleAiReason(index: number) {
  expandedAiReason.value = {
    ...expandedAiReason.value,
    [index]: !expandedAiReason.value[index],
  };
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

    <div v-if="externalStale" class="stale-banner">
      <span>磁盘上的文件已被外部修改。写入已禁用，避免覆盖。</span>
      <NButton size="tiny" type="warning" secondary @click="reloadWorktreeDiscardingLocal">
        重新加载
      </NButton>
    </div>

    <div class="actions">
      <div class="actions-left">
        <NButton
          size="tiny"
          secondary
          :loading="busy"
          :disabled="!file || remaining === 0 || externalStale"
          @click="acceptAll('left')"
        >
          {{ layout.left.adoptLabel }}
        </NButton>
        <NButton
          size="tiny"
          secondary
          :loading="busy"
          :disabled="!file || remaining === 0 || externalStale"
          @click="acceptAll('right')"
        >
          {{ layout.right.adoptLabel }}
        </NButton>
        <NButton
          size="tiny"
          quaternary
          :disabled="!file || externalStale"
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
          :class="{ done: fileResolved || conflictMarkerCount === 0 }"
        >
          {{
            fileResolved
              ? "已标记解决"
              : conflictMarkerCount === 0
                ? "无冲突标记"
                : `冲突标记 ${conflictMarkerCount}`
          }}
        </span>
        <NButton
          v-if="editMode || dirty"
          size="tiny"
          secondary
          :loading="busy"
          :disabled="!file || externalStale"
          @click="saveManual"
        >
          保存结果
        </NButton>
        <NButton
          size="tiny"
          type="primary"
          :loading="busy"
          :disabled="!canMarkResolved || editMode || externalStale"
          :title="
            externalStale
              ? '文件已被外部修改，请重新加载'
              : fileResolved
                ? '已标记解决'
                : conflictMarkerCount > 0
                  ? `仍有 ${conflictMarkerCount} 处冲突标记`
                  : editMode
                    ? '请先保存或退出编辑'
                    : '将当前结果 git add，标记为已解决'
          "
          @click="markResolved"
        >
          {{ fileResolved ? "已标记解决" : "标记已解决" }}
        </NButton>
      </div>
    </div>

    <div
      v-if="!!file && (conflictMarkerCount === 0 || fileResolved)"
      class="review-banner"
    >
      {{
        fileResolved
          ? "已标记解决。可继续对照左右侧；然后在底栏继续操作。"
          : "无冲突标记。刚采用的段落仍保留在中栏，可撤销或改用另一侧；确认后请点「标记已解决」。"
      }}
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
            class="code side-code"
            @scroll="onScroll('left', $event)"
          >
            <div
              v-for="(line, i) in leftAnnotated"
              :key="`l-${i}`"
              class="line"
              :class="{
                'conflict-line': line.state === 'open',
                'conflict-line-accepted': line.state === 'accepted',
                'conflict-line-active':
                  line.blockId != null && line.blockId === reviewFocusId,
              }"
              :data-side-block="line.blockStart ? line.blockId : undefined"
            >
              {{ line.text || "\u00a0" }}
            </div>
          </div>
        </section>

        <section class="col mid-col">
          <header class="col-head mid-head">
            {{ layout.resultLabel }}
            <span class="mid-hint">结果 · 按块采用 · 左右对照</span>
          </header>

          <div v-if="pendingDraft" class="draft-banner">
            <span class="draft-pill">草案 · 未采用</span>
            <span class="draft-meta">冲突 #{{ pendingDraft.index + 1 }}</span>
            <NButton
              size="tiny"
              quaternary
              @click="draftPreviewOpen = !draftPreviewOpen"
            >
              {{ draftPreviewOpen ? "收起预览" : "预览" }}
            </NButton>
            <div class="draft-actions">
              <NButton size="tiny" type="primary" :disabled="busy" @click="adoptPendingDraft">
                采用草案
              </NButton>
              <NButton size="tiny" quaternary :disabled="busy" @click="dismissPendingDraft">
                丢弃
              </NButton>
            </div>
            <pre v-if="draftPreviewOpen" class="draft-preview">{{ pendingDraft.text }}</pre>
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
            <template v-for="(seg, si) in midParts" :key="`s-${si}`">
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
                v-else-if="seg.kind === 'resolved'"
                class="hunk resolved-hunk"
                :class="{ active: seg.id === reviewFocusId }"
                :data-block="seg.id"
                @click="focusResolved(seg.id)"
              >
                <div class="hunk-bar resolved-bar">
                  <span class="hunk-title">已采用 · {{ provenanceLabel(seg.source) }}</span>
                  <NButton
                    size="tiny"
                    quaternary
                    :disabled="busy"
                    @click.stop="undoResolved(seg.id)"
                  >
                    撤销
                  </NButton>
                  <NButton
                    size="tiny"
                    :secondary="seg.source !== 'left'"
                    :type="seg.source === 'left' ? 'primary' : 'default'"
                    :disabled="busy || seg.source === 'left'"
                    @click.stop="switchResolved(seg.id, 'left')"
                  >
                    改用{{ layout.left.shortLabel }}
                  </NButton>
                  <NButton
                    size="tiny"
                    :secondary="seg.source !== 'right'"
                    :type="seg.source === 'right' ? 'primary' : 'default'"
                    :disabled="busy || seg.source === 'right'"
                    @click.stop="switchResolved(seg.id, 'right')"
                  >
                    改用{{ layout.right.shortLabel }}
                  </NButton>
                </div>
                <div
                  v-for="(line, i) in linesOf(seg.text)"
                  :key="`rv-${si}-${i}`"
                  class="line resolved-line"
                  :class="`from-${seg.source}`"
                >
                  {{ line || "\u00a0" }}
                </div>
              </div>
              <div
                v-else
                class="hunk"
                :class="{
                  active:
                    seg.id === reviewFocusId ||
                    seg.conflictIndex === activeConflictIndex,
                }"
                :data-block="seg.id"
                :data-conflict="seg.conflictIndex"
                @click="focusConflict(seg.conflictIndex)"
              >
                <div class="hunk-bar">
                  <span class="hunk-title">冲突 #{{ seg.conflictIndex + 1 }}</span>
                  <span class="hunk-summary">{{ hunkSummary(seg) }}</span>
                  <NButton
                    size="tiny"
                    quaternary
                    :disabled="!hunkBaseText(seg)"
                    :title="hunkBaseText(seg) ? '展开本块共同祖先' : '无共同祖先'"
                    @click="toggleHunkBase(seg.conflictIndex)"
                  >
                    {{ expandedBaseHunks[seg.conflictIndex] ? "收起祖先" : "共同祖先" }}
                  </NButton>
                  <NButton
                    size="tiny"
                    :type="suggestWhich(seg.conflictIndex) === 'left' ? 'primary' : 'default'"
                    :secondary="suggestWhich(seg.conflictIndex) !== 'left'"
                    :disabled="busy"
                    @click="acceptHunk(seg.conflictIndex, 'left')"
                  >
                    用{{ layout.left.shortLabel }}
                  </NButton>
                  <NButton
                    size="tiny"
                    :type="suggestWhich(seg.conflictIndex) === 'right' ? 'primary' : 'default'"
                    :secondary="suggestWhich(seg.conflictIndex) !== 'right'"
                    :disabled="busy"
                    @click="acceptHunk(seg.conflictIndex, 'right')"
                  >
                    用{{ layout.right.shortLabel }}
                  </NButton>
                  <NButton
                    size="tiny"
                    :type="suggestWhich(seg.conflictIndex) === 'both' ? 'primary' : 'default'"
                    :quaternary="suggestWhich(seg.conflictIndex) !== 'both'"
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
                  v-if="suggestWhich(seg.conflictIndex) === 'manual'"
                  class="ai-hint"
                >
                  建议手改此块
                </div>
                <button
                  v-if="hunkAi[seg.conflictIndex]?.suggestion?.reason"
                  type="button"
                  class="ai-reason-line"
                  :class="{ open: expandedAiReason[seg.conflictIndex] }"
                  @click="toggleAiReason(seg.conflictIndex)"
                >
                  {{ hunkAi[seg.conflictIndex]?.suggestion?.reason }}
                </button>
                <p v-if="hunkAi[seg.conflictIndex]?.suggestError" class="ai-err ai-err-pad">
                  {{ hunkAi[seg.conflictIndex]?.suggestError }}
                </p>
                <p v-if="hunkAi[seg.conflictIndex]?.draftError" class="ai-err ai-err-pad">
                  {{ hunkAi[seg.conflictIndex]?.draftError }}
                </p>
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
            class="code side-code"
            @scroll="onScroll('right', $event)"
          >
            <div
              v-for="(line, i) in rightAnnotated"
              :key="`r-${i}`"
              class="line"
              :class="{
                'conflict-line': line.state === 'open',
                'conflict-line-accepted': line.state === 'accepted',
                'conflict-line-active':
                  line.blockId != null && line.blockId === reviewFocusId,
              }"
              :data-side-block="line.blockStart ? line.blockId : undefined"
            >
              {{ line.text || "\u00a0" }}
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

.stale-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
  padding: 7px 12px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--warn);
  background: var(--warn-soft);
  border-bottom: 1px solid var(--border);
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

.side-code {
  background: var(--bg-editor);
}

.mid-code {
  background: var(--bg-editor);
}

.line {
  white-space: pre;
  min-height: 1.55em;
  width: max-content;
  min-width: 100%;
  box-sizing: border-box;
}

/* 冲突区间：底色标身份；已采用略淡；当前回顾块用左侧色条。 */
.left-col .conflict-line {
  background: color-mix(in srgb, var(--diff-add-bg) 70%, transparent);
}

.right-col .conflict-line {
  background: color-mix(in srgb, var(--diff-del-bg) 70%, transparent);
}

.left-col .conflict-line-accepted {
  background: color-mix(in srgb, var(--diff-add-bg) 40%, transparent);
}

.right-col .conflict-line-accepted {
  background: color-mix(in srgb, var(--diff-del-bg) 40%, transparent);
}

.conflict-line-active {
  box-shadow: inset 3px 0 0 color-mix(in srgb, var(--warn) 80%, transparent);
}

.left-col .conflict-line-active {
  background: color-mix(in srgb, var(--diff-add-bg) 88%, transparent);
}

.right-col .conflict-line-active {
  background: color-mix(in srgb, var(--diff-del-bg) 88%, transparent);
}

.resolved-line.from-left {
  background: color-mix(in srgb, var(--diff-add-bg) 55%, transparent);
}

.resolved-line.from-right {
  background: color-mix(in srgb, var(--diff-del-bg) 55%, transparent);
}

.resolved-line.from-both {
  background: color-mix(in srgb, var(--warn-soft) 80%, transparent);
}

.resolved-line.from-ai {
  background: color-mix(in srgb, var(--accent-soft) 85%, transparent);
}

.resolved-line.from-manual {
  background: color-mix(in srgb, var(--text-faint) 12%, transparent);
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
  box-shadow:
    inset 3px 0 0 color-mix(in srgb, var(--warn) 80%, transparent),
    inset 0 0 0 1px color-mix(in srgb, var(--warn) 28%, transparent);
}

.hunk-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 6px 8px;
  background: var(--warn-soft);
}

.resolved-bar {
  background: color-mix(in srgb, var(--accent-soft) 55%, var(--bg-panel));
}

.resolved-hunk .hunk-title {
  color: var(--accent-deep, var(--accent));
}

.hunk-title {
  font-size: 11px;
  font-weight: 650;
  color: var(--warn);
  margin-right: 2px;
}

.hunk-summary {
  font-size: 11px;
  color: var(--text-dim);
  margin-right: 4px;
}

.hunk-base {
  padding: 6px 8px;
  max-height: 160px;
  overflow: auto;
  border-top: 1px solid var(--border);
  background: color-mix(in srgb, var(--text-faint) 14%, var(--bg-panel));
  font-size: 11.5px;
}

.hunk-side-label {
  font-size: 10px;
  font-weight: 650;
  color: var(--text-dim);
  margin-bottom: 4px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.ai-hint {
  padding: 2px 8px 6px;
  font-size: 11px;
  color: var(--text-dim);
}

.ai-reason-line {
  display: block;
  width: 100%;
  border: none;
  border-top: 1px solid var(--border);
  background: var(--bg-muted);
  padding: 4px 8px 6px;
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--text-dim);
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ai-reason-line.open {
  white-space: normal;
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

.draft-preview {
  flex-basis: 100%;
  margin: 0;
  max-height: 140px;
  overflow: auto;
  padding: 8px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: var(--bg-editor);
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.45;
  white-space: pre;
  color: var(--text);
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
