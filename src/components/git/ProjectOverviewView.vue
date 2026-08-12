<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { NButton, useMessage } from "naive-ui";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import type { CommitItem } from "../../types";
import { useAutoRefreshOnFocus } from "../../composables/useAutoRefreshOnFocus";
import { openCommitSession } from "../../utils/changeSession";
import { presentConflictPause } from "../../utils/conflictFlow";

const store = useAppStore();
const message = useMessage();

const project = computed(() => store.activeProject);
const summary = computed(() => project.value?.summary);

const lastCommit = ref<CommitItem | null>(null);
const lastCommitLoading = ref(false);
const lastCommitError = ref<string | null>(null);
const refreshing = ref(false);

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

const statusTone = computed(() => {
  const s = summary.value;
  if (!s) return "ok";
  if (s.conflicted) return "danger";
  if (s.op && s.op !== "none") return "warn";
  if (!s.dirty && !s.ahead && !s.behind) return "ok";
  if (s.dirty || s.ahead) return "warn";
  return "sync";
});

const statusTitle = computed(() => {
  const s = summary.value;
  if (!s) return "—";
  if (s.conflicted) return s.op && s.op !== "none" ? `冲突 · ${s.op}` : "冲突";
  if (s.op && s.op !== "none") return `进行中 · ${s.op}`;
  if (!s.dirty && !s.ahead && !s.behind) return "工作区干净";
  if (s.dirty) {
    const n = s.stagedCount + s.unstagedCount;
    return `有未提交变更 · ${n}`;
  }
  return "与上游不同步";
});

const statusDetail = computed(() => {
  const s = summary.value;
  if (!s) return "";
  const parts: string[] = [];
  if (s.stagedCount) parts.push(`已暂存 ${s.stagedCount}`);
  if (s.unstagedCount) parts.push(`未暂存 ${s.unstagedCount}`);
  if (s.ahead) parts.push(`领先上游 ${s.ahead}`);
  if (s.behind) parts.push(`落后上游 ${s.behind}`);
  if (s.upstream) parts.push(s.upstream);
  else if (!s.conflicted && (!s.op || s.op === "none")) parts.push("未设置上游");
  return parts.join(" · ");
});

const goChangesPrimary = computed(
  () =>
    !!summary.value?.dirty ||
    !!summary.value?.conflicted ||
    opInProgress.value,
);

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
    await loadLastCommit();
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
    <header class="identity">
      <div class="titles">
        <h2>{{ project.name }}</h2>
        <p class="path mono" :title="project.path">{{ project.path }}</p>
      </div>
      <div class="badges">
        <span class="badge branch">{{ project.branch || "—" }}</span>
        <span v-if="project.isWorktree" class="badge muted">worktree</span>
        <span
          v-if="project.remoteLabel"
          class="badge muted"
          :title="project.remoteKey || undefined"
        >
          {{ project.remoteLabel }}
        </span>
      </div>
    </header>

    <section class="card status" :class="statusTone">
      <div class="card-head">
        <span class="label">当前状态</span>
        <span class="pill" :class="statusTone">{{ statusTitle }}</span>
      </div>
      <p v-if="statusDetail" class="detail">{{ statusDetail }}</p>
      <div class="actions">
        <NButton
          :type="goChangesPrimary ? 'primary' : 'default'"
          size="small"
          @click="goChanges"
        >
          查看变更
        </NButton>
        <NButton
          v-if="opInProgress"
          size="small"
          secondary
          @click="resumeConflictOp"
        >
          {{ opResumeLabel }}
        </NButton>
      </div>
    </section>

    <section class="card commit">
      <div class="card-head">
        <span class="label">最近提交</span>
        <span v-if="lastCommitLoading" class="hint">加载中…</span>
      </div>
      <button
        v-if="lastCommit"
        type="button"
        class="commit-row"
        @click="openLastCommit"
      >
        <span class="hash mono">{{ lastCommit.shortHash }}</span>
        <span class="subject">{{ lastCommit.subject }}</span>
        <span class="meta">
          {{ lastCommit.author }} · {{ lastCommit.relativeTime }}
        </span>
      </button>
      <p v-else-if="lastCommitError" class="empty warn">{{ lastCommitError }}</p>
      <p v-else-if="!lastCommitLoading" class="empty">尚无提交</p>
    </section>
  </div>
</template>

<style scoped>
.overview {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 28px 32px;
  background: var(--bg-panel);
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.identity {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px 16px;
}

.titles {
  min-width: 0;
  flex: 1 1 240px;
}

h2 {
  margin: 0 0 6px;
  font-size: 18px;
  letter-spacing: -0.01em;
}

.path {
  margin: 0;
  color: var(--text-dim);
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  flex-shrink: 0;
}

.badge {
  font-family: var(--mono);
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 4px;
}

.badge.branch {
  color: var(--accent-deep);
  background: var(--accent-soft);
}

.badge.muted {
  color: var(--text-dim);
  background: var(--bg-muted);
}

.card {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 14px 16px;
  background: var(--bg-editor);
  max-width: 720px;
}

.card-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}

.label {
  font-size: 11px;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--text-faint);
  font-weight: 600;
}

.hint {
  font-size: 12px;
  color: var(--text-faint);
}

.pill {
  display: inline-flex;
  font-size: 12px;
  font-weight: 500;
  padding: 2px 8px;
  border-radius: 4px;
  background: var(--warn-soft);
  color: var(--warn);
}

.pill.ok {
  background: var(--ok-soft);
  color: var(--ok);
}

.pill.warn {
  background: var(--warn-soft);
  color: var(--warn);
}

.pill.danger {
  background: var(--danger-soft);
  color: var(--danger);
}

.pill.sync {
  background: var(--bg-muted);
  color: var(--text-dim);
}

.detail {
  margin: 0 0 12px;
  font-size: 13px;
  color: var(--text-dim);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.commit-row {
  display: grid;
  grid-template-columns: auto 1fr;
  grid-template-rows: auto auto;
  column-gap: 10px;
  row-gap: 4px;
  width: 100%;
  margin: 0;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: var(--bg-muted);
  text-align: left;
  cursor: pointer;
  color: inherit;
  font: inherit;
}

.commit-row:hover {
  border-color: var(--border);
  background: var(--bg-hover);
}

.hash {
  grid-row: 1;
  grid-column: 1;
  font-size: 12px;
  color: var(--accent-deep);
}

.subject {
  grid-row: 1;
  grid-column: 2;
  font-size: 13.5px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meta {
  grid-row: 2;
  grid-column: 1 / -1;
  font-size: 12px;
  color: var(--text-faint);
}

.mono {
  font-family: var(--mono);
}

.empty {
  margin: 0;
  font-size: 13px;
  color: var(--text-faint);
}

.empty.warn {
  color: var(--warn);
}
</style>
