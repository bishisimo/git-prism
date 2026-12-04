<script setup lang="ts">
import ContextMenu from "../common/ContextMenu.vue";
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, watch, type Component } from "vue";
import {
  NButton,
  NCheckbox,
  NDrawer,
  NDrawerContent,
  NDropdown,
  NIcon,
  NInput,
  NModal,
  NSelect,
  NSpin,
  useDialog,
} from "naive-ui";
import { useNotify } from "../../composables/useNotify";
import type { DropdownOption } from "naive-ui";
import {
  AddOutline,
  ArrowForwardOutline,
  ArrowUndoOutline,
  CheckmarkCircleOutline,
  CloseOutline,
  CloudDownloadOutline,
  CloudUploadOutline,
  EyeOutline,
  GitBranchOutline,
  GitCommitOutline,
  LinkOutline,
  NotificationsOutline,
  PencilOutline,
  Star,
  StarOutline,
  SwapVerticalOutline,
  TrashOutline,
} from "@vicons/ionicons5";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import type { BranchInfo, CommitItem, CompareRefInfo } from "../../types";
import { writeClipboard } from "../../utils/clipboard";
import BranchTree from "./BranchTree.vue";
import CommitDetailView from "./CommitDetailView.vue";
import RemotesModal from "./RemotesModal.vue";
import PushModal from "./PushModal.vue";
import {
  buildBranchTree,
  branchTreeContainsCurrent,
  flatBranchNodes,
  type BranchNode,
} from "../../utils/branchTree";
import { fuzzyFilter } from "../../utils/fuzzyPath";
import {
  layoutCommitGraph,
  type GraphRow,
  type GraphTipHint,
} from "../../utils/commitGraph";
import {
  compareSlotToneId,
  laneToneId,
  toneCssVar,
  toneSoftCssVar,
  type GraphToneId,
} from "../../utils/graphTones";
import { useDragWidth } from "../../composables/useDragWidth";
import { useAutoRefreshOnFocus } from "../../composables/useAutoRefreshOnFocus";
import { openCommitSession, openRangeSession, loadWorkingTreeSession } from "../../utils/changeSession";
import { suggestLocalBranchName } from "../../utils/branchName";
import { presentConflictPause } from "../../utils/conflictFlow";
import { splitRemoteBranch } from "../../utils/branchWatch";
import { normalizePath, pathBasename } from "../../utils/repoPath";

/** 右键菜单项语义色：图标必用，高频操作可同时着色文案。 */
type MenuTone = "accent" | "info" | "ok" | "warn" | "danger" | "dim" | "faint";

const MENU_TONE: Record<MenuTone, string> = {
  accent: "var(--accent)",
  info: "var(--info)",
  ok: "var(--ok)",
  warn: "var(--warn)",
  danger: "var(--danger)",
  dim: "var(--text-dim)",
  faint: "var(--text-faint)",
};

function menuIcon(icon: Component, tone?: MenuTone) {
  return () =>
    h(
      NIcon,
      { size: 15, color: tone ? MENU_TONE[tone] : undefined },
      { default: () => h(icon) },
    );
}

function menuLabel(text: string, tone?: MenuTone) {
  if (!tone) return text;
  return () => h("span", { style: { color: MENU_TONE[tone] } }, text);
}

function menuItem(opts: {
  label: string;
  key: string;
  icon?: Component;
  tone?: MenuTone;
  /** 文案与图标同色，用于高频操作提辨识度 */
  colorLabel?: boolean;
  disabled?: boolean;
  children?: DropdownOption[];
}): DropdownOption {
  return {
    key: opts.key,
    label: opts.colorLabel ? menuLabel(opts.label, opts.tone) : opts.label,
    icon: opts.icon ? menuIcon(opts.icon, opts.tone) : undefined,
    disabled: opts.disabled,
    children: opts.children,
  };
}

const LANE_W = 16;
const ROW_H = 36;
const COMMIT_ROW_H = 32;
const HISTORY_PAGE_SIZE = 100;
const HISTORY_OVERSCAN = 12;
const DOT_R = 4.25;
const MAX_COMPARE = 5;

const store = useAppStore();
const message = useNotify();
const dialog = useDialog();
const loading = ref(false);
const historyLoading = ref(false);
const historyLoadingMore = ref(false);
const historyHasMore = ref(false);
const historyLoadMoreError = ref<string | null>(null);
const historyScrollEl = ref<HTMLElement | null>(null);
const historyScrollTop = ref(0);
const historyViewportH = ref(480);
const historyOffset = ref(0);
let historyReqId = 0;
const branches = ref<BranchInfo[]>([]);
const branchFilter = ref("");
const collapsed = ref<Record<string, boolean>>({});
const menuFolder = ref<BranchNode | null>(null);
const selected = ref<BranchInfo | null>(null);
const commits = ref<CommitItem[]>([]);
const historyPinnedAnchors = ref<CommitItem[]>([]);

function normalizeCommit(c: CommitItem): CommitItem {
  const raw = c.parents as unknown;
  const parents = Array.isArray(raw)
    ? raw.filter((p): p is string => typeof p === "string" && p.length > 0)
    : typeof raw === "string"
      ? raw.split(/\s+/).filter(Boolean)
      : [];
  return { ...c, parents };
}

function measureHistoryViewport() {
  const el = historyScrollEl.value;
  if (!el) return;
  historyViewportH.value = el.clientHeight || 480;
  historyScrollTop.value = el.scrollTop;
}

function onHistoryScroll() {
  const el = historyScrollEl.value;
  if (!el) return;
  historyScrollTop.value = el.scrollTop;
  if (
    historyHasMore.value &&
    !historyLoadingMore.value &&
    el.scrollHeight - el.scrollTop - el.clientHeight < COMMIT_ROW_H * 6
  ) {
    void loadMoreHistory();
  }
}

let historyResizeObserver: ResizeObserver | null = null;

onMounted(() => {
  historyResizeObserver = new ResizeObserver(measureHistoryViewport);
});

onBeforeUnmount(() => {
  historyResizeObserver?.disconnect();
  historyResizeObserver = null;
});

const createShow = ref(false);
const createName = ref("");
const createBase = ref<string | null>(null);
const createCheckout = ref(false);
const creating = ref(false);

const occupyShow = ref(false);
const occupyName = ref("");
const occupyPath = ref("");

const renameShow = ref(false);
const renameName = ref("");
const renaming = ref(false);
const deleting = ref(false);
const deletingRemote = ref(false);

const drawerShow = ref(false);
const drawerCommit = ref<CommitItem | null>(null);
const drawerDetail = ref("");
const drawerLoading = ref(false);

const menuShow = ref(false);
const menuX = ref(0);
const menuY = ref(0);
const menuBranch = ref<BranchInfo | null>(null);
const remotesShow = ref(false);
const pushShow = ref(false);
const pushMode = ref<"default" | "pick">("pick");
const pushBranch = ref<string | null>(null);
const pushBranchUpstream = ref<string | null>(null);
const setUpstreamShow = ref(false);
const trackRemoteName = ref<string | null>(null);
const trackRemoteBranch = ref("");
const remoteRepoOptions = ref<{ label: string; value: string }[]>([]);
const loadingTrackRemotes = ref(false);
const updateFromShow = ref(false);
const updateFromTarget = ref<string | null>(null);
const updating = ref(false);
const updatingName = ref<string | null>(null);

const addCompareShow = ref(false);
const addCompareTarget = ref<string | null>(null);
const headTip = ref<string | null>(null);
const compareInfos = ref<CompareRefInfo[]>([]);

/** Multi-selected commit hashes (for cherry-pick). */
const pickedHashes = ref<string[]>([]);
const pickAnchorIndex = ref<number | null>(null);
const picking = ref(false);
const rebasing = ref(false);

const commitMenuShow = ref(false);
const commitMenuX = ref(0);
const commitMenuY = ref(0);
/** 右键菜单锚定的提交（重置目标） */
const menuCommit = ref<CommitItem | null>(null);
const resetting = ref(false);

const { width: listWidth, onHandleDown: onListResize } = useDragWidth(300, {
  min: 200,
  max: 560,
});

/** 最近全屏查看过变更的 commit（高亮辅助）。 */
const lastOpenedHash = ref<string | null>(null);

const activeCommitHash = computed(
  () => drawerCommit.value?.hash ?? lastOpenedHash.value,
);

const filtering = computed(() => !!branchFilter.value.trim());

const filteredBranches = computed(() => {
  const q = branchFilter.value.trim();
  if (!q) return branches.value;
  const byName = new Map(branches.value.map((b) => [b.name, b]));
  return fuzzyFilter(
    q,
    branches.value.map((b) => b.name),
    branches.value.length,
  )
    .map((name) => byName.get(name))
    .filter((b): b is BranchInfo => !!b);
});

const localTree = computed(() => {
  const list = filteredBranches.value.filter((b) => !b.isRemote);
  if (filtering.value) return flatBranchNodes(list);
  return buildBranchTree(list, { pinCurrent: true });
});
const remoteTree = computed(() => {
  const list = filteredBranches.value.filter((b) => b.isRemote);
  if (filtering.value) return flatBranchNodes(list);
  return buildBranchTree(list);
});

const favoriteNameSet = computed(() => {
  const key = store.activeProject?.repoKey;
  if (!key) return new Set<string>();
  return new Set(store.settings.favoriteBranches[key] ?? []);
});

const favoriteTree = computed(() => {
  const names = favoriteNameSet.value;
  if (!names.size) return [] as BranchNode[];
  const byName = new Map(filteredBranches.value.map((b) => [b.name, b]));
  if (filtering.value) {
    const list = filteredBranches.value.filter((b) => names.has(b.name));
    return flatBranchNodes(list);
  }
  const list: BranchInfo[] = [];
  for (const name of store.settings.favoriteBranches[store.activeProject?.repoKey ?? ""] ?? []) {
    const b = byName.get(name);
    if (b) list.push(b);
  }
  return flatBranchNodes(list);
});

/** 筛选时展开全部匹配路径，便于定位 */
const treeCollapsed = computed(() =>
  branchFilter.value.trim() ? ({} as Record<string, boolean>) : collapsed.value,
);

const baseBranchOptions = computed(() =>
  branches.value.map((b) => ({
    label: b.isCurrent ? `${b.name}（当前）` : b.name,
    value: b.name,
  })),
);

/** 当前仓库已保存的对比分支（排除正在查看的主线）。 */
const compareNames = computed(() => {
  const key = store.activeProject?.repoKey;
  if (!key) return [] as string[];
  const main = selected.value?.name;
  return store.getCompareBranches(key).filter((n) => n && n !== main);
});

const addCompareOptions = computed(() => {
  const taken = new Set<string>([
    ...(selected.value?.name ? [selected.value.name] : []),
    ...compareNames.value,
  ]);
  return branches.value
    .filter((b) => !taken.has(b.name))
    .map((b) => ({
      label: b.isCurrent ? `${b.name}（当前）` : b.name,
      value: b.name,
    }));
});

/** 提交相对对比的归属：主线独有 / 某对比分支独有 / 分叉点 / 共有。 */
type CommitSide =
  | { kind: "head" }
  | { kind: "compare"; name: string }
  | { kind: "base" }
  | { kind: "shared" };

function shortHash(hash: string | null | undefined): string {
  if (!hash) return "";
  return hash.length > 7 ? hash.slice(0, 7) : hash;
}

