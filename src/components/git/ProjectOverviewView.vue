<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { NButton, useDialog } from "naive-ui";
import { useNotify } from "../../composables/useNotify";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import type { CommitItem, ProjectGitSummary, WorktreeInfo } from "../../types";
import { useAutoRefreshOnFocus } from "../../composables/useAutoRefreshOnFocus";
import { openCommitSession } from "../../utils/changeSession";
import { presentConflictPause } from "../../utils/conflictFlow";
import { isUnderRoot, normalizePath, pathBasename } from "../../utils/repoPath";

const store = useAppStore();
const message = useNotify();
const dialog = useDialog();

const project = computed(() => store.activeProject);
const summary = computed(() => project.value?.summary);

const lastCommit = ref<CommitItem | null>(null);
const lastCommitLoading = ref(false);
const lastCommitError = ref<string | null>(null);
const refreshing = ref(false);
const worktrees = ref<WorktreeInfo[]>([]);
const worktreesError = ref<string | null>(null);
const worktreesLoading = ref(false);

const onOverviewTab = computed(
  () =>
    store.activeWorkspace?.mainView === "project-overview" &&
    !!store.activeProject &&
    store.changeBrowserMode !== "focus",
);

const opInProgress = computed(() => {
  const op = summary.value?.op;
  return !!op && op !== "none";
});

const opResumeLabel = computed(() => {
  const op = summary.value?.op;
  if (op === "rebase") return "继续处理变基";
  if (op === "merge") return "继续处理合并";
  if (op === "cherry-pick") return "继续拣选";
  return "继续处理冲突";
});

type Tone = "ok" | "warn" | "danger" | "sync";

function toneOf(s: ProjectGitSummary | undefined): Tone {
  if (!s) return "ok";
  if (s.conflicted) return "danger";
  if (s.op && s.op !== "none") return "warn";
  if (!s.dirty && !s.ahead && !s.behind) return "ok";
  if (s.dirty || s.ahead) return "warn";
  return "sync";
}

const statusTone = computed(() => toneOf(summary.value));

/** 页面主结论：一眼说明「现在怎样」。 */
const headline = computed(() => {
  const s = summary.value;
  if (!s) return "—";
  if (s.conflicted) {
    if (s.op === "rebase") return "变基遇到冲突";
    if (s.op === "merge") return "合并遇到冲突";
    if (s.op === "cherry-pick") return "拣选遇到冲突";
    return "工作区存在冲突";
  }
  if (s.op === "rebase") return "变基进行中";
  if (s.op === "merge") return "合并进行中";
  if (s.op === "cherry-pick") return "拣选进行中";
  if (s.dirty) return "有未提交的变更";
  if (s.behind && s.ahead) return "与上游分叉";
  if (s.behind) return "落后于上游";
  if (s.ahead) return "领先于上游";
  return "工作区干净";
});

/**
 * 支撑主结论的事实句：只写计数与跟踪关系，不重复结论本身。
 * 例：`未暂存 12 个文件 · 跟踪 origin/main`
 */
const factLine = computed(() => {
  const s = summary.value;
  if (!s) return "";

  const parts: string[] = [];

  if (s.conflicted) {
    parts.push("解决冲突后可继续");
  } else if (s.op && s.op !== "none") {
    parts.push("操作尚未完成");
  } else {
    if (s.stagedCount > 0) parts.push(`已暂存 ${s.stagedCount} 个文件`);
    if (s.unstagedCount > 0) parts.push(`未暂存 ${s.unstagedCount} 个文件`);
  }

  if (s.ahead > 0 && s.behind > 0) {
    parts.push(`领先 ${s.ahead} · 落后 ${s.behind}`);
  } else if (s.ahead > 0) {
    parts.push(`可推送 ${s.ahead} 个提交`);
  } else if (s.behind > 0) {
    parts.push(`可拉取 ${s.behind} 个提交`);
  }

  if (s.upstream) {
    parts.push(`跟踪 ${s.upstream}`);
  } else if (!s.conflicted && (!s.op || s.op === "none")) {
    parts.push("未设置上游");
  }

  return parts.join(" · ");
});

const goChangesPrimary = computed(
  () =>
    !!summary.value?.dirty ||
    !!summary.value?.conflicted ||
    opInProgress.value,
);

