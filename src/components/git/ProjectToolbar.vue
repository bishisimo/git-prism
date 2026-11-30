<script setup lang="ts">
import { computed, ref } from "vue";
import { NButton, NDropdown, NIcon } from "naive-ui";
import { CloudDownloadOutline, ArrowDownOutline, ArrowUpOutline } from "@vicons/ionicons5";
import type { DropdownOption } from "naive-ui";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import PushModal from "./PushModal.vue";
import PushRejectedModal from "./PushRejectedModal.vue";
import RemotesModal from "./RemotesModal.vue";
import ProjectViewNav from "./ProjectViewNav.vue";
import type { PushOptions } from "../../types";
import { presentConflictPause } from "../../utils/conflictFlow";
import { useNotify } from "../../composables/useNotify";
import {
  buildPushPrompt,
  rebaseFinishedToast,
  shortErrorLine,
  shouldRecordPushFailure,
  type PushPrompt,
  type PushPromptActionId,
} from "../../utils/pushFailure";

const store = useAppStore();
const message = useNotify();
const pushShow = ref(false);
const pushMode = ref<"pick" | "force-with-lease" | "force">("pick");
const remotesShow = ref(false);
const rejectionShow = ref(false);
const rejectionPrompt = ref<PushPrompt | null>(null);
const rejectionBusy = ref(false);
const lastPushOpts = ref<PushOptions>({});

const project = computed(() => store.activeProject);
const summary = computed(() => project.value?.summary);
const git = computed(() => store.settings.git);

type ToolbarOp = "fetch" | "pull" | "push";
/** 进行中的获取 / 拉取 / 推送，按仓库路径记录。 */
const busy = ref<Record<string, ToolbarOp>>({});

function isBusy(action: ToolbarOp): boolean {
  const path = project.value?.path;
  return !!path && busy.value[path] === action;
}

function setBusy(path: string, action: ToolbarOp) {
  busy.value = { ...busy.value, [path]: action };
}

function clearBusy(path: string, action: ToolbarOp) {
  if (busy.value[path] !== action) return;
  const next = { ...busy.value };
  delete next[path];
  busy.value = next;
}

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

async function resumeConflictOp() {
  store.clearConflictOverviewDeferred();
  try {
    await presentConflictPause(store);
  } catch (e) {
    message.error(String(e));
  }
}

const hasUpstream = computed(() => !!summary.value?.upstream);
const canQuickPush = computed(
  () => !hasUpstream.value || (summary.value?.ahead ?? 0) > 0,
);
const pushDisabled = computed(() => {
  if (!project.value) return true;
  if (!hasUpstream.value) return false;
  return (summary.value?.ahead ?? 0) === 0;
});

const trackingLabel = computed(() => {
  if (!summary.value) return "";
  if (summary.value.upstream) return summary.value.upstream;
  return "未设置上游";
});

const pushMenu = computed<DropdownOption[]>(() => {
  const opts: DropdownOption[] = [
    { label: "推送到…", key: "pick" },
    { label: "管理远程仓库…", key: "remotes" },
    { type: "divider", key: "d1" },
  ];
  if (git.value.allowForceWithLease) {
    opts.push({ label: "安全强制推送…", key: "lease" });
  }
  if (git.value.allowForce) {
    opts.push({ label: "强制推送…", key: "force" });
  }
  return opts;
});

async function run(action: "fetch" | "pull") {
  const p = project.value;
  if (!p) return;
  const path = p.path;
  setBusy(path, action);
  try {
    if (action === "fetch") await api.fetch(path);
    if (action === "pull") await api.pull(path);
    await store.refreshProject(path);
    if (store.activeProject?.path === path) store.bumpRefsRevision();
    message.success(action === "fetch" ? "获取完成" : "拉取完成");
  } catch (e) {
    message.error(String(e));
  } finally {
    clearBusy(path, action);
  }
}

/** Resolve default remote: summary hint → origin → first listed. */
async function resolveDefaultRemote(projectPath: string): Promise<string | null> {
  const remotes = await api.listRemotes(projectPath);
  return (
    project.value?.summary.remoteShort ??
    remotes.find((r) => r.name === "origin")?.name ??
    remotes[0]?.name ??
    null
  );
}