function compareChipBits(r: CompareRefInfo): string {
  const bits: string[] = [];
  if (r.ahead) bits.push(`↑${r.ahead}`);
  if (r.behind) bits.push(`↓${r.behind}`);
  if (!bits.length) bits.push("齐平");
  return bits.join(" ");
}

function compareChipTitle(r: CompareRefInfo): string {
  const rel = compareChipBits(r);
  const base = r.mergeBase ? ` · 分叉于 ${shortHash(r.mergeBase)}` : "";
  return `vs ${r.name}：${rel}${base} · 点击查看总和变更`;
}

const comparing = computed(() => compareInfos.value.length > 0);

/** tip 哈希 → 落在该提交上的分支名（主线 + 对比）。 */
const tipLabelMap = computed(() => {
  const map = new Map<string, string[]>();
  const push = (hash: string | null | undefined, name: string | null | undefined) => {
    if (!hash || !name) return;
    const list = map.get(hash) ?? [];
    if (!list.includes(name)) list.push(name);
    map.set(hash, list);
  };
  if (selected.value) push(headTip.value, selected.value.name);
  for (const r of compareInfos.value) push(r.tip, r.name);
  return map;
});

function tipLabelsFor(hash: string): string[] {
  return tipLabelMap.value.get(hash) ?? [];
}

const mergeBaseSet = computed(() => {
  const set = new Set<string>();
  for (const r of compareInfos.value) {
    if (r.mergeBase) set.add(r.mergeBase);
  }
  return set;
});

function isMergeBase(hash: string): boolean {
  return mergeBaseSet.value.has(hash);
}

/** 主线 tone-0；对比分支按加入顺序占 tone-1..，与 lane 对齐。 */
function tipToneId(name: string): GraphToneId {
  if (name === selected.value?.name) return "tone-0";
  const idx = compareInfos.value.findIndex((r) => r.name === name);
  if (idx >= 0) return compareSlotToneId(idx);
  return "tone-shared";
}

/** 独有提交集：ahead → 主线；behind → 对应对比分支名。 */
const exclusiveMaps = computed(() => {
  const ahead = new Set<string>();
  const behind = new Map<string, string>();
  for (const r of compareInfos.value) {
    for (const h of r.aheadHashes ?? []) ahead.add(h);
    for (const h of r.behindHashes ?? []) {
      if (!behind.has(h)) behind.set(h, r.name);
    }
  }
  return { ahead, behind };
});

function sideFor(hash: string): CommitSide {
  if (!compareInfos.value.length) return { kind: "head" };
  if (mergeBaseSet.value.has(hash)) return { kind: "base" };
  const cmp = exclusiveMaps.value.behind.get(hash);
  if (cmp) return { kind: "compare", name: cmp };
  if (exclusiveMaps.value.ahead.has(hash)) return { kind: "head" };
  return { kind: "shared" };
}

function sideToneId(side: CommitSide): GraphToneId {
  if (side.kind === "head") return "tone-0";
  if (side.kind === "compare") return tipToneId(side.name);
  if (side.kind === "base") return "tone-base";
  return "tone-shared";
}

/** 节点色：无对比按 lane；对比按归属。 */
function nodeToneId(lane: number, side: CommitSide): GraphToneId {
  if (!comparing.value) return laneToneId(lane);
  return sideToneId(side);
}

function toneStyle(tone: GraphToneId): Record<string, string> {
  return {
    "--g": toneCssVar(tone),
    "--g-soft": toneSoftCssVar(tone),
  };
}

/** 主线 tip → lane 0；各对比 tip → lane 1..n。 */
const graphTipHints = computed((): GraphTipHint[] => {
  const hints: GraphTipHint[] = [];
  if (headTip.value) hints.push({ hash: headTip.value, preferLane: 0 });
  compareInfos.value.forEach((r, i) => {
    if (r.tip) hints.push({ hash: r.tip, preferLane: Math.min(i + 1, 9) });
  });
  return hints;
});

/** 对比模式：lane → tip 色槽（穿行边）。 */
const laneToneByLane = computed(() => {
  const map = new Map<number, GraphToneId>();
  if (!comparing.value) return map;
  map.set(0, "tone-0");
  compareInfos.value.forEach((_, i) => {
    map.set(Math.min(i + 1, 9), compareSlotToneId(i));
  });
  return map;
});

/**
 * 边着色：
 * - 无对比：按 fromLane 色槽
 * - 对比·共有：中性灰；分叉点：危险红
 * - 对比·独有：自身边跟归属；穿行边跟 lane tip
 */
function edgeToneId(
  fromLane: number,
  toLane: number,
  commitLane: number,
  side: CommitSide,
): GraphToneId {
  if (!comparing.value) return laneToneId(fromLane);
  if (side.kind === "shared") return "tone-shared";
  if (side.kind === "base") return "tone-base";
  if (fromLane === commitLane || toLane === commitLane) {
    return sideToneId(side);
  }
  return laneToneByLane.value.get(fromLane) ?? laneToneId(fromLane);
}

const graphRows = computed(() => {
  try {
    return layoutCommitGraph(
      commits.value.map((c) => ({
        hash: c.hash,
        parents: c.parents ?? [],
      })),
      graphTipHints.value,
    );
  } catch {
    return [] as GraphRow[];
  }
});

const commitRows = computed(() => {
  const byHash = new Map(graphRows.value.map((row) => [row.hash, row]));
  return commits.value.map((commit) => {
    const side = sideFor(commit.hash);
    const graph = byHash.get(commit.hash) ?? {
      hash: commit.hash,
      lane: 0,
      laneCount: 1,
      edges: [] as GraphRow["edges"],
    };
    const sideTone = sideToneId(side);
    const nodeTone = nodeToneId(graph.lane, side);
    return {
      commit,
      side,
      sideTone,
      nodeTone,
      rowTone: comparing.value ? sideTone : nodeTone,
      graph,
      edges: graph.edges.map((e) => ({
        ...e,
        tone: edgeToneId(e.fromLane, e.toLane, graph.lane, side),
      })),
    };
  });
});

const virtualCommitWindow = computed(() => {
  const total = commitRows.value.length;
  if (!total) {
    return { padTop: 0, padBottom: 0, rows: [] };
  }
  const visibleStart = Math.floor(historyScrollTop.value / COMMIT_ROW_H);
  const visibleCount = Math.ceil(historyViewportH.value / COMMIT_ROW_H);
  const start = Math.max(0, visibleStart - HISTORY_OVERSCAN);
  const end = Math.min(total, visibleStart + visibleCount + HISTORY_OVERSCAN);
  return {
    padTop: start * COMMIT_ROW_H,
    padBottom: (total - end) * COMMIT_ROW_H,
    rows: commitRows.value.slice(start, end).map((row, i) => ({
      ...row,
      index: start + i,
    })),
  };
});

const graphWidth = computed(() => {
  let max = 1;
  for (const row of graphRows.value) max = Math.max(max, row.laneCount);
  return Math.max(max, 1) * LANE_W + 8;
});

function laneX(lane: number): number {
  return 8 + lane * LANE_W + LANE_W / 2;
}

/**
 * Fork / SourceTree 风格边线：同列垂直，跨列在行中用三次贝塞尔平滑拐弯。
 */
function edgePath(fromLane: number, toLane: number): string {
  const x1 = laneX(fromLane);
  const x2 = laneX(toLane);
  if (Math.abs(x1 - x2) < 0.5) {
    return `M ${x1} 0 L ${x2} ${ROW_H}`;
  }
  const mid = ROW_H / 2;
  const bend = Math.min(11, ROW_H * 0.32);
  return `M ${x1} 0 L ${x1} ${mid - bend} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${mid + bend} L ${x2} ${ROW_H}`;
}

/** merge-base 菱形节点；`r` 可覆盖默认半径以画外圈。 */
function baseDiamondPoints(lane: number, r = DOT_R + 2.5): string {
  const cx = laneX(lane);
  const cy = ROW_H / 2;
  return `${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`;
}

function parentCount(c: CommitItem): number {
  const raw = c.parents as unknown;
  if (Array.isArray(raw)) return raw.filter((p) => typeof p === "string" && p).length;
  if (typeof raw === "string" && raw.trim()) return raw.split(/\s+/).filter(Boolean).length;
  return 0;
}

function isMergeCommit(c: CommitItem): boolean {
  return parentCount(c) > 1;
}

const pickedSet = computed(() => new Set(pickedHashes.value));
const pickedCount = computed(() => pickedHashes.value.length);

const currentBranchName = computed(
  () => store.activeProject?.branch || branches.value.find((b) => b.isCurrent)?.name || "HEAD",
);

const rewordShow = ref(false);
const rewordLoading = ref(false);
const rewordSaving = ref(false);
const rewordText = ref("");
const rewordOriginal = ref("");
const rewordTarget = ref<{ path: string; hash: string; branch: string } | null>(null);
let rewordRequest = 0;

const canRewordCommit = computed(() =>
  !!menuCommit.value && selected.value?.isCurrent && !selected.value.isRemote &&
  menuCommit.value.hash === headTip.value && store.activeProject?.summary.op === "none",
);

async function openRewordEditor() {
  const project = store.activeProject;
  const commit = menuCommit.value;
  const branch = selected.value;
  if (!project || !commit || !branch || !canRewordCommit.value || rewordSaving.value) return;
  const request = ++rewordRequest;
  rewordTarget.value = { path: project.path, hash: commit.hash, branch: branch.name };
  rewordText.value = "";
  rewordOriginal.value = "";
  rewordLoading.value = true;
  rewordShow.value = true;
  try {
    const text = await api.headCommitMessage(project.path, commit.hash, branch.name);
    if (request !== rewordRequest || !rewordShow.value) return;
    rewordOriginal.value = text.trimEnd();
    rewordText.value = rewordOriginal.value;
  } catch (e) {
    if (request !== rewordRequest) return;
    message.error(String(e));
    rewordShow.value = false;
  } finally {
    if (request === rewordRequest) rewordLoading.value = false;
  }
}

async function saveReword() {
  const target = rewordTarget.value;
  if (!target || rewordLoading.value || rewordSaving.value || !rewordText.value.trim()) return false;
  rewordSaving.value = true;
  try {
    await api.rewordHeadCommit(target.path, target.hash, target.branch, rewordText.value);
    rewordShow.value = false;
    message.success("提交说明已修改");
    if (store.activeProject?.path === target.path) {
      clearPicked();
      menuCommit.value = null;
      closeInspector();
      await softRefreshBranches();
      await store.refreshProject(target.path);
    }
  } catch (e) {
    message.error(String(e));
  } finally {
    rewordSaving.value = false;
  }
  return false;
}

