<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  NButton,
  NCheckbox,
  NModal,
  NSelect,
  useDialog,
  useMessage,
} from "naive-ui";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import type { PushOptions, RemoteInfo } from "../../types";

const props = defineProps<{
  show: boolean;
  /** Prefill for advanced push (force / pick remote). */
  mode?: "default" | "pick" | "force-with-lease" | "force";
  /** When set, push this local branch instead of HEAD. */
  branchName?: string | null;
  /** 目标分支的上游（如 origin/feature）；不传则回退到当前检出分支摘要。 */
  branchUpstream?: string | null;
}>();

const emit = defineEmits<{
  "update:show": [boolean];
  done: [];
}>();

const store = useAppStore();
const message = useMessage();
const dialog = useDialog();

const remotes = ref<RemoteInfo[]>([]);
const remote = ref<string | null>(null);
const setUpstream = ref(true);
const tags = ref(false);
const forceWithLease = ref(false);
const force = ref(false);
const loading = ref(false);
const loadingRemotes = ref(false);

const git = computed(() => store.settings.git);
const project = computed(() => store.activeProject);
const branch = computed(() => props.branchName || project.value?.branch || null);

/** 本次推送目标分支的上游：优先 props，否则当前仓库摘要。 */
const effectiveUpstream = computed(() => {
  if (props.branchName) return props.branchUpstream ?? null;
  return project.value?.summary.upstream ?? null;
});

const hasUpstream = computed(() => !!effectiveUpstream.value);
const selectedRemote = computed(() => remotes.value.find((r) => r.name === remote.value) ?? null);

const remoteOptions = computed(() =>
  remotes.value.map((r) => ({
    label: r.name,
    value: r.name,
  })),
);

const title = computed(() => {
  if (props.mode === "force") return "强制推送";
  if (props.mode === "force-with-lease") return "安全强制推送";
  if (props.mode === "pick") return "推送到远程";
  if (!hasUpstream.value) return "首次推送";
  return "推送到远程";
});

const subtitle = computed(() => {
  if (props.mode === "force") return "将覆盖远程分支历史，请确认无他人依赖该提交";
  if (props.mode === "force-with-lease") return "仅在远程未超前于你上次获取时覆盖";
  if (props.branchName) return `推送分支 ${props.branchName}（无需切换到该分支）`;
  if (!hasUpstream.value) return "选择远程仓库，并设置当前分支上游";
  return "指定远程仓库与推送选项";
});

const pushHint = computed(() => {
  const b = branch.value || "HEAD";
  const r = remote.value || "remote";
  if (setUpstream.value || !hasUpstream.value) return `git push -u ${r} ${b}`;
  if (props.mode === "pick" || props.branchName) return `git push ${r} ${b}`;
  return `git push ${r}`;
});

function remoteFromUpstream(up: string | null | undefined): string | null {
  if (!up) return null;
  const i = up.indexOf("/");
  return i > 0 ? up.slice(0, i) : null;
}

watch(
  () => props.show,
  async (open) => {
    if (!open || !project.value) return;
    tags.value = git.value.pushTagsByDefault;
    forceWithLease.value = props.mode === "force-with-lease";
    force.value = props.mode === "force";
    setUpstream.value = !hasUpstream.value;
    loadingRemotes.value = true;
    try {
      remotes.value = await api.listRemotes(project.value.path);
      const fromBranch = remoteFromUpstream(effectiveUpstream.value);
      const prefer =
        (fromBranch && remotes.value.some((r) => r.name === fromBranch) ? fromBranch : null) ??
        project.value.summary.remoteShort ??
        remotes.value.find((r) => r.name === "origin")?.name ??
        remotes.value[0]?.name ??
        null;
      remote.value = prefer;
    } catch (e) {
      remotes.value = [];
      remote.value = null;
      message.error(String(e));
    } finally {
      loadingRemotes.value = false;
    }
  },
);

function close() {
  emit("update:show", false);
}

async function doPush(opts: PushOptions) {
  const p = project.value;
  if (!p) return;
  loading.value = true;
  try {
    if (git.value.fetchBeforePush) {
      await api.fetch(p.path);
    }
    await api.push(p.path, opts);
    message.success("推送完成");
    await store.refreshActiveProject();
    store.bumpRefsRevision();
    emit("done");
    close();
  } catch (e) {
    const err = String(e);
    message.error(err);
    if (/non-fast-forward|rejected/i.test(err)) {
      dialog.warning({
        title: "推送被拒绝",
        content: "远程有本地没有的提交。可先拉取 / 获取，或在确认后使用安全强制推送。",
        positiveText: "知道了",
      });
    }
  } finally {
    loading.value = false;
  }
}