/** Push to tracked upstream, or first-time `-u` to the default remote — no dialog. */
async function quickPush() {
  const p = project.value;
  if (!p) return;
  const path = p.path;
  setBusy(path, "push");
  const opts: PushOptions = {
    tags: git.value.pushTagsByDefault,
  };
  try {
    if (git.value.fetchBeforePush) {
      await api.fetch(path);
    }

    if (!hasUpstream.value) {
      const remote = await resolveDefaultRemote(p.path);
      if (!remote) {
        message.warning("尚未配置远程仓库，请先添加");
        remotesShow.value = true;
        return;
      }
      opts.remote = remote;
      opts.refspec = p.branch || "HEAD";
      opts.setUpstream = true;
    }

    await api.push(path, opts);
    message.success("推送完成");
    await store.refreshProject(path);
    if (store.activeProject?.path === path) store.bumpRefsRevision();
  } catch (e) {
    await presentPushFailure(e, opts);
  } finally {
    clearBusy(path, "push");
  }
}

/** 分类推送失败：能决策的走卡片，其余只 toast 一行。 */
async function presentPushFailure(error: unknown, opts: PushOptions) {
  const raw = String(error);
  lastPushOpts.value = { ...opts };
  try {
    await store.refreshActiveProject();
  } catch {
    /* 摘要刷新失败仍按已有状态分类 */
  }
  const p = store.activeProject;
  let reflogActions: string[] = [];
  if (p) {
    try {
      const log = await api.listReflog(p.path, 20, "HEAD");
      reflogActions = log.map((e) => e.action);
    } catch {
      reflogActions = [];
    }
  }
  const summary = p?.summary;
  const prompt = buildPushPrompt({
    raw,
    branch: p?.branch ?? null,
    upstream: summary?.upstream ?? null,
    ahead: summary?.ahead ?? 0,
    behind: summary?.behind ?? 0,
    reflogActions,
    allowForceWithLease: git.value.allowForceWithLease,
  });
  if (!prompt) {
    message.error(shortErrorLine(raw), { title: "推送失败", detail: raw });
    return;
  }
  if (shouldRecordPushFailure(prompt.kind)) {
    store.recordOpError({
      title: prompt.title,
      message: prompt.subtitle,
      detail: prompt.raw,
    });
  }
  pushShow.value = false;
  rejectionPrompt.value = prompt;
  rejectionShow.value = true;
}

async function onRejectionAction(id: PushPromptActionId) {
  const p = project.value;
  if (!p || rejectionBusy.value) return;
  const prompt = rejectionPrompt.value;
  const opts = lastPushOpts.value;

  if (id === "open-options") {
    rejectionShow.value = false;
    pushMode.value =
      git.value.allowForceWithLease && prompt?.kind !== "protected"
        ? "force-with-lease"
        : "pick";
    pushShow.value = true;
    return;
  }

  rejectionBusy.value = true;
  try {
    if (id === "fetch-retry") {
      await api.fetch(p.path);
      if (git.value.allowForceWithLease) {
        await api.push(p.path, { ...opts, forceWithLease: true, force: false });
        message.success("已安全强制推送");
      } else {
        message.success("获取完成");
      }
      rejectionShow.value = false;
      await store.refreshActiveProject();
      store.bumpRefsRevision();
      return;
    }

    if (id === "force-with-lease") {
      await api.fetch(p.path);
      await api.push(p.path, { ...opts, forceWithLease: true, force: false });
      message.success("已安全强制推送");
      rejectionShow.value = false;
      await store.refreshActiveProject();
      store.bumpRefsRevision();
      return;
    }

    if (id === "pull") {
      await api.pull(p.path);
      await api.push(p.path, opts);
      message.success("拉取并推送完成");
      rejectionShow.value = false;
      await store.refreshActiveProject();
      store.bumpRefsRevision();
      return;
    }

    if (id === "rebase-upstream") {
      const up = store.activeProject?.summary.upstream;
      if (!up) {
        message.warning("当前分支没有上游");
        return;
      }
      const result = await api.startRebase(p.path, up);
      rejectionShow.value = false;
      if (result.conflict) {
        message.info("变基暂停，需要处理冲突");
        await presentConflictPause(store);
        return;
      }
      message.success(result.message || rebaseFinishedToast(true));
      await store.refreshActiveProject();
      store.bumpRefsRevision();
    }
  } catch (e) {
    await presentPushFailure(e, opts);
  } finally {
    rejectionBusy.value = false;
  }
}

function onPushMenu(key: string | number) {
  if (key === "pick") {
    pushMode.value = "pick";
    pushShow.value = true;
    return;
  }
  if (key === "remotes") {
    remotesShow.value = true;
    return;
  }
  if (key === "lease") {
    pushMode.value = "force-with-lease";
    pushShow.value = true;
    return;
  }
  if (key === "force") {
    pushMode.value = "force";
    pushShow.value = true;
  }
}
</script>