const commitMenuOptions = computed<DropdownOption[]>(() => {
  const n = pickedCount.value;
  const target = menuCommit.value;
  const opts: DropdownOption[] = [];

  // 查看变更 → 拣选 → 重置 → 清除选择
  if (target) {
    opts.push(
      menuItem({
        label: `查看变更 ${target.shortHash}`,
        key: "inspect",
        icon: EyeOutline,
        tone: "accent",
        colorLabel: true,
      }),
    );
  }
  if (canRewordCommit.value) {
    opts.push(menuItem({
      label: "修改提交说明…",
      key: "reword",
      icon: PencilOutline,
      disabled: rewordSaving.value || picking.value || resetting.value,
    }));
  }
  if (n > 0) {
    opts.push(
      menuItem({
        label: `拣选 ${n} 个提交到 ${currentBranchName.value}…`,
        key: "cherry-pick",
        icon: GitCommitOutline,
        tone: "ok",
        colorLabel: true,
        disabled: picking.value || resetting.value,
      }),
    );
  }
  if (target) {
    opts.push({ type: "divider", key: "d-reset" });
    opts.push(
      menuItem({
        label: `重置当前分支到 ${target.shortHash}…`,
        key: "reset",
        icon: ArrowUndoOutline,
        tone: "warn",
        disabled: picking.value || resetting.value,
        children: [
          menuItem({
            label: "Soft — 仅移动 HEAD，保留暂存区与工作区",
            key: "reset-soft",
            icon: ArrowUndoOutline,
            tone: "dim",
          }),
          menuItem({
            label: "Mixed — 保留工作区，重置暂存区（默认）",
            key: "reset-mixed",
            icon: ArrowUndoOutline,
            tone: "warn",
          }),
          menuItem({
            label: "Hard — 丢弃暂存区与工作区全部改动",
            key: "reset-hard",
            icon: ArrowUndoOutline,
            tone: "danger",
            colorLabel: true,
          }),
        ],
      }),
    );
  }
  if (n > 0) {
    opts.push({ type: "divider", key: "d-clear" });
    opts.push(
      menuItem({
        label: "清除选择",
        key: "clear-pick",
        icon: CloseOutline,
        tone: "dim",
      }),
    );
  }
  return opts;
});

function clearPicked() {
  pickedHashes.value = [];
  pickAnchorIndex.value = null;
}

function isPicked(hash: string): boolean {
  return pickedSet.value.has(hash);
}

function onCommitClick(c: CommitItem, index: number, e: MouseEvent) {
  const meta = e.metaKey || e.ctrlKey;
  if (e.shiftKey && pickAnchorIndex.value !== null) {
    const a = pickAnchorIndex.value;
    const lo = Math.min(a, index);
    const hi = Math.max(a, index);
    const range = commits.value.slice(lo, hi + 1).map((x) => x.hash);
    if (meta) {
      const set = new Set(pickedHashes.value);
      for (const h of range) set.add(h);
      pickedHashes.value = [...set];
    } else {
      pickedHashes.value = range;
    }
    return;
  }
  if (meta) {
    const set = new Set(pickedHashes.value);
    if (set.has(c.hash)) set.delete(c.hash);
    else set.add(c.hash);
    pickedHashes.value = [...set];
    pickAnchorIndex.value = index;
    return;
  }
  // Plain click: 打开提交元数据抽屉
  clearPicked();
  pickAnchorIndex.value = index;
  void openCommit(c);
}

function onCommitContext(c: CommitItem, index: number, e: MouseEvent) {
  e.preventDefault();
  menuCommit.value = c;
  if (!isPicked(c.hash)) {
    pickedHashes.value = [c.hash];
    pickAnchorIndex.value = index;
  }
  commitMenuX.value = e.clientX;
  commitMenuY.value = e.clientY;
  commitMenuShow.value = true;
}

function onCommitMenuSelect(key: string | number) {
  commitMenuShow.value = false;
  if (key === "inspect" && menuCommit.value) {
    void openCommitInspect(menuCommit.value);
  }
  if (key === "reword") void openRewordEditor();
  if (key === "cherry-pick") confirmCherryPick();
  if (key === "clear-pick") clearPicked();
  if (key === "reset-soft") confirmReset("soft");
  if (key === "reset-mixed") confirmReset("mixed");
  if (key === "reset-hard") confirmReset("hard");
}

type ResetMode = "soft" | "mixed" | "hard";

function confirmReset(mode: ResetMode) {
  const project = store.activeProject;
  const commit = menuCommit.value;
  if (!project || !commit || resetting.value) return;

  const branch = currentBranchName.value;
  const short = commit.shortHash;
  const subject = commit.subject;

  if (mode === "hard") {
    dialog.error({
      title: "硬重置",
      content: `将把当前分支「${branch}」硬重置到 ${short}（${subject}）。\n\n未提交的暂存区与工作区改动都会被丢弃，且无法通过本应用恢复。确定继续？`,
      positiveText: "硬重置",
      negativeText: "取消",
      onPositiveClick: () => runReset(commit.hash, mode),
    });
    return;
  }

  const modeTitle = mode === "soft" ? "软重置" : "混合重置";
  const modeDesc =
    mode === "soft"
      ? "仅移动 HEAD，暂存区与工作区中的改动都会保留。"
      : "移动 HEAD 并重置暂存区；工作区文件改动会保留（可能变为未暂存）。";

  dialog.warning({
    title: modeTitle,
    content: `将把当前分支「${branch}」重置到 ${short}（${subject}）。\n\n${modeDesc}`,
    positiveText: mode === "soft" ? "软重置" : "混合重置",
    negativeText: "取消",
    onPositiveClick: () => runReset(commit.hash, mode),
  });
}

async function runReset(hash: string, mode: ResetMode) {
  const project = store.activeProject;
  if (!project || resetting.value) return;
  resetting.value = true;
  try {
    const msg = await api.resetTo(project.path, hash, mode);
    message.success(msg);
    clearPicked();
    menuCommit.value = null;
    closeInspector();
    await reload();
    await store.refreshActiveProject();
  } catch (e) {
    message.error(String(e));
  } finally {
    resetting.value = false;
  }
}

function confirmCherryPick() {
  const project = store.activeProject;
  const hashes = [...pickedHashes.value];
  if (!project || hashes.length === 0 || picking.value) return;
  const target = currentBranchName.value;
  dialog.warning({
    title: "拣选提交",
    content: `将把 ${hashes.length} 个提交按从旧到新顺序拣选到当前分支「${target}」。已在历史中的提交会自动跳过。`,
    positiveText: "拣选",
    negativeText: "取消",
    onPositiveClick: () => runCherryPick(hashes),
  });
}

async function runCherryPick(hashes: string[]) {
  const project = store.activeProject;
  if (!project || picking.value) return;
  picking.value = true;
  try {
    const result = await api.cherryPick(project.path, hashes);
    if (result.conflict) {
      message.info("拣选暂停，需要处理冲突");
      await presentConflictPause(store);
      return;
    }
    message.success(result.message);
    clearPicked();
    await reload();
    await store.refreshActiveProject();
  } catch (e) {
    message.error(String(e));
  } finally {
    picking.value = false;
  }
}

function confirmRebaseOnto(branch: BranchInfo) {
  const project = store.activeProject;
  if (!project || branch.isCurrent || rebasing.value) return;
  const current = currentBranchName.value;
  const target = branch.name;
  dialog.warning({
    title: "变基当前分支",
    content: `将把当前分支「${current}」变基到「${target}」上。\n\n这会改写当前分支的提交历史；若已推送过，之后可能需要 force-with-lease 推送。工作区须干净。`,
    positiveText: "变基",
    negativeText: "取消",
    onPositiveClick: () => runRebase(target),
  });
}

async function runRebase(upstream: string) {
  const project = store.activeProject;
  if (!project || rebasing.value) return;
  rebasing.value = true;
  try {
    const result = await api.startRebase(project.path, upstream);
    if (result.conflict) {
      message.info("变基暂停，需要处理冲突");
      await presentConflictPause(store);
      return;
    }
    message.success(result.message);
    await reload();
    await store.refreshActiveProject();
  } catch (e) {
    message.error(String(e));
  } finally {
    rebasing.value = false;
  }
}

const menuOptions = computed<DropdownOption[]>(() => {
  const folder = menuFolder.value;
  if (folder) return [
    { key: 'folder-toggle', label: collapsed.value[folder.key] ? '展开目录' : '折叠目录' },
    { key: 'folder-expand', label: '展开所有子目录' },
    { key: 'folder-collapse', label: '折叠所有子目录' },
    { type: 'divider', key: 'folder-copy-divider' },
    { key: 'folder-copy', label: '复制分组名称' },
  ];
  const branch = menuBranch.value;
  if (!branch) return [];
  const opts: DropdownOption[] = [{ key: 'copy-name', label: '复制分支名称' }];
  const fav = store.activeProject
    ? store.isBranchFavorite(store.activeProject.repoKey, branch.name)
    : false;
  opts.push(
    menuItem({
      label: fav ? "取消收藏" : "收藏",
      key: "favorite",
      icon: fav ? Star : StarOutline,
      tone: "warn",
    }),
  );
  // 基线订阅：远程分支，或本地分支的上游短名
  const watchTarget = resolveWatchTarget(branch);
  if (watchTarget) {
    const watching = store.isBaselineWatched(watchTarget.remoteKey, watchTarget.branch);
    opts.push(
      menuItem({
        label: watching ? `取消关注基线 · ${watchTarget.branch}` : `关注基线 · ${watchTarget.branch}`,
        key: "watch-baseline",
        icon: NotificationsOutline,
        tone: "info",
      }),
    );
  }
  opts.push({ type: "divider", key: "d0" });
  if (branch.isRemote) {
    // 远程：同步同名本地 / 基于此创建 优先，变基与设上游次之
    opts.push(
      menuItem({
        label: "拉取到本地",
        key: "update",
        icon: CloudDownloadOutline,
        tone: "info",
        colorLabel: true,
        disabled: updating.value,
      }),
    );
    opts.push(
      menuItem({
        label: "从此创建新分支…",
        key: "new-from",
        icon: AddOutline,
        tone: "accent",
      }),
    );
    opts.push({ type: "divider", key: "d1" });
    opts.push(
      menuItem({
        label: `变基当前分支到「${branch.name}」上…`,
        key: "rebase",
        icon: SwapVerticalOutline,
        tone: "warn",
        disabled: rebasing.value || picking.value || resetting.value,
      }),
    );
    opts.push(
      menuItem({
        label: "设为当前分支上游…",
        key: "use-as-upstream",
        icon: LinkOutline,
        tone: "info",
      }),
    );
    opts.push({ type: "divider", key: "remote-danger-divider" });
    opts.push(
      menuItem({
        label: "删除远程分支…",
        key: "delete-remote",
        icon: TrashOutline,
        tone: "danger",
        colorLabel: true,
        disabled: deletingRemote.value,
      }),
    );
    return opts;
  }
  // 本地：切换 → 同步（更新/推送）→ 分支管理 → 上游配置
  if (!branch.isCurrent) {
    const here = store.activeProject?.path;
    const occupied =
      !!branch.checkedOutPath &&
      !!here &&
      normalizePath(branch.checkedOutPath) !== normalizePath(here);
    opts.push(
      menuItem({
        label: occupied ? "打开检出此分支的 worktree…" : "切换到此分支",
        key: "checkout",
        icon: ArrowForwardOutline,
        tone: "accent",
        colorLabel: true,
      }),
    );
  } else {
    opts.push(
      menuItem({
        label: "当前分支",
        key: "current",
        icon: CheckmarkCircleOutline,
        tone: "faint",
        disabled: true,
      }),
    );
  }
  if (branch.upstream) {
    opts.push(
      menuItem({
        label: `从上游更新 · ${branch.upstream}`,
        key: "update",
        icon: CloudDownloadOutline,
        tone: "info",
        colorLabel: true,
        disabled: updating.value,
      }),
    );
  } else {
    opts.push(
      menuItem({
        label: "从远程更新…",
        key: "update-pick",
        icon: CloudDownloadOutline,
        tone: "info",
        colorLabel: true,
        disabled: updating.value,
      }),
    );
  }
  opts.push(
    menuItem({
      label: "推送此分支…",
      key: "push",
      icon: CloudUploadOutline,
      tone: "ok",
      colorLabel: true,
    }),
  );
  opts.push({ type: "divider", key: "d1" });
  opts.push(
    menuItem({
      label: "从此创建新分支…",
      key: "new-from",
      icon: GitBranchOutline,
      tone: "accent",
    }),
  );
  opts.push(
    menuItem({
      label: "重命名…",
      key: "rename",
      icon: PencilOutline,
      tone: "dim",
    }),
  );
  if (!branch.isCurrent) {
    opts.push(
      menuItem({
        label: `变基当前分支到「${branch.name}」上…`,
        key: "rebase",
        icon: SwapVerticalOutline,
        tone: "warn",
        disabled: rebasing.value || picking.value || resetting.value,
      }),
    );
    opts.push(
      menuItem({
        label: "删除…",
        key: "delete",
        icon: TrashOutline,
        tone: "danger",
        colorLabel: true,
        disabled: deleting.value,
      }),
    );
  }
  opts.push({ type: "divider", key: "d2" });
  if (branch.upstream) {
    opts.push(
      menuItem({
        label: `更改跟踪远程… · ${branch.upstream}`,
        key: "set-upstream",
        icon: LinkOutline,
        tone: "info",
      }),
    );
  } else {
    opts.push(
      menuItem({
        label: "设置跟踪远程…",
        key: "set-upstream",
        icon: LinkOutline,
        tone: "info",
      }),
    );
  }
  return opts;
});