function confirmPush() {
  if (!remote.value) {
    message.warning("请先选择远程仓库");
    return;
  }

  const opts: PushOptions = {
    remote: remote.value,
    refspec: branch.value,
    setUpstream: setUpstream.value || !hasUpstream.value,
    tags: tags.value,
    forceWithLease: forceWithLease.value && !force.value,
    force: force.value,
  };

  if (opts.force) {
    dialog.error({
      title: "确认强制推送？",
      content: "强制推送会覆盖远程历史，可能影响他人。仅在明确需要时使用。",
      positiveText: "强制推送",
      negativeText: "取消",
      onPositiveClick: () => {
        void doPush(opts);
      },
    });
    return;
  }
  if (opts.forceWithLease) {
    dialog.warning({
      title: "确认安全强制推送？",
      content: "若远程在你上次获取后有新提交，推送会被拒绝；否则会覆盖远程分支。",
      positiveText: "继续",
      negativeText: "取消",
      onPositiveClick: () => {
        void doPush(opts);
      },
    });
    return;
  }
  void doPush(opts);
}
</script>

<template>
  <NModal
    :show="show"
    :mask-closable="!loading"
    :auto-focus="false"
    transform-origin="center"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <div class="sheet" role="dialog" aria-modal="true">
      <header class="head">
        <div class="head-text">
          <h2>{{ title }}</h2>
          <p class="sub">{{ subtitle }}</p>
        </div>
        <button type="button" class="close" :disabled="loading" aria-label="关闭" @click="close">
          ✕
        </button>
      </header>

      <div class="body">
        <div class="meta">
          <div class="meta-item">
            <span class="meta-label">分支</span>
            <code class="meta-value">{{ branch || "—" }}</code>
          </div>
          <div v-if="effectiveUpstream" class="meta-item">
            <span class="meta-label">跟踪远程</span>
            <code class="meta-value">{{ effectiveUpstream }}</code>
          </div>
        </div>

        <label class="field">
          <span class="field-label">远程仓库</span>
          <NSelect
            v-model:value="remote"
            :options="remoteOptions"
            :loading="loadingRemotes"
            placeholder="选择远程仓库"
            filterable
            size="medium"
          />
          <span v-if="selectedRemote" class="field-hint" :title="selectedRemote.fetchUrl">
            {{ selectedRemote.fetchUrl }}
          </span>
        </label>

        <div class="options">
          <span class="field-label">选项</span>
          <div class="checks">
            <NCheckbox v-model:checked="setUpstream">
              设为该分支的跟踪远程（-u）
            </NCheckbox>
            <NCheckbox v-model:checked="tags">同时推送标签</NCheckbox>
            <NCheckbox
              v-if="git.allowForceWithLease"
              v-model:checked="forceWithLease"
              :disabled="force"
            >
              安全强制推送
            </NCheckbox>
            <NCheckbox
              v-if="git.allowForce"
              v-model:checked="force"
              class="danger"
              @update:checked="(v: boolean) => v && (forceWithLease = false)"
            >
              强制推送（危险）
            </NCheckbox>
          </div>
        </div>

        <p v-if="!remotes.length && !loadingRemotes" class="banner warn">
          尚未配置远程仓库。请先添加远程仓库地址。
        </p>
        <p v-else class="cmd" :title="pushHint">{{ pushHint }}</p>
      </div>

      <footer class="foot">
        <NButton :disabled="loading" @click="close">取消</NButton>
        <NButton
          type="primary"
          :loading="loading"
          :disabled="!remotes.length"
          @click="confirmPush"
        >
          推送
        </NButton>
      </footer>
    </div>
  </NModal>
</template>

<style scoped>
.sheet {
  width: min(440px, calc(100vw - 32px));
  margin: 0 auto;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: var(--shadow-soft);
  overflow: hidden;
}

.head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 18px 20px 14px;
  border-bottom: 1px solid var(--border);
  background:
    linear-gradient(180deg, color-mix(in srgb, var(--accent-soft) 55%, #fff) 0%, #fff 100%);
}

.head-text {
  flex: 1;
  min-width: 0;
}

.head h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--text);
}

.sub {
  margin: 4px 0 0;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--text-dim);
}

.close {
  border: none;
  background: transparent;
  color: var(--text-faint);
  width: 28px;
  height: 28px;
  border-radius: var(--radius);
  cursor: pointer;
  flex-shrink: 0;
  font-size: 13px;
  line-height: 1;
}

.close:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text);
}

.close:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.body {
  padding: 16px 20px 8px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.meta {
  display: grid;
  grid-template-columns: 1fr;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 6px;
  background: var(--bg-muted);
  border: 1px solid var(--border);
}

.meta-item {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}

.meta-label,
.field-label {
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-faint);
  flex-shrink: 0;
}

.meta-value {
  font-family: var(--mono);
  font-size: 12.5px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.field,
.options {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-hint {
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.checks {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 2px 0;
}

.cmd {
  margin: 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: #f7fafb;
  border: 1px dashed var(--border);
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.banner {
  margin: 0;
  padding: 8px 10px;
  border-radius: 6px;
  font-size: 12.5px;
}

.banner.warn {
  background: var(--warn-soft);
  color: var(--warn);
}

.foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px 16px;
  border-top: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-muted) 40%, #fff);
}
</style>