/** 概览卡片上的计数：已暂存 / 未暂存 / 领先 / 落后。 */
const metrics = computed(() => {
  const s = summary.value;
  if (!s) return [];
  return [
    { key: "staged", label: "已暂存", value: s.stagedCount },
    { key: "unstaged", label: "未暂存", value: s.unstagedCount },
    { key: "ahead", label: "领先", value: s.ahead },
    { key: "behind", label: "落后", value: s.behind },
  ];
});

async function loadWorktrees() {
  const p = project.value;
  if (!p) {
    worktrees.value = [];
    return;
  }
  worktreesLoading.value = true;
  worktreesError.value = null;
  try {
    worktrees.value = await api.listWorktrees(p.path);
  } catch (e) {
    worktrees.value = [];
    worktreesError.value = String(e);
  } finally {
    worktreesLoading.value = false;
  }
}

function wtRole(w: WorktreeInfo): string {
  if (w.prunable) return "可清理";
  if (w.isCurrent) return "当前";
  if (w.isMain) return "主工作树";
  const root = store.activeWorkspace?.rootPath;
  if (root && isUnderRoot(root, w.path)) return "已挂载";
  const linked = store.activeWorkspace?.projects.some(
    (p) => normalizePath(p.path) === normalizePath(w.path),
  );
  return linked ? "已挂载" : "未挂载";
}

const hasPrunable = computed(() => worktrees.value.some((w) => w.prunable));

async function openWorktree(w: WorktreeInfo) {
  if (w.prunable) return;
  try {
    await store.openOrLinkWorktree(w.path);
  } catch (e) {
    message.error(String(e));
  }
}

function createSiblingWorktree() {
  const p = project.value;
  if (!p) return;
  store.openAddProject({ sourcePath: p.path, branch: p.branch });
}

async function linkWorktree(w: WorktreeInfo) {
  try {
    await store.linkExistingProject(w.path);
  } catch (e) {
    message.error(String(e));
  }
}

async function pruneWorktrees() {
  const p = project.value;
  if (!p) return;
  try {
    await store.pruneRepoWorktrees(p.path);
    await loadWorktrees();
  } catch (e) {
    message.error(String(e));
  }
}

function confirmRemoveWorktree(w: WorktreeInfo) {
  if (w.isMain) {
    message.warning("不能删除主工作树");
    return;
  }
  if (w.locked) {
    const reason = w.lockReason ? `：${w.lockReason}` : "";
    message.warning(`该 worktree 已锁定${reason}`);
    return;
  }
  const linked = store.activeWorkspace?.projects.find(
    (p) => normalizePath(p.path) === normalizePath(w.path),
  );
  const dirty = !!(linked?.summary.dirty || linked?.summary.conflicted);
  const name = pathBasename(w.path);
  dialog.warning({
    title: "删除 Worktree",
    content: dirty
      ? `「${name}」有未提交改动。强制删除将丢弃该工作树上的未提交改动。`
      : `确定删除 worktree「${name}」？会从磁盘移除该目录。`,
    positiveText: dirty ? "强制删除" : "删除",
    negativeText: "取消",
    onPositiveClick: async () => {
      const p = project.value;
      if (!p) return;
      try {
        await store.removeWorktreeFromRepo(p.path, w.path, dirty);
        await loadWorktrees();
      } catch (e) {
        const msg = String(e);
        if (!dirty && msg.includes("未提交")) {
          dialog.warning({
            title: "工作区不干净",
            content: `${msg}\n\n仍要强制删除吗？`,
            positiveText: "强制删除",
            negativeText: "取消",
            onPositiveClick: async () => {
              try {
                await store.removeWorktreeFromRepo(p.path, w.path, true);
                await loadWorktrees();
              } catch (e2) {
                message.error(String(e2));
              }
            },
          });
          return;
        }
        message.error(msg);
      }
    },
  });
}

async function loadLastCommit() {
  const p = project.value;
  if (!p) {
    lastCommit.value = null;
    return;
  }
  lastCommitLoading.value = true;
  lastCommitError.value = null;
  try {
    const items = await api.listCommits(p.path, 1);
    lastCommit.value = items[0] ?? null;
  } catch (e) {
    lastCommit.value = null;
    lastCommitError.value = String(e);
  } finally {
    lastCommitLoading.value = false;
  }
}