const remoteBranchOptions = computed(() =>
  branches.value
    .filter((b) => b.isRemote)
    .map((b) => ({ label: b.name, value: b.name })),
);

/**
 * 虚拟目录默认折叠。
 * - 本地：含当前分支的祖先目录保持展开，便于定位
 * - 远程：全部折叠
 */
function initCollapse(nodes: BranchNode[], opts?: { collapseAll?: boolean }) {
  const next = { ...collapsed.value };
  const walk = (list: BranchNode[]) => {
    for (const n of list) {
      if (!n.branch && n.children.length) {
        if (!opts?.collapseAll && branchTreeContainsCurrent(n)) {
          next[n.key] = false;
        } else if (next[n.key] === undefined) {
          next[n.key] = true;
        }
        walk(n.children);
      }
    }
  };
  walk(nodes);
  collapsed.value = next;
}

function toggle(key: string) {
  collapsed.value = { ...collapsed.value, [key]: !collapsed.value[key] };
}

async function loadHistory(branchName: string) {
  const project = store.activeProject;
  if (!project) return;
  const seq = ++historyReqId;
  historyLoading.value = true;
  historyLoadingMore.value = false;
  historyHasMore.value = false;
  historyLoadMoreError.value = null;
  historyOffset.value = 0;
  historyPinnedAnchors.value = [];
  closeInspector();
  const extras = store
    .getCompareBranches(project.repoKey)
    .filter((n) => n && n !== branchName)
    .slice(0, MAX_COMPARE);

  let ensureHashes: string[] = [];
  try {
    if (extras.length) {
      try {
        const cmp = await api.compareRefs(project.path, branchName, extras);
        if (seq !== historyReqId) return;
        headTip.value = cmp.headTip;
        compareInfos.value = cmp.refs;
        const valid = new Set(cmp.refs.map((r) => r.name));
        const pruned = extras.filter((n) => valid.has(n));
        if (pruned.length !== extras.length) {
          await store.setCompareBranches(project.repoKey, pruned);
        }
        ensureHashes = cmp.refs
          .map((r) => r.mergeBase)
          .filter((h): h is string => !!h);
      } catch {
        if (seq !== historyReqId) return;
        headTip.value = null;
        compareInfos.value = [];
      }
    } else {
      headTip.value = null;
      compareInfos.value = [];
    }

    // 仅轻量 log，不预拉 show/patch；超时避免一直转圈
    const rows = await Promise.race([
      api.listCommits(
        project.path,
        HISTORY_PAGE_SIZE,
        branchName,
        extras,
        ensureHashes,
        0,
      ),
      new Promise<never>((_, reject) => {
        window.setTimeout(() => reject(new Error("加载提交超时，请重试")), 20_000);
      }),
    ]);
    if (seq !== historyReqId) return;
    const normalizedRows = rows.map(normalizeCommit);
    historyPinnedAnchors.value = normalizedRows.slice(HISTORY_PAGE_SIZE);
    commits.value = normalizedRows;
    historyOffset.value = HISTORY_PAGE_SIZE;
    historyHasMore.value = rows.length >= HISTORY_PAGE_SIZE;

    // 无对比时仍解析主线 tip，供 tip 标签使用
    if (!extras.length) {
      try {
        const cmp = await api.compareRefs(project.path, branchName, []);
        if (seq !== historyReqId) return;
        headTip.value = cmp.headTip;
      } catch {
        /* tip 标签可选 */
      }
    }
  } catch (e) {
    if (seq !== historyReqId) return;
    commits.value = [];
    headTip.value = null;
    compareInfos.value = [];
    message.error(String(e));
  } finally {
    if (seq === historyReqId) {
      historyLoading.value = false;
      await nextTick();
      const el = historyScrollEl.value;
      if (el) {
        el.scrollTop = 0;
        historyResizeObserver?.disconnect();
        historyResizeObserver?.observe(el);
        measureHistoryViewport();
      }
    }
  }
}

async function loadMoreHistory() {
  const project = store.activeProject;
  const branchName = selected.value?.name;
  if (
    !project ||
    !branchName ||
    historyLoading.value ||
    historyLoadingMore.value ||
    !historyHasMore.value
  ) return;

  const seq = historyReqId;
  historyLoadingMore.value = true;
  historyLoadMoreError.value = null;
  try {
    const extras = compareInfos.value.map((r) => r.name).slice(0, MAX_COMPARE);
    const rows = await api.listCommits(
      project.path,
      HISTORY_PAGE_SIZE,
      branchName,
      extras,
      null,
      historyOffset.value,
    );
    if (seq !== historyReqId) return;

    historyOffset.value += HISTORY_PAGE_SIZE;
    historyHasMore.value = rows.length >= HISTORY_PAGE_SIZE;
    const pinnedHashes = new Set(historyPinnedAnchors.value.map((c) => c.hash));
    const loaded = commits.value.filter((c) => !pinnedHashes.has(c.hash));
    const seen = new Set(loaded.map((c) => c.hash));
    const additions = rows.map(normalizeCommit).filter((c) => !seen.has(c.hash));
    const additionHashes = new Set(additions.map((c) => c.hash));
    historyPinnedAnchors.value = historyPinnedAnchors.value.filter(
      (c) => !additionHashes.has(c.hash),
    );
    commits.value = [...loaded, ...additions, ...historyPinnedAnchors.value];
  } catch (e) {
    if (seq !== historyReqId) return;
    historyLoadMoreError.value = String(e);
  } finally {
    if (seq === historyReqId) historyLoadingMore.value = false;
  }
}

function openAddCompare() {
  if (!selected.value) {
    message.warning("请先选择要查看的分支");
    return;
  }
  if (compareNames.value.length >= MAX_COMPARE) {
    message.warning(`最多对比 ${MAX_COMPARE} 个分支`);
    return;
  }
  if (!addCompareOptions.value.length) {
    message.info("没有可加入对比的分支");
    return;
  }
  addCompareTarget.value = null;
  addCompareShow.value = true;
}

async function confirmAddCompare(): Promise<boolean> {
  const project = store.activeProject;
  const main = selected.value;
  const name = addCompareTarget.value?.trim();
  if (!project || !main || !name) {
    message.warning("请选择要对比的分支");
    return false;
  }
  if (compareNames.value.length >= MAX_COMPARE) {
    message.warning(`最多对比 ${MAX_COMPARE} 个分支`);
    return false;
  }
  await store.setCompareBranches(project.repoKey, [...compareNames.value, name]);
  addCompareShow.value = false;
  addCompareTarget.value = null;
  await loadHistory(main.name);
  return true;
}

async function removeCompare(name: string) {
  const project = store.activeProject;
  const main = selected.value;
  if (!project || !main) return;
  await store.setCompareBranches(
    project.repoKey,
    compareNames.value.filter((n) => n !== name),
  );
  await loadHistory(main.name);
}

async function selectBranch(branch: BranchInfo) {
  selected.value = branch;
  clearPicked();
  await loadHistory(branch.name);
}

async function openCommit(c: CommitItem) {
  const project = store.activeProject;
  if (!project) return;
  drawerCommit.value = c;
  drawerShow.value = true;
  drawerLoading.value = true;
  drawerDetail.value = "";
  try {
    drawerDetail.value = await api.showCommit(project.path, c.hash, false);
  } catch (e) {
    drawerDetail.value = String(e);
  } finally {
    drawerLoading.value = false;
  }
}

function closeDrawer() {
  drawerShow.value = false;
  drawerCommit.value = null;
  drawerDetail.value = "";
}

async function openCommitInspect(c: CommitItem) {
  try {
    closeDrawer();
    lastOpenedHash.value = c.hash;
    await openCommitSession(store, c, {
      mode: "focus",
      commitQueue: commits.value.length ? [...commits.value] : [c],
    });
  } catch (e) {
    message.error(String(e));
  }
}

function closeInspector() {
  closeDrawer();
  const s = store.changeSession?.source.kind;
  if (s === "commit" || s === "range") {
    store.closeChangeSession();
  }
}

async function openRangeAgainst(base: string) {
  const head = selected.value?.name;
  if (!head) return;
  try {
    await openRangeSession(store, base, head, {
      mode: "focus",
      title: `${base}...${head}`,
    });
  } catch (e) {
    message.error(String(e));
  }
}

function onFolderContext({ event, node }: { event: MouseEvent; node: BranchNode }) {
  menuFolder.value = node;
  menuBranch.value = null;
  menuX.value = event.clientX;
  menuY.value = event.clientY;
  menuShow.value = true;
}

function onBranchContext({ event, branch }: { event: MouseEvent; branch: BranchInfo }) {
  menuFolder.value = null;
  menuBranch.value = branch;
  menuX.value = event.clientX;
  menuY.value = event.clientY;
  menuShow.value = true;
}

async function onToggleFavorite(branch: BranchInfo) {
  const project = store.activeProject;
  if (!project) return;
  const was = store.isBranchFavorite(project.repoKey, branch.name);
  try {
    await store.toggleBranchFavorite(project.repoKey, branch.name);
    message.success(was ? `已取消收藏 ${branch.name}` : `已收藏 ${branch.name}`);
  } catch (e) {
    message.error(String(e));
  }
}

