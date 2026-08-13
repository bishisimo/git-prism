<script setup lang="ts">
import { computed, ref } from "vue";
import { NButton, NDropdown, useDialog, useMessage } from "naive-ui";
import type { DropdownOption } from "naive-ui";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import PushModal from "./PushModal.vue";
import RemotesModal from "./RemotesModal.vue";
import ProjectViewNav from "./ProjectViewNav.vue";
import type { PushOptions } from "../../types";
import { presentConflictPause } from "../../utils/conflictFlow";

const store = useAppStore();
const message = useMessage();
const dialog = useDialog();
const loading = ref<string | null>(null);
const pushShow = ref(false);
const pushMode = ref<"pick" | "force-with-lease" | "force">("pick");
const remotesShow = ref(false);

const project = computed(() => store.activeProject);
const summary = computed(() => project.value?.summary);
const git = computed(() => store.settings.git);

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
  loading.value = action;
  try {
    if (action === "fetch") await api.fetch(p.path);
    if (action === "pull") await api.pull(p.path);
    await store.refreshActiveProject();
    store.bumpRefsRevision();
    message.success(action === "fetch" ? "获取完成" : "拉取完成");
  } catch (e) {
    message.error(String(e));
  } finally {
    loading.value = null;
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
  loading.value = "push";
  try {
    if (git.value.fetchBeforePush) {
      await api.fetch(p.path);
    }

    const opts: PushOptions = {
      tags: git.value.pushTagsByDefault,
    };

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

    await api.push(p.path, opts);
    message.success("推送完成");
    await store.refreshActiveProject();
    store.bumpRefsRevision();
  } catch (e) {
    const err = String(e);
    message.error(err);
    if (/non-fast-forward|rejected/i.test(err)) {
      dialog.warning({
        title: "推送被拒绝",
        content: "远程有本地没有的提交。可先拉取，或打开推送选项使用安全强制推送。",
        positiveText: "打开推送选项",
        negativeText: "关闭",
        onPositiveClick: () => {
          pushMode.value = git.value.allowForceWithLease ? "force-with-lease" : "pick";
          pushShow.value = true;
        },
      });
    }
  } finally {
    loading.value = null;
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
        <span class="branch">{{ project.branch || "—" }}</span>
        <span
          class="tracking"
          :class="{ missing: !hasUpstream }"
          :title="trackingLabel"
        >
          {{ trackingLabel }}
        </span>
      </div>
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
        <NButton size="small" :loading="loading === 'fetch'" @click="run('fetch')">获取</NButton>
        <NButton size="small" :loading="loading === 'pull'" @click="run('pull')">拉取</NButton>
        <div class="push-group">
          <NButton
            size="small"
            type="primary"
            :loading="loading === 'push'"
            :disabled="pushDisabled"
            :class="{ accent: canQuickPush }"
            :title="hasUpstream ? '推送到上游' : '推送到默认远程并设置上游'"
            @click="quickPush"
          >
            推送
            <template v-if="summary?.ahead"> ↑{{ summary.ahead }}</template>
          </NButton>
          <NDropdown trigger="click" :options="pushMenu" @select="onPushMenu">
            <NButton size="small" type="primary" secondary class="push-more" aria-label="推送选项">
              ▾
            </NButton>
          </NDropdown>
        </div>
      </div>
    </div>
    <ProjectViewNav />

    <PushModal v-model:show="pushShow" :mode="pushMode" />
    <RemotesModal v-model:show="remotesShow" />
  </div>
</template>

<style scoped>
.chrome {
  background: var(--bg-toolbar);
  border-bottom: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
}

.chrome-top {
  height: 40px;
  display: flex;
  align-items: center;
  padding: 0 12px;
  gap: 12px;
}

.identity {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.name {
  font-size: 14px;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.branch {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--accent-deep);
  background: var(--accent-soft);
  padding: 2px 7px;
  border-radius: var(--radius);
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
  gap: 6px;
  align-items: center;
  flex-shrink: 0;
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
