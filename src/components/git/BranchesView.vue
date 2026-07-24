<script setup lang="ts">
import { computed, h, ref, watch, type Component } from "vue";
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
  useMessage,
} from "naive-ui";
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
  PencilOutline,
  Star,
  StarOutline,
  SwapVerticalOutline,
} from "@vicons/ionicons5";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import type { BranchInfo, CommitItem, CompareRefInfo } from "../../types";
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
import { layoutCommitGraph, type GraphRow } from "../../utils/commitGraph";
import { useDragWidth } from "../../composables/useDragWidth";
import { openCommitSession, openRangeSession, loadWorkingTreeSession } from "../../utils/changeSession";
import { presentConflictPause } from "../../utils/conflictFlow";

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

const LANE_W = 14;
const ROW_H = 36;
const DOT_R = 3.5;
const MAX_COMPARE = 5;

const store = useAppStore();
const message = useMessage();
const dialog = useDialog();
const loading = ref(false);
const historyLoading = ref(false);
let historyReqId = 0;
const branches = ref<BranchInfo[]>([]);
const branchFilter = ref("");
const collapsed = ref<Record<string, boolean>>({});
const selected = ref<BranchInfo | null>(null);
const commits = ref<CommitItem[]>([]);

const createShow = ref(false);
const createName = ref("");
const createBase = ref<string | null>(null);
const createCheckout = ref(false);
const creating = ref(false);

const renameShow = ref(false);
const renameName = ref("");
const renaming = ref(false);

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
const setUpstreamShow = ref(false);
const upstreamTarget = ref<string | null>(null);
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

const filteredBranches = computed(() => {
  const q = branchFilter.value.trim().toLowerCase();
  if (!q) return branches.value;
  return branches.value.filter((b) => b.name.toLowerCase().includes(q));
});

const localTree = computed(() =>
  buildBranchTree(
    filteredBranches.value.filter((b) => !b.isRemote),
    { pinCurrent: true },
  ),
);
const remoteTree = computed(() =>
  buildBranchTree(filteredBranches.value.filter((b) => b.isRemote)),
);

const favoriteNameSet = computed(() => {
  const key = store.activeProject?.repoKey;
  if (!key) return new Set<string>();
  return new Set(store.settings.favoriteBranches[key] ?? []);
});