/** 从分支解析可订阅的远程基线（需项目已有 remoteKey）。 */
function resolveWatchTarget(branch: BranchInfo): {
  remoteKey: string;
  remoteName: string;
  branch: string;
  label: string;
} | null {
  const project = store.activeProject;
  const remoteKey = project?.remoteKey;
  if (!project || !remoteKey) return null;
  const label = project.remoteLabel || remoteKey;
  if (branch.isRemote) {
    const parts = splitRemoteBranch(branch.name);
    if (!parts) return null;
    return {
      remoteKey,
      remoteName: parts.remote,
      branch: parts.branch,
      label,
    };
  }
  if (branch.upstream) {
    const parts = splitRemoteBranch(branch.upstream);
    if (!parts) return null;
    return {
      remoteKey,
      remoteName: parts.remote,
      branch: parts.branch,
      label,
    };
  }
  // 常见本地基线名：直接订同名远程分支
  if (["main", "master", "develop", "dev"].includes(branch.name)) {
    return {
      remoteKey,
      remoteName: project.summary.remoteShort || "origin",
      branch: branch.name,
      label,
    };
  }
  return null;
}

async function onToggleWatchBaseline(branch: BranchInfo) {
  const target = resolveWatchTarget(branch);
  if (!target) {
    message.warning("无法解析远程身份，请确认项目已配置 remote");
    return;
  }
  try {
    if (store.isBaselineWatched(target.remoteKey, target.branch)) {
      await store.removeBaselineWatch(target.remoteKey, target.branch);
      message.success(`已取消关注 ${target.label} · ${target.branch}`);
      return;
    }
    await store.addBaselineWatch(target);
    // 立即探测并写入 tip 种子，避免首次误报
    const path = store.activeProject?.path;
    if (path) {
      try {
        const tips = await api.probeBranchTips(path, target.remoteName, [target.branch]);
        await store.applyProbedTips(target.remoteKey, target.label, tips);
      } catch {
        // 订阅已保存；探测失败可稍后由轮询重试
      }
    }
    message.success(`已关注基线 ${target.label} · ${target.branch}`);
  } catch (e) {
    message.error(String(e));
  }
}

function onMenuSelect(key: string | number) {
  const folder = menuFolder.value;
  if (folder) {
    menuShow.value = false;
    if (key === 'folder-copy') void writeClipboard(folder.key).catch(e => message.error(String(e)));
    else if (key === 'folder-toggle') toggle(folder.key);
    else {
      const next = { ...collapsed.value };
      const walk = (node: BranchNode) => { if (!node.branch) next[node.key] = key === 'folder-collapse'; node.children.forEach(walk); };
      walk(folder);
      if (key === 'folder-collapse') next[folder.key] = false;
      collapsed.value = next;
    }
    return;
  }
  if (key === 'copy-name' && menuBranch.value) void writeClipboard(menuBranch.value.name).catch(e => message.error(String(e)));
  const branch = menuBranch.value;
  menuShow.value = false;
  if (!branch) return;
  if (key === "favorite") {
    void onToggleFavorite(branch);
    return;
  }
  if (key === "watch-baseline") {
    void onToggleWatchBaseline(branch);
    return;
  }
  if (key === "checkout") checkout(branch.name);
  if (key === "rebase") confirmRebaseOnto(branch);
  if (key === "new-from") openCreate(branch.name);
  if (key === "rename") openRename(branch);
  if (key === "delete") confirmDeleteBranch(branch);
  if (key === "delete-remote") confirmDeleteRemoteBranch(branch);
  if (key === "update") void runUpdateBranch(branch);
  if (key === "update-pick") {
    updateFromTarget.value =
      guessDefaultRemoteFor(branch.name) ?? remoteBranchOptions.value[0]?.value ?? null;
    updateFromShow.value = true;
  }
  if (key === "push") {
    pushMode.value = "pick";
    pushBranch.value = branch.name;
    pushBranchUpstream.value = branch.upstream;
    pushShow.value = true;
  }
  if (key === "set-upstream") {
    void openTrackRemoteModal(branch);
  }
  if (key === "use-as-upstream") {
    void setUpstreamFromRemote(branch.name);
  }
}

function guessDefaultRemoteFor(localName: string): string | null {
  const exact = remoteBranchOptions.value.find((o) => {
    const short = o.value.includes("/") ? o.value.slice(o.value.indexOf("/") + 1) : o.value;
    return short === localName;
  });
  return exact?.value ?? null;
}

async function runUpdateBranch(branch: BranchInfo, fromRef?: string | null) {
  const project = store.activeProject;
  if (!project || updating.value) return;
  updating.value = true;
  updatingName.value = branch.name;
  const toast = message.loading(`正在更新 ${branch.name}…`, { duration: 0 });
  try {
    const msg = await api.updateBranch(
      project.path,
      branch.name,
      branch.isRemote,
      fromRef ?? null,
    );
    toast.destroy();
    message.success(msg);
    await softRefreshBranches();
    await store.refreshActiveProject();
  } catch (e) {
    toast.destroy();
    message.error(String(e));
  } finally {
    updating.value = false;
    updatingName.value = null;
  }
}

async function confirmUpdateFrom() {
  const branch = menuBranch.value;
  const project = store.activeProject;
  if (!branch || !updateFromTarget.value || !project || updating.value) return false;
  updating.value = true;
  updatingName.value = branch.name;
  const toast = message.loading(`正在更新 ${branch.name}…`, { duration: 0 });
  try {
    const msg = await api.updateBranch(
      project.path,
      branch.name,
      false,
      updateFromTarget.value,
    );
    toast.destroy();
    message.success(msg);
    updateFromShow.value = false;
    await softRefreshBranches();
    await store.refreshActiveProject();
    return true;
  } catch (e) {
    toast.destroy();
    message.error(String(e));
    return false;
  } finally {
    updating.value = false;
    updatingName.value = null;
  }
}

async function setUpstreamFromRemote(remoteRef: string) {
  const project = store.activeProject;
  const local = store.activeProject?.branch;
  if (!project || !local) {
    message.warning("当前无本地分支");
    return;
  }
  try {
    await api.setUpstream(project.path, local, remoteRef);
    message.success(`已将 ${local} 上游设为 ${remoteRef}`);
    await reload();
    await store.refreshActiveProject();
  } catch (e) {
    message.error(String(e));
  }
}

async function openTrackRemoteModal(branch: BranchInfo) {
  const project = store.activeProject;
  if (!project) return;
  loadingTrackRemotes.value = true;
  try {
    const remotes = await api.listRemotes(project.path);
    remoteRepoOptions.value = remotes.map((r) => ({
      label: r.name,
      value: r.name,
    }));
    const up = branch.upstream;
    if (up && up.includes("/")) {
      const slash = up.indexOf("/");
      trackRemoteName.value = up.slice(0, slash);
      trackRemoteBranch.value = up.slice(slash + 1);
    } else {
      trackRemoteName.value =
        remotes.find((r) => r.name === "origin")?.name ?? remotes[0]?.name ?? null;
      trackRemoteBranch.value = branch.name;
    }
    if (
      trackRemoteName.value &&
      !remoteRepoOptions.value.some((o) => o.value === trackRemoteName.value)
    ) {
      trackRemoteName.value = remoteRepoOptions.value[0]?.value ?? null;
    }
    setUpstreamShow.value = true;
  } catch (e) {
    message.error(String(e));
  } finally {
    loadingTrackRemotes.value = false;
  }
}

async function confirmSetUpstream(): Promise<boolean> {
  const project = store.activeProject;
  const branch = menuBranch.value;
  const remote = trackRemoteName.value?.trim();
  const mergeBranch = trackRemoteBranch.value.trim() || branch?.name;
  if (!project || !branch || !remote || !mergeBranch) {
    message.warning("请选择远程并填写远程分支名");
    return false;
  }
  const nextUp = `${remote}/${mergeBranch}`;
  if (branch.upstream === nextUp) {
    setUpstreamShow.value = false;
    return true;
  }
  const changing = !!branch.upstream;
  try {
    await api.setBranchRemote(project.path, branch.name, remote, mergeBranch);
    message.success(
      changing
        ? `已将 ${branch.name} 的跟踪远程改为 ${nextUp}`
        : `已为 ${branch.name} 设置跟踪远程 ${nextUp}`,
    );
    setUpstreamShow.value = false;
    await softRefreshBranches();
    await store.refreshActiveProject();
    return true;
  } catch (e) {
    message.error(String(e));
    return false;
  }
}

async function reload() {
  const project = store.activeProject;
  if (!project) return;
  loading.value = true;
  closeInspector();
  clearPicked();
  try {
    await refreshBranchList({ resetCollapse: true });
  } catch (e) {
    message.error(String(e));
  } finally {
    loading.value = false;
  }
}

/** 网络操作后的轻量刷新：不盖整树 Spin、不关抽屉、不重置折叠。 */
async function softRefreshBranches() {
  const project = store.activeProject;
  if (!project) return;
  try {
    await refreshBranchList({ resetCollapse: false });
  } catch (e) {
    message.error(String(e));
  }
}

async function refreshBranchList(opts: { resetCollapse: boolean }) {
  const project = store.activeProject;
  if (!project) return;
  const keepName = selected.value?.name ?? null;
  const hadBranches = branches.value.length > 0;
  const prevCurrentName =
    branches.value.find((b) => b.isCurrent && !b.isRemote)?.name ?? null;
  branches.value = await api.listBranches(project.path);
  if (opts.resetCollapse) {
    collapsed.value = {};
  }
  initCollapse(localTree.value);
  initCollapse(remoteTree.value, { collapseAll: true });

  const current =
    branches.value.find((b) => b.isCurrent && !b.isRemote) ??
    branches.value.find((b) => b.isCurrent) ??
    branches.value[0] ??
    null;
  // 检出目标变了（应用内切换，或外部 git checkout）时，右侧提交跟到当前分支。
  // 重命名不会留下旧名，因此不会抢走正在查看的其它分支。
  const prevStillExists =
    !!prevCurrentName &&
    branches.value.some((b) => !b.isRemote && b.name === prevCurrentName);
  const checkedOutElsewhere =
    hadBranches &&
    !!current &&
    !current.isRemote &&
    current.name !== prevCurrentName &&
    (prevCurrentName === null || prevStillExists);

  if (checkedOutElsewhere) {
    selected.value = current;
    clearPicked();
  } else if (keepName) {
    const still = branches.value.find((b) => b.name === keepName);
    selected.value = still ?? current;
  } else {
    selected.value = current;
  }
  if (selected.value) {
    await loadHistory(selected.value.name);
  } else {
    commits.value = [];
  }
}

async function doCheckout(name: string) {
  const project = store.activeProject;
  if (!project) return;
  try {
    await api.checkoutBranch(project.path, name);
    message.success(`已切换到 ${name}`);
    await reload();
    await store.refreshActiveProject();
  } catch (e) {
    message.error(String(e));
  }
}

async function checkout(name: string) {
  const project = store.activeProject;
  if (!project) return;
  try {
    const risk = await api.checkoutRisk(project.path, name);
    if (risk.occupiedPath) {
      occupyName.value = name;
      occupyPath.value = risk.occupiedPath;
      occupyShow.value = true;
      return;
    }
    if (risk.overwriteFiles.length === 0) {
      await doCheckout(name);
      return;
    }
    const preview = risk.overwriteFiles.slice(0, 8).join("\n");
    const more =
      risk.overwriteFiles.length > 8
        ? `\n…另有 ${risk.overwriteFiles.length - 8} 个文件`
        : "";
    dialog.warning({
      title: "切换分支有丢失风险",
      content: `以下未提交改动会被「${name}」覆盖：\n${preview}${more}\n\n请先提交或贮藏后再切换。`,
      positiveText: "仍要切换",
      negativeText: "取消",
      onPositiveClick: () => {
        void doCheckout(name);
      },
    });
  } catch (e) {
    message.error(String(e));
  }
}