<template>
  <div v-if="project" class="chrome">
    <div class="chrome-top">
      <div class="identity">

        <span class="name" :title="project.path">{{ project.name }}</span>
        <span class="branch" :title="trackingLabel">{{ project.branch || "—" }}</span>
      </div>
      <ProjectViewNav />
      <div class="actions">
        <NButton
          v-if="opInProgress"
          size="small"
          secondary
          class="op-resume"
          @click="resumeConflictOp"
        >
          {{ opResumeLabel }}
        </NButton>
        <NButton
          size="small"
          quaternary
          class="command-btn"
          :loading="isBusy('fetch')"
          title="获取远程更新"
          aria-label="获取远程更新"
          @click="run('fetch')"
        >
          <template #icon><NIcon :component="CloudDownloadOutline" /></template>
          <span class="action-label">获取</span>
        </NButton>
        <NButton
          size="small"
          quaternary
          class="command-btn"
          :class="{ 'has-incoming': summary?.behind }"
          :loading="isBusy('pull')"
          title="拉取当前分支"
          aria-label="拉取当前分支"
          @click="run('pull')"
        >
          <template #icon><NIcon :component="ArrowDownOutline" /></template>
          <span class="action-label">拉取</span>
        </NButton>
        <div class="push-group">
          <NButton
            size="small"
            quaternary
            class="command-btn"
            :class="{ 'has-outgoing': summary?.ahead }"
            :loading="isBusy('push')"
            :disabled="pushDisabled"
            :title="hasUpstream ? '推送到上游' : '推送到默认远程并设置上游'"
            @click="quickPush"
          >
            <template #icon><NIcon :component="ArrowUpOutline" /></template>
            <span class="action-label">推送</span><template v-if="summary?.ahead"> {{ summary.ahead }}</template>
          </NButton>
          <NDropdown trigger="click" :options="pushMenu" @select="onPushMenu">
            <NButton size="small" quaternary class="push-more" aria-label="推送选项">
              ▾
            </NButton>
          </NDropdown>
        </div>
      </div>
    </div>

    <PushModal
      v-model:show="pushShow"
      :mode="pushMode"
      @rejected="(p) => presentPushFailure(p.error, p.options)"
    />
    <PushRejectedModal
      v-model:show="rejectionShow"
      :prompt="rejectionPrompt"
      :busy="rejectionBusy"
      @action="onRejectionAction"
    />
    <RemotesModal v-model:show="remotesShow" />
  </div>
</template>

<style scoped>
.command-btn.has-outgoing { color: var(--status-outgoing); }
.command-btn.has-incoming { color: var(--status-incoming); }
.chrome {
  background: var(--bg-toolbar);
  border-bottom: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
}

.chrome-top {
  min-height: 44px;
  display: flex;
  align-items: center;
  padding: 0 10px;
  gap: 10px;
}

.identity {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  flex: 0 1 300px;
}

.repo-mark {
  width: 9px;
  height: 9px;
  border: 2px solid var(--accent);
  border-radius: 3px;
  transform: rotate(45deg);
  flex-shrink: 0;
}

.name {
  font-size: 13px;
  font-weight: 650;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.branch {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--text-dim);
  background: var(--bg-muted);
  border-radius: var(--radius);
  padding: 2px 7px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 180px;
}

.tracking {
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--text-dim);
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tracking.missing {
  color: var(--warn);
  font-style: italic;
}

.actions {
  margin-left: auto;
  display: flex;
  gap: 2px;
  align-items: center;
  flex-shrink: 0;
}

.command-btn {
  min-width: 30px;
}

@media (max-width: 1180px) {
  .tracking { display: none; }
  .chrome-top { padding-inline: 10px; }
  .actions { gap: 0; }
  .action-label { display: none; }
  .command-btn { padding-inline: 7px; }
}

@media (max-width: 760px) {
  .chrome-top { flex-wrap: wrap; padding-block: 5px; }
  .chrome-top :deep(.nav) { order: 3; width: 100%; }
  .identity { flex: 1; }
  .branch { display: none; }
  .op-resume { max-width: 132px; overflow: hidden; }
}

.op-resume {
  color: var(--accent-deep);
}

.push-group {
  display: flex;
  gap: 0;
}

.push-group > :first-child {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}

.push-more {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
  margin-left: -1px;
  padding: 0 8px;
  min-width: 28px;
}
</style>