const favoriteTree = computed(() => {
  const names = favoriteNameSet.value;
  if (!names.size) return [] as BranchNode[];
  const byName = new Map(filteredBranches.value.map((b) => [b.name, b]));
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

const compareSummaryParts = computed(() =>
  compareInfos.value.map((r) => {
    const bits: string[] = [];
    if (r.ahead) bits.push(`↑${r.ahead}`);
    if (r.behind) bits.push(`↓${r.behind}`);
    if (!bits.length) bits.push("齐平");
    return `vs ${r.name} ${bits.join(" ")}`;
  }),
);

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

/** 对比分支着色：主线用 accent，其余按名称稳定轮换。 */
function tipToneClass(name: string): string {
  if (name === selected.value?.name) return "tone-current";
  const palette = ["tone-a", "tone-b", "tone-c", "tone-d", "tone-e"];
  let h = 0;
  for (let i = 0; i < name.length; i += 1) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return palette[h % palette.length]!;
}

const graphRows = computed(() => {
  try {
    return layoutCommitGraph(
      commits.value.map((c) => ({
        hash: c.hash,
        parents: c.parents ?? [],
      })),
    );
  } catch {
    return [] as GraphRow[];
  }
});

const commitRows = computed(() => {
  const byHash = new Map(graphRows.value.map((row) => [row.hash, row]));
  return commits.value.map((commit) => ({
    commit,
    graph: byHash.get(commit.hash) ?? {
      hash: commit.hash,
      lane: 0,
      laneCount: 1,
      edges: [] as GraphRow["edges"],
    },
  }));
});

const graphWidth = computed(() => {
  let max = 1;
  for (const row of graphRows.value) max = Math.max(max, row.laneCount);
  return Math.max(max, 1) * LANE_W + 8;
});

function laneX(lane: number): number {
  return 6 + lane * LANE_W + LANE_W / 2;
}

/** Polyline points: enter from top, meet at mid, exit to bottom lane. */
function edgePoints(fromLane: number, toLane: number): string {
  const x1 = laneX(fromLane);
  const x2 = laneX(toLane);
  const mid = ROW_H / 2;
  return `${x1},0 ${x1},${mid} ${x2},${mid} ${x2},${ROW_H}`;
}

const pickedSet = computed(() => new Set(pickedHashes.value));
const pickedCount = computed(() => pickedHashes.value.length);

const currentBranchName = computed(
  () => store.activeProject?.branch || branches.value.find((b) => b.isCurrent)?.name || "HEAD",
);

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
  const branch = menuBranch.value;
  if (!branch) return [];
  const opts: DropdownOption[] = [];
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
  opts.push({ type: "divider", key: "d0" });
  if (branch.isRemote) {
    // 远程：同步 / 基于此创建 优先，变基与设上游次之
    opts.push(
      menuItem({
        label: "拉取最新",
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
    return opts;
  }
  // 本地：切换 → 同步（更新/推送）→ 分支管理 → 上游配置
  if (!branch.isCurrent) {
    opts.push(
      menuItem({
        label: "切换到此分支…",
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
  }
  opts.push({ type: "divider", key: "d2" });
  if (branch.upstream) {
    opts.push(
      menuItem({
        label: `上游：${branch.upstream}`,
        key: "upstream-info",
        icon: LinkOutline,
        tone: "faint",
        disabled: true,
      }),
    );
  } else {
    opts.push(
      menuItem({
        label: "设置上游…",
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
  closeInspector();
  const extras = store
    .getCompareBranches(project.repoKey)
    .filter((n) => n && n !== branchName)
    .slice(0, MAX_COMPARE);
  try {
    // 仅轻量 log，不预拉 show/patch；超时避免一直转圈
    const rows = await Promise.race([
      api.listCommits(project.path, 80, branchName, extras),
      new Promise<never>((_, reject) => {
        window.setTimeout(() => reject(new Error("加载提交超时，请重试")), 20_000);
      }),
    ]);
    if (seq !== historyReqId) return;
    commits.value = rows.map((c) => {
      const raw = c.parents as unknown;
      const parents = Array.isArray(raw)
        ? raw.filter((p): p is string => typeof p === "string" && p.length > 0)
        : typeof raw === "string"
          ? raw.split(/\s+/).filter(Boolean)
          : [];
      return { ...c, parents };
    });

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
    } catch {
      if (seq !== historyReqId) return;
      headTip.value = null;
      compareInfos.value = [];
    }
  } catch (e) {
    if (seq !== historyReqId) return;
    commits.value = [];
    headTip.value = null;
    compareInfos.value = [];
    message.error(String(e));
  } finally {
    if (seq === historyReqId) historyLoading.value = false;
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

function onBranchContext({ event, branch }: { event: MouseEvent; branch: BranchInfo }) {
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

function onMenuSelect(key: string | number) {
  const branch = menuBranch.value;
  menuShow.value = false;
  if (!branch) return;
  if (key === "favorite") {
    void onToggleFavorite(branch);
    return;
  }
  if (key === "checkout") checkout(branch.name);
  if (key === "rebase") confirmRebaseOnto(branch);
  if (key === "new-from") openCreate(branch.name);
  if (key === "rename") openRename(branch);
  if (key === "update") void runUpdateBranch(branch);
  if (key === "update-pick") {
    updateFromTarget.value =
      guessDefaultRemoteFor(branch.name) ?? remoteBranchOptions.value[0]?.value ?? null;
    updateFromShow.value = true;
  }
  if (key === "push") {
    pushMode.value = "pick";
    pushBranch.value = branch.name;
    pushShow.value = true;
  }
  if (key === "set-upstream") {
    upstreamTarget.value = remoteBranchOptions.value[0]?.value ?? null;
    setUpstreamShow.value = true;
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

async function confirmSetUpstream() {
  const project = store.activeProject;
  const branch = menuBranch.value;
  if (!project || !branch || !upstreamTarget.value) return;
  try {
    await api.setUpstream(project.path, branch.name, upstreamTarget.value);
    message.success(`已设置上游 ${upstreamTarget.value}`);
    setUpstreamShow.value = false;
    await reload();
    await store.refreshActiveProject();
  } catch (e) {
    message.error(String(e));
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
  branches.value = await api.listBranches(project.path);
  if (opts.resetCollapse) {
    collapsed.value = {};
  }
  initCollapse(localTree.value);
  initCollapse(remoteTree.value, { collapseAll: true });

  const current = branches.value.find((b) => b.isCurrent) ?? branches.value[0] ?? null;
  if (keepName) {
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

function checkout(name: string) {
  dialog.warning({
    title: "切换分支",
    content: `确定切换到「${name}」？未提交的改动可能导致冲突或丢失。`,
    positiveText: "切换",
    negativeText: "取消",
    onPositiveClick: async () => {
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
    },
  });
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
  createName.value = q && !branches.value.some((b) => b.name === q) ? q : "";
  createCheckout.value = false;
  createShow.value = true;
}

function openRename(branch: BranchInfo) {
  renameName.value = branch.name;
  renameShow.value = true;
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
    selected.value = null;
    branchFilter.value = "";
    headTip.value = null;
    compareInfos.value = [];
    void reload();
  },
  { immediate: true },
);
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
      <p class="hint">筛选分支 · 新建基于选定分支 · 右键可重命名 / 从此创建</p>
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
              @toggle="toggle"
              @select="selectBranch"
              @contextmenu="onBranchContext"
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
            @toggle="toggle"
            @select="selectBranch"
            @contextmenu="onBranchContext"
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
            @toggle="toggle"
            @select="selectBranch"
            @contextmenu="onBranchContext"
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
          <span v-else class="head-hint">单击查看详情 · 右键查看变更 · ⌘/Ctrl 多选 · Shift 范围</span>
        </div>
        <div v-if="selected" class="compare-row">
          <span
            v-for="r in compareInfos"
            :key="r.name"
            class="compare-chip"
            :class="tipToneClass(r.name)"
            :title="`vs ${r.name}：↑${r.ahead} ↓${r.behind} · 点击查看总和变更`"
            role="button"
            @click="openRangeAgainst(r.name)"
          >
            <span class="chip-name">{{ r.name }}</span>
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
          <span v-if="compareSummaryParts.length" class="compare-summary">
            {{ compareSummaryParts.join(" · ") }}
          </span>
        </div>
      </div>
      <div class="history-body">
        <div v-if="historyLoading" class="history-loading">加载提交…</div>
        <div v-else class="commit-list">
            <button
              v-for="({ commit: c, graph }, index) in commitRows"
              :key="c.hash"
              type="button"
              class="commit-row"
              :class="{
                active: activeCommitHash === c.hash,
                picked: isPicked(c.hash),
                'has-tips': tipLabelsFor(c.hash).length > 0,
              }"
              :title="c.subject"
              @click="onCommitClick(c, index, $event)"
              @contextmenu="onCommitContext(c, index, $event)"
            >
              <span class="graph" :style="{ width: `${graphWidth}px` }">
                <svg
                  class="graph-svg"
                  :width="graphWidth"
                  :height="ROW_H"
                  :viewBox="`0 0 ${graphWidth} ${ROW_H}`"
                  aria-hidden="true"
                >
                  <polyline
                    v-for="(e, i) in graph.edges"
                    :key="`${c.hash}-e-${i}`"
                    class="graph-edge"
                    fill="none"
                    :points="edgePoints(e.fromLane, e.toLane)"
                  />
                  <circle
                    class="graph-dot"
                    :class="{ tip: tipLabelsFor(c.hash).length > 0 }"
                    :cx="laneX(graph.lane)"
                    :cy="ROW_H / 2"
                    :r="tipLabelsFor(c.hash).length ? DOT_R + 1 : DOT_R"
                  />
                </svg>
              </span>
              <span class="hash">{{ c.shortHash }}</span>
              <span class="tip-tags">
                <span
                  v-for="t in tipLabelsFor(c.hash)"
                  :key="t"
                  class="tip-tag"
                  :class="tipToneClass(t)"
                >
                  {{ t }}
                </span>
              </span>
              <span class="subject">{{ c.subject }}</span>
              <span class="meta">{{ c.author }} · {{ c.relativeTime }}</span>
            </button>
            <div v-if="!commits.length" class="empty">暂无提交</div>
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

    <NDropdown
      placement="bottom-start"
      trigger="manual"
      :x="menuX"
      :y="menuY"
      :show="menuShow"
      :options="menuOptions"
      @select="onMenuSelect"
      @clickoutside="menuShow = false"
      @update:show="(v: boolean) => (menuShow = v)"
    />

    <NDropdown
      placement="bottom-start"
      trigger="manual"
      :x="commitMenuX"
      :y="commitMenuY"
      :show="commitMenuShow"
      :options="commitMenuOptions"
      @select="onCommitMenuSelect"
      @clickoutside="commitMenuShow = false"
      @update:show="(v: boolean) => (commitMenuShow = v)"
    />

    <RemotesModal v-model:show="remotesShow" @changed="reload" />
    <PushModal
      v-model:show="pushShow"
      :mode="pushMode"
      :branch-name="pushBranch"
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
            placeholder="如 feature/login"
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
      title="设置上游"
      positive-text="确定"
      negative-text="取消"
      @positive-click="confirmSetUpstream"
    >
      <p class="upstream-hint">
        为本地分支
        <strong>{{ menuBranch?.name }}</strong>
        选择远程跟踪分支：
      </p>
      <NSelect
        v-model:value="upstreamTarget"
        :options="remoteBranchOptions"
        filterable
        placeholder="如 origin/main"
      />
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
        在提交图中标注所选分支 tip，并显示 ahead / behind。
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
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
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
  gap: 6px;
  min-width: 0;
}

.compare-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 220px;
  padding: 1px 2px 1px 8px;
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 11px;
  font-family: var(--mono);
  font-weight: 600;
  cursor: pointer;
}

.compare-chip.tone-a,
.tip-tag.tone-a {
  color: var(--info);
  background: var(--info-soft);
  border-color: color-mix(in srgb, var(--info) 22%, transparent);
}

.compare-chip.tone-b,
.tip-tag.tone-b {
  color: var(--warn);
  background: var(--warn-soft);
  border-color: color-mix(in srgb, var(--warn) 22%, transparent);
}

.compare-chip.tone-c,
.tip-tag.tone-c {
  color: var(--ok);
  background: var(--ok-soft);
  border-color: color-mix(in srgb, var(--ok) 22%, transparent);
}

.compare-chip.tone-d,
.tip-tag.tone-d {
  color: #7a4fb3;
  background: #efe8f8;
  border-color: color-mix(in srgb, #7a4fb3 22%, transparent);
}

.compare-chip.tone-e,
.tip-tag.tone-e {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  border-color: color-mix(in srgb, var(--danger) 22%, transparent);
}

.chip-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chip-x {
  border: none;
  background: transparent;
  color: inherit;
  opacity: 0.55;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 2px 6px;
  border-radius: 999px;
}

.chip-x:hover {
  opacity: 1;
  background: color-mix(in srgb, currentColor 12%, transparent);
}

.compare-add {
  font-weight: 600;
  font-size: 14px;
  min-width: 28px;
  color: var(--text-dim);
}

.compare-summary {
  font-size: 11px;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
  margin-left: 4px;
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
  background: var(--bg-panel);
  padding: 8px;
  min-height: 0;
  box-sizing: border-box;
}

.commit-row {
  display: grid;
  grid-template-columns: auto 72px auto minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 10px;
  width: 100%;
  border: none;
  background: transparent;
  text-align: left;
  padding: 0 12px;
  height: 36px;
  border-radius: var(--radius);
  cursor: pointer;
  color: var(--text);
  box-sizing: border-box;
}

.commit-row:hover {
  background: var(--bg-hover);
}

.commit-row.active {
  background: var(--accent-soft);
}

.commit-row.picked {
  background: var(--accent-soft);
  box-shadow: inset 3px 0 0 var(--accent);
}

.commit-row.picked.active {
  background: var(--accent-soft);
}

.graph {
  display: flex;
  align-items: stretch;
  flex-shrink: 0;
  height: 36px;
  margin-left: -4px;
}

.graph-svg {
  display: block;
  overflow: visible;
}

.graph-edge {
  stroke: var(--accent);
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.55;
}

.graph-dot {
  fill: var(--accent);
  stroke: var(--bg-panel);
  stroke-width: 1.5;
}

.graph-dot.tip {
  fill: var(--accent-deep);
  stroke-width: 2;
}

.commit-row:hover .graph-dot,
.commit-row.active .graph-dot {
  fill: var(--accent-deep);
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
  max-width: 220px;
}

.tip-tag {
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10px;
  font-family: var(--mono);
  font-weight: 700;
  line-height: 1.4;
  border: 1px solid transparent;
}

.tip-tag.tone-current {
  color: var(--accent-deep);
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 28%, transparent);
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
</style>