async function openOccupiedWorktree() {
  const path = occupyPath.value;
  occupyShow.value = false;
  if (!path) return;
  try {
    await store.openOrLinkWorktree(path);
  } catch (e) {
    message.error(String(e));
  }
}

function createWorktreeForOccupied() {
  const project = store.activeProject;
  occupyShow.value = false;
  if (!project) return;
  store.openAddProject({ sourcePath: project.path, branch: occupyName.value });
}

async function create() {
  const project = store.activeProject;
  const name = createName.value.trim();
  const base = createBase.value?.trim();
  if (!project || !name || !base) return;
  creating.value = true;
  try {
    await api.createBranch(project.path, name, createCheckout.value, base);
    createShow.value = false;
    createName.value = "";
    message.success(
      createCheckout.value ? `已创建并切换到 ${name}` : `已创建分支 ${name}（基于 ${base}）`,
    );
    await reload();
    await store.refreshActiveProject();
    const b = branches.value.find((x) => x.name === name);
    if (b) await selectBranch(b);
  } catch (e) {
    message.error(String(e));
  } finally {
    creating.value = false;
  }
}

function openCreate(base?: string) {
  const from =
    base ||
    selected.value?.name ||
    branches.value.find((b) => b.isCurrent)?.name ||
    null;
  createBase.value = from;
  const q = branchFilter.value.trim();
  if (q && !branches.value.some((b) => b.name === q)) {
    createName.value = q;
  } else {
    const source = branches.value.find((b) => b.name === from);
    createName.value = suggestLocalBranchName(source, branches.value);
  }
  createCheckout.value = false;
  createShow.value = true;
}

function openRename(branch: BranchInfo) {
  renameName.value = branch.name;
  renameShow.value = true;
}

function confirmDeleteBranch(branch: BranchInfo) {
  if (branch.isRemote || branch.isCurrent || deleting.value) return;
  dialog.warning({
    title: "删除分支",
    content: `确定删除本地分支「${branch.name}」？\n\n仅删除本地引用，不影响远程。若尚未合并到其它分支，安全删除会失败。`,
    positiveText: "删除",
    negativeText: "取消",
    onPositiveClick: () => {
      void runDeleteBranch(branch, false);
    },
  });
}

function confirmDeleteRemoteBranch(branch: BranchInfo) {
  if (!branch.isRemote || deletingRemote.value) return;
  const parsed = splitRemoteBranch(branch.name);
  if (!parsed) {
    message.error(`无法解析远程分支「${branch.name}」`);
    return;
  }
  dialog.warning({
    title: "删除远程分支",
    content: `确定从远程「${parsed.remote}」删除分支「${parsed.branch}」？\n\n这会删除远程仓库上的真实分支，同时清理本地远程跟踪引用。远程分支上的提交可能无法通过本应用恢复。`,
    positiveText: "删除远程分支",
    negativeText: "取消",
    onPositiveClick: () => {
      void runDeleteRemoteBranch(parsed.remote, parsed.branch, branch.name);
    },
  });
}

async function runDeleteRemoteBranch(remote: string, branch: string, displayName: string) {
  const project = store.activeProject;
  if (!project || deletingRemote.value) return;
  deletingRemote.value = true;
  try {
    await api.deleteRemoteBranch(project.path, remote, branch);
    if (project.remoteKey && store.isBaselineWatched(project.remoteKey, branch)) {
      await store.removeBaselineWatch(project.remoteKey, branch);
    }
    if (selected.value?.name === displayName) selected.value = null;
    message.success(`已删除远程分支 ${remote}/${branch}`);
    await softRefreshBranches();
    await store.refreshActiveProject();
    store.bumpRefsRevision();
  } catch (e) {
    message.error(String(e));
  } finally {
    deletingRemote.value = false;
  }
}

function isNotFullyMergedError(err: unknown): boolean {
  const s = String(err).toLowerCase();
  return (
    s.includes("not fully merged") ||
    s.includes("isn't fully merged") ||
    s.includes("没有完全合并") ||
    s.includes("未完全合并")
  );
}

async function runDeleteBranch(branch: BranchInfo, force: boolean) {
  const project = store.activeProject;
  if (!project || deleting.value) return;
  deleting.value = true;
  try {
    await api.deleteBranch(project.path, branch.name, force);
    await store.removeBranchRefs(project.repoKey, branch.name);
    if (selected.value?.name === branch.name) {
      selected.value = null;
    }
    if (pushBranch.value === branch.name) {
      pushBranch.value = null;
      pushBranchUpstream.value = null;
    }
    message.success(force ? `已强制删除 ${branch.name}` : `已删除 ${branch.name}`);
    await softRefreshBranches();
    await store.refreshActiveProject();
  } catch (e) {
    if (!force && isNotFullyMergedError(e)) {
      dialog.error({
        title: "分支尚未合并",
        content: `「${branch.name}」尚未完全合并。强制删除将丢弃仅存在于该分支上的提交，且无法通过本应用恢复。`,
        positiveText: "强制删除",
        negativeText: "取消",
        onPositiveClick: () => {
          void runDeleteBranch(branch, true);
        },
      });
      return;
    }
    message.error(String(e));
  } finally {
    deleting.value = false;
  }
}

/** NModal positive-click：返回 false 可阻止关闭 */
async function confirmCreate(): Promise<boolean> {
  if (!createName.value.trim()) {
    message.warning("请填写新分支名");
    return false;
  }
  if (!createBase.value) {
    message.warning("请选择基于的分支");
    return false;
  }
  await create();
  return !createShow.value;
}

async function confirmRename(): Promise<boolean> {
  const project = store.activeProject;
  const branch = menuBranch.value;
  const newName = renameName.value.trim();
  if (!project || !branch) return false;
  if (!newName) {
    message.warning("请填写新分支名");
    return false;
  }
  if (newName === branch.name) {
    renameShow.value = false;
    return true;
  }
  if (branches.value.some((b) => !b.isRemote && b.name === newName)) {
    message.warning(`分支已存在：${newName}`);
    return false;
  }
  renaming.value = true;
  try {
    const oldName = branch.name;
    await api.renameBranch(project.path, oldName, newName);
    await store.renameBranchRefs(project.repoKey, oldName, newName);
    if (selected.value?.name === oldName) {
      selected.value = { ...selected.value, name: newName };
    }
    if (pushBranch.value === oldName) pushBranch.value = newName;
    renameShow.value = false;
    message.success(`已重命名为 ${newName}`);
    await softRefreshBranches();
    await store.refreshActiveProject();
    return true;
  } catch (e) {
    message.error(String(e));
    return false;
  } finally {
    renaming.value = false;
  }
}

watch(
  () => store.activeProject?.path,
  () => {
    ++rewordRequest;
    rewordShow.value = false;
    rewordTarget.value = null;
    selected.value = null;
    branchFilter.value = "";
    headTip.value = null;
    compareInfos.value = [];
    void reload();
  },
  { immediate: true },
);

const onBranchesTab = computed(
  () =>
    store.activeWorkspace?.mainView === "branches" && !!store.activeProject,
);

/** 切回「分支」tab 时重读列表（组件 lazy 常驻，否则仍是旧快照）。 */
watch(
  () => store.activeWorkspace?.mainView,
  (v) => {
    if (v === "branches" && store.activeProject) void softRefreshBranches();
  },
);

/** fetch / pull / 更新远程跟踪后，重读本地 refs。 */
watch(
  () => store.refsRevision,
  (rev, prev) => {
    if (prev === undefined) return;
    if (!store.activeProject) return;
    void softRefreshBranches();
  },
);

/** 窗口获焦时重读分支列表（外部 git / 其它路径已更新 refs 时）。 */
useAutoRefreshOnFocus(() => softRefreshBranches(), { enabled: onBranchesTab });
</script>