async function refresh() {
  if (!project.value || refreshing.value) return;
  refreshing.value = true;
  try {
    await store.refreshActiveProject();
    await Promise.all([loadLastCommit(), loadWorktrees()]);
  } catch (e) {
    message.error(String(e));
  } finally {
    refreshing.value = false;
  }
}

function goChanges() {
  store.setMainView("changes");
}

async function resumeConflictOp() {
  store.clearConflictOverviewDeferred();
  try {
    await presentConflictPause(store);
  } catch (e) {
    message.error(String(e));
  }
}

async function openLastCommit() {
  const c = lastCommit.value;
  if (!c) return;
  try {
    await openCommitSession(store, c, { mode: "focus" });
  } catch (e) {
    message.error(String(e));
  }
}

watch(
  () => project.value?.path,
  () => {
    void loadLastCommit();
    void loadWorktrees();
  },
  { immediate: true },
);

watch(
  () => store.activeWorkspace?.mainView,
  (v) => {
    if (v === "project-overview") void refresh();
  },
);

useAutoRefreshOnFocus(() => refresh(), { enabled: onOverviewTab });
</script>

<template>
  <div v-if="project" class="overview">
    <div class="stack">
      <section class="card hero" :class="statusTone">
        <p class="eyebrow">当前状态</p>
        <h2 class="headline">{{ headline }}</h2>
        <p v-if="factLine" class="facts">{{ factLine }}</p>
        <div v-if="metrics.length" class="metrics">
          <div v-for="m in metrics" :key="m.key" class="metric">
            <span class="metric-value">{{ m.value }}</span>
            <span class="metric-label">{{ m.label }}</span>
          </div>
        </div>
        <div class="actions">
          <NButton
            v-if="opInProgress"
            type="primary"
            size="medium"
            @click="resumeConflictOp"
          >
            {{ opResumeLabel }}
          </NButton>
          <NButton
            :type="opInProgress ? 'default' : goChangesPrimary ? 'primary' : 'default'"
            size="medium"
            @click="goChanges"
          >
            查看变更
          </NButton>
        </div>
      </section>

      <section class="card recent">
        <p class="eyebrow">最近提交</p>
        <button
          v-if="lastCommit"
          type="button"
          class="commit"
          @click="openLastCommit"
        >
          <span class="commit-subject">{{ lastCommit.subject }}</span>
          <span class="commit-meta">
            <span class="hash mono">{{ lastCommit.shortHash }}</span>
            <span class="sep" aria-hidden="true">·</span>
            <span>{{ lastCommit.author }}</span>
            <span class="sep" aria-hidden="true">·</span>
            <span>{{ lastCommit.relativeTime }}</span>
          </span>
        </button>
        <p v-else-if="lastCommitLoading" class="muted">加载中…</p>
        <p v-else-if="lastCommitError" class="muted warn">{{ lastCommitError }}</p>
        <p v-else class="muted">尚无提交</p>
      </section>

      <section class="card worktrees">
        <div class="card-head">
          <p class="eyebrow">本仓库工作树</p>
          <div class="card-actions">
            <NButton size="tiny" @click="createSiblingWorktree">新建</NButton>
            <NButton v-if="hasPrunable" size="tiny" @click="pruneWorktrees">清理失效</NButton>
          </div>
        </div>
        <p v-if="worktreesLoading" class="muted">加载中…</p>
        <p v-else-if="worktreesError" class="muted warn">{{ worktreesError }}</p>
        <p v-else-if="!worktrees.length" class="muted">未能列出 worktree</p>
        <ul v-else class="wt-list">
          <li v-for="w in worktrees" :key="w.path" class="wt-row">
            <div class="wt-main">
              <span class="wt-name">{{ pathBasename(w.path) }}</span>
              <span class="wt-branch">{{ w.branch || (w.prunable ? "—" : "detached") }}</span>
              <span class="wt-tags">
                <span class="tag">{{ wtRole(w) }}</span>
                <span v-if="w.locked" class="tag warn">locked</span>
              </span>
            </div>
            <div class="wt-ops">
              <button
                v-if="!w.isCurrent && !w.prunable && wtRole(w) === '未挂载'"
                type="button"
                class="text-btn"
                @click="linkWorktree(w)"
              >
                添加到 Workspace
              </button>
              <button
                v-else-if="!w.isCurrent && !w.prunable"
                type="button"
                class="text-btn"
                @click="openWorktree(w)"
              >
                打开
              </button>
              <button
                v-if="!w.isMain && !w.prunable"
                type="button"
                class="text-btn danger"
                :disabled="w.locked"
                @click="confirmRemoveWorktree(w)"
              >
                删除
              </button>
            </div>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>

<style scoped>
.overview {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 28px 32px 48px;
  background: var(--bg-window);
}

.stack {
  max-width: 720px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.card {
  position: relative;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-soft);
  padding: 22px 24px;
}

.hero {
  padding-left: 26px;
}

.hero::before {
  content: "";
  position: absolute;
  left: 0;
  top: 16px;
  bottom: 16px;
  width: 3px;
  border-radius: 0 2px 2px 0;
  background: var(--border);
}

.hero.ok {
  background: color-mix(in srgb, var(--ok-soft) 45%, var(--bg-panel));
}

.hero.ok::before {
  background: var(--ok);
}

.hero.warn {
  background: color-mix(in srgb, var(--warn-soft) 40%, var(--bg-panel));
}

.hero.warn::before {
  background: var(--warn);
}

.hero.danger {
  background: color-mix(in srgb, var(--danger-soft) 42%, var(--bg-panel));
}

.hero.danger::before {
  background: var(--danger);
}

.hero.sync::before {
  background: var(--info);
}

.eyebrow {
  margin: 0 0 8px;
  font-size: 11px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-faint);
  font-weight: 600;
}

.hero .headline {
  margin: 0;
  font-size: 26px;
  font-weight: 650;
  letter-spacing: -0.02em;
  line-height: 1.25;
  color: var(--text);
}

.hero.ok .headline {
  color: var(--ok);
}

.hero.warn .headline {
  color: var(--warn);
}

.hero.danger .headline {
  color: var(--danger);
}

.hero.sync .headline {
  color: var(--text-dim);
}

.facts {
  margin: 10px 0 0;
  font-size: 14px;
  line-height: 1.5;
  color: var(--text-dim);
}

.metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin-top: 18px;
}

.metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 12px;
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--bg-panel) 72%, transparent);
  border: 1px solid var(--border-subtle);
}

.metric-value {
  font-size: 20px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.03em;
  line-height: 1.15;
  color: var(--text);
}

.metric-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-faint);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 18px;
}

.commit {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  width: calc(100% + 24px);
  margin: 0 -12px;
  padding: 10px 12px;
  border: none;
  border-radius: var(--radius);
  background: transparent;
  text-align: left;
  cursor: pointer;
  color: inherit;
  font: inherit;
}

.commit:hover {
  background: var(--bg-hover);
}

.commit:hover .commit-subject {
  color: var(--accent-deep);
}

.commit-subject {
  font-size: 15px;
  font-weight: 550;
  line-height: 1.35;
  color: var(--text);
  transition: color 0.12s ease;
}

.commit-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--text-faint);
}

.hash {
  color: var(--accent-deep);
}

.sep {
  color: var(--border);
}

.mono {
  font-family: var(--mono);
}

.muted {
  margin: 0;
  font-size: 13px;
  color: var(--text-faint);
}

.muted.warn {
  color: var(--warn);
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}

.card-head .eyebrow {
  margin: 0;
}

.card-actions {
  display: flex;
  gap: 6px;
}

.wt-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.wt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 4px;
  border-radius: var(--radius);
}

.wt-row:hover {
  background: var(--bg-hover);
}

.wt-main {
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
}

.wt-name {
  font-weight: 600;
  font-size: 13.5px;
}

.wt-branch {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--text-dim);
}

.wt-tags {
  display: flex;
  gap: 4px;
}

.tag {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: var(--radius-pill);
  background: var(--bg-muted);
  color: var(--text-dim);
}

.tag.warn {
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 12%, transparent);
}

.wt-ops {
  display: flex;
  flex-shrink: 0;
  gap: 8px;
}

.text-btn {
  border: none;
  background: none;
  padding: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--accent-deep);
  cursor: pointer;
}

.text-btn:hover {
  color: var(--accent);
}

.text-btn.danger {
  color: var(--danger);
}

.text-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

@media (max-width: 640px) {
  .metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