<template>
  <div class="branches" :style="{ '--list-w': `${listWidth}px` }">
    <aside class="list-pane">
      <div class="create">
        <NInput
          v-model:value="branchFilter"
          size="small"
          clearable
          placeholder="筛选分支…"
        />
        <NButton size="small" type="primary" secondary @click="openCreate()">
          新建…
        </NButton>
      </div>
      <div class="list-actions">
        <NButton size="tiny" quaternary @click="remotesShow = true">管理远程仓库…</NButton>
      </div>
      <div class="tree-scroll">
        <NSpin :show="loading">
          <template v-if="favoriteTree.length">
            <div class="section-title">收藏</div>
            <BranchTree
              :nodes="favoriteTree"
              :collapsed="treeCollapsed"
              :selected-name="selected?.name ?? null"
              :favorites="favoriteNameSet"
              :updating-name="updatingName"
              :current-path="store.activeProject?.path ?? null"
              @toggle="toggle"
              @select="selectBranch"
              @contextmenu="onBranchContext"
            @folder-context="onFolderContext"
              @toggle-favorite="onToggleFavorite"
              @update="runUpdateBranch"
            />
          </template>
          <div class="section-title">本地</div>
          <BranchTree
            :nodes="localTree"
            :collapsed="treeCollapsed"
            :selected-name="selected?.name ?? null"
            :favorites="favoriteNameSet"
            :updating-name="updatingName"
            :current-path="store.activeProject?.path ?? null"
            @toggle="toggle"
            @select="selectBranch"
            @contextmenu="onBranchContext"
            @folder-context="onFolderContext"
            @toggle-favorite="onToggleFavorite"
            @update="runUpdateBranch"
          />
          <div class="section-title">远程</div>
          <BranchTree
            :nodes="remoteTree"
            :collapsed="treeCollapsed"
            :selected-name="selected?.name ?? null"
            :favorites="favoriteNameSet"
            :updating-name="updatingName"
            :current-path="store.activeProject?.path ?? null"
            @toggle="toggle"
            @select="selectBranch"
            @contextmenu="onBranchContext"
            @folder-context="onFolderContext"
            @toggle-favorite="onToggleFavorite"
            @update="runUpdateBranch"
          />
          <div
            v-if="branchFilter.trim() && !localTree.length && !remoteTree.length && !favoriteTree.length"
            class="filter-empty"
          >
            无匹配分支
          </div>
        </NSpin>
      </div>
    </aside>

    <div class="splitter" title="拖拽调整宽度" @mousedown="onListResize" />

    <section class="history-pane">
      <div class="history-head">
        <div class="history-head-top">
          <span v-if="selected" class="ref">
            提交 · <strong>{{ selected.name }}</strong>
          </span>
          <span v-else class="ref">选择分支查看提交</span>
          <div v-if="pickedCount > 0" class="pick-bar">
            <span class="pick-count">已选 {{ pickedCount }}</span>
            <NButton
              size="tiny"
              type="primary"
              :loading="picking"
              @click="confirmCherryPick"
            >
              拣选到 {{ currentBranchName }}
            </NButton>
            <NButton size="tiny" quaternary :disabled="picking" @click="clearPicked">
              清除
            </NButton>
          </div>
        </div>
        <div v-if="selected" class="compare-row">
          <span class="compare-label">对比</span>
          <span
            v-for="r in compareInfos"
            :key="r.name"
            class="compare-chip"
            :class="{ even: !r.ahead && !r.behind }"
            :style="toneStyle(tipToneId(r.name))"
            :title="compareChipTitle(r)"
            role="button"
            @click="openRangeAgainst(r.name)"
          >
            <span class="chip-name">{{ r.name }}</span>
            <span class="chip-stats" aria-hidden="true">
              <span v-if="r.ahead" class="stat ahead">↑{{ r.ahead }}</span>
              <span v-if="r.behind" class="stat behind">↓{{ r.behind }}</span>
              <span v-if="!r.ahead && !r.behind" class="stat even">齐平</span>
            </span>
            <span v-if="r.mergeBase" class="chip-base">{{ shortHash(r.mergeBase) }}</span>
            <button
              type="button"
              class="chip-x"
              :aria-label="`移除对比 ${r.name}`"
              @click.stop="removeCompare(r.name)"
            >
              ×
            </button>
          </span>
          <NButton
            size="tiny"
            quaternary
            class="compare-add"
            :disabled="compareNames.length >= MAX_COMPARE"
            :title="compareNames.length >= MAX_COMPARE ? `最多对比 ${MAX_COMPARE} 个分支` : '添加对比分支'"
            @click="openAddCompare"
          >
            +
          </NButton>
          <span v-if="comparing" class="compare-legend" aria-hidden="true">
            <span class="leg" :style="toneStyle('tone-0')">本分支</span>
            <span
              v-for="r in compareInfos"
              :key="`leg-${r.name}`"
              class="leg"
              :style="toneStyle(tipToneId(r.name))"
            >
              {{ r.name }}
            </span>
            <span class="leg" :style="toneStyle('tone-shared')">共有</span>
            <span class="leg leg-base" :style="toneStyle('tone-base')">分叉点</span>
          </span>
        </div>
      </div>
      <div class="history-body">
        <div v-if="historyLoading" class="history-loading">加载提交…</div>
        <div
          v-else
          ref="historyScrollEl"
          class="commit-list"
          @scroll="onHistoryScroll"
        >
            <div
              v-if="virtualCommitWindow.padTop"
              class="commit-virtual-space"
              :style="{ height: `${virtualCommitWindow.padTop}px` }"
              aria-hidden="true"
            />
            <button
              v-for="({ commit: c, graph, side, sideTone, nodeTone, edges, index }) in virtualCommitWindow.rows"
              :key="c.hash"
              type="button"
              class="commit-row"
              :class="{
                active: activeCommitHash === c.hash,
                picked: isPicked(c.hash),
                'has-tips': tipLabelsFor(c.hash).length > 0,
                'is-base': side.kind === 'base',
                'is-exclusive': side.kind === 'head' || side.kind === 'compare',
                'is-shared': comparing && side.kind === 'shared',
                comparing,
              }"
              :style="
                comparing && (side.kind === 'head' || side.kind === 'compare')
                  ? toneStyle(sideTone)
                  : undefined
              "
              :title="c.subject"
              @click="onCommitClick(c, index, $event)"
              @contextmenu="onCommitContext(c, index, $event)"
            >
              <span
                class="side-bar"
                :class="{
                  on: comparing && (side.kind === 'head' || side.kind === 'compare'),
                }"
                aria-hidden="true"
              />
              <span class="graph" :style="{ width: `${graphWidth}px` }">
                <svg
                  class="graph-svg"
                  :width="graphWidth"
                  :height="ROW_H"
                  :viewBox="`0 0 ${graphWidth} ${ROW_H}`"
                  aria-hidden="true"
                >
                  <path
                    v-for="(e, i) in edges"
                    :key="`${c.hash}-e-${i}`"
                    class="graph-edge"
                    :style="toneStyle(e.tone)"
                    fill="none"
                    :d="edgePath(e.fromLane, e.toLane)"
                  />
                  <template v-if="isMergeBase(c.hash)">
                    <polygon
                      class="graph-base-halo"
                      :points="baseDiamondPoints(graph.lane, DOT_R + 4)"
                    />
                    <polygon
                      class="graph-base"
                      :points="baseDiamondPoints(graph.lane)"
                    />
                  </template>
                  <template v-else-if="isMergeCommit(c)">
                    <circle
                      class="graph-merge-outer"
                      :style="toneStyle(nodeTone)"
                      :cx="laneX(graph.lane)"
                      :cy="ROW_H / 2"
                      :r="DOT_R + 1.5"
                    />
                    <circle
                      class="graph-merge-inner"
                      :cx="laneX(graph.lane)"
                      :cy="ROW_H / 2"
                      :r="DOT_R - 1.1"
                    />
                  </template>
                  <template v-else>
                    <circle
                      v-if="tipLabelsFor(c.hash).length"
                      class="graph-tip-ring"
                      :style="toneStyle(nodeTone)"
                      :cx="laneX(graph.lane)"
                      :cy="ROW_H / 2"
                      :r="DOT_R + 3.25"
                    />
                    <circle
                      class="graph-dot"
                      :class="{ tip: tipLabelsFor(c.hash).length > 0 }"
                      :style="toneStyle(nodeTone)"
                      :cx="laneX(graph.lane)"
                      :cy="ROW_H / 2"
                      :r="tipLabelsFor(c.hash).length ? DOT_R + 0.75 : DOT_R"
                    />
                  </template>
                </svg>
              </span>
              <span class="hash">{{ c.shortHash }}</span>
              <span class="tip-tags">
                <span
                  v-if="isMergeBase(c.hash)"
                  class="tip-tag tip-base"
                  :style="toneStyle('tone-base')"
                  title="分叉点（merge-base）"
                >
                  分叉点
                </span>
                <span
                  v-for="t in tipLabelsFor(c.hash)"
                  :key="t"
                  class="tip-tag"
                  :style="toneStyle(tipToneId(t))"
                >
                  {{ t }}
                </span>
              </span>
              <span class="subject">{{ c.subject }}</span>
              <span class="meta">{{ c.author }} · {{ c.relativeTime }}</span>
            </button>
            <div
              v-if="virtualCommitWindow.padBottom"
              class="commit-virtual-space"
              :style="{ height: `${virtualCommitWindow.padBottom}px` }"
              aria-hidden="true"
            />
            <div v-if="!commits.length" class="empty">暂无提交</div>
            <div v-else class="history-page-status">
              <span v-if="historyLoadingMore">正在加载更多提交…</span>
              <template v-else-if="historyLoadMoreError">
                <span class="history-page-error" :title="historyLoadMoreError">加载失败</span>
                <NButton size="tiny" quaternary @click="loadMoreHistory">重试</NButton>
              </template>
              <NButton
                v-else-if="historyHasMore"
                size="tiny"
                quaternary
                @click="loadMoreHistory"
              >
                加载更多
              </NButton>
              <span v-else>已加载全部 · {{ commits.length }} 条</span>
            </div>
        </div>
      </div>
    </section>

    <NDrawer
      v-model:show="drawerShow"
      :width="480"
      placement="right"
      display-directive="show"
      @after-leave="closeDrawer"
    >
      <NDrawerContent
        closable
        :title="drawerCommit ? `${drawerCommit.shortHash} · ${drawerCommit.subject}` : '提交详情'"
        @close="closeDrawer"
      >
        <NSpin :show="drawerLoading">
          <CommitDetailView :text="drawerLoading ? '' : drawerDetail" />
        </NSpin>
      </NDrawerContent>
    </NDrawer>

    <ContextMenu
      :x="menuX"
      :y="menuY"
      v-model:show="menuShow"
      :options="menuOptions"
      @select="onMenuSelect"
    />

    <ContextMenu
      :x="commitMenuX"
      :y="commitMenuY"
      v-model:show="commitMenuShow"
      :options="commitMenuOptions"
      @select="onCommitMenuSelect"
    />

    <NModal
      v-model:show="rewordShow"
      preset="dialog"
      title="修改提交说明"
      style="width: min(600px, calc(100vw - 32px))"
      positive-text="保存说明"
      negative-text="取消"
      :mask-closable="!rewordSaving"
      :close-on-esc="!rewordSaving"
      :closable="!rewordSaving"
      :negative-button-props="{ disabled: rewordSaving }"
      :positive-button-props="{ loading: rewordSaving, disabled: rewordLoading || rewordSaving || !rewordText.trim() || rewordText === rewordOriginal }"
      @positive-click="saveReword"
    >
      <p>修改 {{ rewordTarget?.branch }} 的最新提交 {{ rewordTarget?.hash.slice(0, 7) }}，保留暂存区与工作区改动。</p>
      <NSpin :show="rewordLoading">
        <NInput
          v-model:value="rewordText"
          type="textarea"
          :input-props="{ 'aria-label': '提交说明' }"
          placeholder="提交标题，可换行填写正文"
          :autosize="{ minRows: 6, maxRows: 14 }"
          :disabled="rewordLoading || rewordSaving"
        />
      </NSpin>
      <p class="reword-warning">保存后提交哈希会变化。若该提交已推送，再次推送通常需要 --force-with-lease，请先与协作者确认。</p>
    </NModal>
    <RemotesModal v-model:show="remotesShow" @changed="reload" />
    <NModal
      v-model:show="occupyShow"
      preset="card"
      title="分支已在另一 worktree 检出"
      style="width: 440px"
    >
      <p class="occupy-copy">
        「{{ occupyName }}」正在
        <span class="mono">{{ pathBasename(occupyPath) }}</span>
        检出，无法在当前工作树切换。
      </p>
      <p class="occupy-path">{{ occupyPath }}</p>
      <template #footer>
        <div class="occupy-actions">
          <NButton @click="occupyShow = false">取消</NButton>
          <NButton @click="createWorktreeForOccupied">新建 worktree</NButton>
          <NButton type="primary" @click="openOccupiedWorktree">打开该 worktree</NButton>
        </div>
      </template>
    </NModal>
    <PushModal
      v-model:show="pushShow"
      :mode="pushMode"
      :branch-name="pushBranch"
      :branch-upstream="pushBranchUpstream"
      @done="reload"
    />

    <NModal
      v-model:show="createShow"
      preset="dialog"
      title="新建分支"
      positive-text="创建"
      negative-text="取消"
      :positive-button-props="{ loading: creating, disabled: !createName.trim() || !createBase }"
      @positive-click="confirmCreate"
    >
      <div class="create-form">
        <label class="field">
          <span class="field-label">新分支名</span>
          <NInput
            v-model:value="createName"
            placeholder="如 feature/login；选择远程分支时自动建议"
            @keyup.enter="confirmCreate"
          />
        </label>
        <label class="field">
          <span class="field-label">基于</span>
          <NSelect
            v-model:value="createBase"
            :options="baseBranchOptions"
            filterable
            placeholder="选择起始分支"
          />
        </label>
        <NCheckbox v-model:checked="createCheckout">创建后切换到该分支</NCheckbox>
      </div>
    </NModal>

    <NModal
      v-model:show="renameShow"
      preset="dialog"
      title="重命名分支"
      positive-text="重命名"
      negative-text="取消"
      :positive-button-props="{
        loading: renaming,
        disabled: !renameName.trim() || renameName.trim() === menuBranch?.name,
      }"
      @positive-click="confirmRename"
    >
      <div class="create-form">
        <p class="upstream-hint">
          将本地分支
          <strong>{{ menuBranch?.name }}</strong>
          重命名为：
        </p>
        <label class="field">
          <span class="field-label">新名称</span>
          <NInput
            v-model:value="renameName"
            placeholder="如 feature/login"
            @keyup.enter="confirmRename"
          />
        </label>
        <p class="upstream-hint">
          仅修改本地分支名；远程同名分支不会自动同步。
        </p>
      </div>
    </NModal>

    <NModal
      v-model:show="setUpstreamShow"
      preset="dialog"
      :title="menuBranch?.upstream ? '更改跟踪远程' : '设置跟踪远程'"
      :positive-text="menuBranch?.upstream ? '更改' : '确定'"
      negative-text="取消"
      :positive-button-props="{
        loading: loadingTrackRemotes,
        disabled:
          !trackRemoteName ||
          !trackRemoteBranch.trim() ||
          `${trackRemoteName}/${trackRemoteBranch.trim()}` === menuBranch?.upstream,
      }"
      @positive-click="confirmSetUpstream"
    >
      <p class="upstream-hint">
        为本地分支
        <strong>{{ menuBranch?.name }}</strong>
        指定推送/拉取所用的远程（无需切换到该分支）。
      </p>
      <p v-if="menuBranch?.upstream" class="upstream-hint">
        当前跟踪：
        <strong>{{ menuBranch.upstream }}</strong>
      </p>
      <div class="create-form">
        <label class="field">
          <span class="field-label">远程仓库</span>
          <NSelect
            v-model:value="trackRemoteName"
            :options="remoteRepoOptions"
            :loading="loadingTrackRemotes"
            filterable
            placeholder="如 origin"
          />
        </label>
        <label class="field">
          <span class="field-label">远程分支名</span>
          <NInput
            v-model:value="trackRemoteBranch"
            placeholder="默认与本地分支同名"
            @keyup.enter="confirmSetUpstream"
          />
        </label>
      </div>
      <p class="upstream-hint">
        将写入
        <code>branch.{{ menuBranch?.name }}.remote</code>
        /
        <code>merge</code>
        。可在「管理远程仓库」中添加更多 remote。
      </p>
    </NModal>

    <NModal
      v-model:show="updateFromShow"
      preset="dialog"
      title="从远程更新"
      positive-text="更新"
      negative-text="取消"
      :positive-button-props="{ loading: updating, disabled: !updateFromTarget }"
      @positive-click="confirmUpdateFrom"
    >
      <p class="upstream-hint">
        将本地分支
        <strong>{{ menuBranch?.name }}</strong>
        快进到：
      </p>
      <NSelect
        v-model:value="updateFromTarget"
        :options="remoteBranchOptions"
        filterable
        placeholder="如 origin/main"
      />
    </NModal>

    <NModal
      v-model:show="addCompareShow"
      preset="dialog"
      title="添加对比分支"
      positive-text="加入对比"
      negative-text="取消"
      :positive-button-props="{ disabled: !addCompareTarget }"
      @positive-click="confirmAddCompare"
    >
      <p class="upstream-hint">
        相对
        <strong>{{ selected?.name }}</strong>
        在提交图中按归属着色，标注 tip / 分叉点，并显示 ahead / behind。
      </p>
      <NSelect
        v-model:value="addCompareTarget"
        :options="addCompareOptions"
        filterable
        placeholder="选择分支，如 main / dev"
      />
    </NModal>
  </div>
</template>

<style scoped>
.reword-warning { color: var(--warn); font-size: 12px; line-height: 1.6; }

.branches {
  flex: 1 1 auto;
  min-height: 0;
  height: 100%;
  width: 100%;
  display: grid;
  grid-template-columns: var(--list-w, 300px) 3px minmax(0, 1fr);
  overflow: hidden;
  background: var(--bg-panel);
}

.list-pane {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 12px 8px 12px 12px;
  background: var(--bg-sidebar);
}

.create {
  display: flex;
  gap: 8px;
  margin-bottom: 6px;
  flex-shrink: 0;
}

.create-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-top: 4px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-label {
  font-size: 12px;
  color: var(--text-dim);
}

.filter-empty {
  padding: 24px 8px;
  text-align: center;
  font-size: 12px;
  color: var(--text-faint);
}

.list-actions {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 4px;
  flex-shrink: 0;
}

.hint {
  margin: 0 0 8px;
  font-size: 11px;
  color: var(--text-faint);
  flex-shrink: 0;
}

.upstream-hint {
  margin: 0 0 12px;
  font-size: 13px;
  color: var(--text-dim);
}

.tree-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.section-title {
  font-size: 12px;
  font-weight: 400;
  color: var(--text-faint);
  margin: 10px 0 6px;
  padding: 0 2px;
}

.splitter {
  cursor: col-resize;
  background: var(--splitter);
  z-index: 2;
  transition: background 0.12s ease;
}

.splitter:hover,
.splitter:active {
  background: var(--splitter-active);
}

.history-pane {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-panel);
}

.history-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-panel);
  flex-shrink: 0;
}

.history-head-top {
  display: flex;
  align-items: baseline;
  gap: 12px;
  min-width: 0;
}

.ref {
  font-size: 13px;
  color: var(--text-dim);
}

.ref strong {
  font-family: var(--mono);
  font-weight: 600;
  color: var(--text);
}

.head-hint {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-faint);
}

.pick-bar {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.pick-count {
  font-size: 12px;
  color: var(--text-dim);
  font-variant-numeric: tabular-nums;
}

.compare-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.compare-label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--text-faint);
  flex-shrink: 0;
}

.compare-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 320px;
  padding: 2px 6px;
  border-radius: var(--radius);
  border: 1px solid color-mix(in srgb, var(--g) 45%, var(--border));
  font-size: 12px;
  font-family: var(--mono);
  font-weight: 400;
  cursor: pointer;
  color: var(--g);
  background: transparent;
}

.chip-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 120px;
}

.chip-stats {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}

.chip-stats .stat {
  font-variant-numeric: tabular-nums;
  font-weight: 500;
  font-size: 12px;
  line-height: 1;
}

.chip-stats .stat.ahead {
  color: var(--text);
}

.chip-stats .stat.behind {
  color: inherit;
}

.chip-stats .stat.even {
  font-weight: 400;
  opacity: 0.85;
}

.chip-base {
  font-size: 12px;
  font-weight: 500;
  opacity: 0.72;
  letter-spacing: 0.02em;
  flex-shrink: 0;
}

.chip-base::before {
  content: "⋯";
  margin-right: 2px;
  opacity: 0.7;
}

.chip-x {
  border: none;
  background: transparent;
  color: inherit;
  opacity: 0.45;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 0 4px;
  border-radius: 2px;
  transition: opacity 0.12s ease, background 0.12s ease;
}

.chip-x:hover {
  opacity: 1;
  background: color-mix(in srgb, currentColor 14%, transparent);
}

.compare-add {
  font-weight: 600;
  font-size: 14px;
  min-width: 28px;
  color: var(--text-dim);
}

.compare-legend {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-left: 4px;
  font-size: 12px;
  color: var(--text-faint);
}

.compare-legend .leg {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--g);
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.compare-legend .leg::before {
  content: "";
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--g);
  flex-shrink: 0;
  opacity: 0.95;
}

.compare-legend .leg-base::before {
  border-radius: 1px;
  transform: rotate(45deg);
  width: 6px;
  height: 6px;
}

.history-body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.history-loading {
  height: 100%;
  display: grid;
  place-items: center;
  color: var(--text-faint);
  font-size: 13px;
}

.commit-list {
  height: 100%;
  overflow: auto;
  background: var(--bg-editor);
  padding: 0;
  min-height: 0;
  box-sizing: border-box;
}

.commit-virtual-space {
  width: 1px;
  pointer-events: none;
}

.history-page-status {
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--text-faint);
  font-size: 11px;
}

.history-page-error {
  color: var(--danger);
}

.commit-row {
  display: grid;
  grid-template-columns: 3px auto 72px auto minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 10px;
  width: 100%;
  border: none;
  background: transparent;
  text-align: left;
  padding: 0 12px 0 0;
  height: 32px;
  border-radius: 0;
  cursor: pointer;
  color: var(--text);
  box-sizing: border-box;
  position: relative;
  transition: background 0.1s ease;
}

.commit-row:hover {
  background: var(--bg-hover);
}

.commit-row.active,
.commit-row.picked,
.commit-row.picked.active {
  background: var(--bg-active);
}

.commit-row.picked {
  box-shadow: inset 2px 0 0 var(--text-dim);
}

/* 对比：独有行用该归属色 soft 底 */
.commit-row.comparing.is-exclusive:not(.active):not(.picked) {
  background: var(--g-soft);
}

.commit-row.comparing.is-exclusive:hover:not(.active):not(.picked) {
  background: color-mix(in srgb, var(--g) 14%, var(--g-soft));
}

.commit-row.comparing.is-shared .subject,
.commit-row.comparing.is-shared .hash,
.commit-row.comparing.is-shared .meta {
  opacity: 0.72;
}

.commit-row.is-base {
  background: var(--graph-base-soft);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--graph-base) 18%, transparent);
}

.commit-row.is-base .subject {
  font-weight: 600;
}

.side-bar {
  width: 2px;
  height: 16px;
  border-radius: 0;
  justify-self: center;
  background: transparent;
  border: none;
}

.side-bar.on {
  background: var(--g);
  opacity: 0.95;
}

.graph {
  display: flex;
  align-items: stretch;
  flex-shrink: 0;
  height: 36px;
  margin-left: -2px;
  border-radius: var(--radius);
  background: var(--bg-muted);
}

.graph-svg {
  display: block;
  overflow: visible;
}

.graph-edge {
  stroke: var(--g, var(--graph-shared));
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.95;
  fill: none;
  vector-effect: non-scaling-stroke;
}

.graph-dot {
  fill: var(--g, var(--graph-shared));
  stroke: var(--bg-muted);
  stroke-width: 2;
}

.graph-dot.tip {
  stroke-width: 2.25;
}

.graph-tip-ring {
  fill: none;
  stroke: var(--g, var(--graph-shared));
  stroke-width: 1.6;
  opacity: 0.72;
}

.graph-merge-outer {
  fill: var(--g, var(--graph-shared));
  stroke: var(--bg-muted);
  stroke-width: 2;
}

.graph-merge-inner {
  fill: var(--bg-muted);
  stroke: none;
}

.graph-base-halo {
  fill: color-mix(in srgb, var(--graph-base) 28%, transparent);
  stroke: none;
}

.graph-base {
  fill: var(--graph-base);
  stroke: var(--bg-muted);
  stroke-width: 2;
}

.hash {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--accent-deep);
  flex-shrink: 0;
}

.tip-tags {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 240px;
}

.tip-tag {
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 4px;
  border-radius: 2px;
  font-size: 12px;
  font-family: var(--mono);
  font-weight: 500;
  line-height: 1.35;
  color: var(--g);
  background: var(--g-soft);
  border: 1px solid color-mix(in srgb, var(--g) 30%, transparent);
}

.tip-tag.tip-base {
  letter-spacing: 0.02em;
}

.subject {
  font-size: 13px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.meta {
  font-size: 11px;
  color: var(--text-faint);
  white-space: nowrap;
  flex-shrink: 0;
}

.empty {
  padding: 32px;
  text-align: center;
  color: var(--text-faint);
  font-size: 13px;
}

.occupy-copy {
  margin: 0 0 8px;
  font-size: 13.5px;
  line-height: 1.5;
  color: var(--text);
}

.occupy-path {
  margin: 0;
  font-size: 12px;
  color: var(--text-faint);
  font-family: var(--mono);
  word-break: break-all;
}

.occupy-actions {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
