<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  NButton,
  NCheckbox,
  NForm,
  NFormItem,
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
const hasUpstream = computed(() => !!project.value?.summary.upstream);

const remoteOptions = computed(() =>
  remotes.value.map((r) => ({
    label: `${r.name}  ·  ${r.fetchUrl}`,
    value: r.name,
  })),
);

const title = computed(() => {
  if (props.mode === "force") return "强制推送";
  if (props.mode === "force-with-lease") return "Force with lease";
  if (!hasUpstream.value) return "首次推送 / 设置上游";
  return "推送到远程";
});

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
      const prefer =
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
    message.success("Push 完成");
    await store.refreshActiveProject();
    emit("done");
    close();
  } catch (e) {
    const err = String(e);
    message.error(err);
    if (/non-fast-forward|rejected/i.test(err)) {
      dialog.warning({
        title: "推送被拒绝",
        content: "远程有本地没有的提交。可先 Pull / Fetch，或在确认后使用 force-with-lease。",
        positiveText: "知道了",
      });
    }
  } finally {
    loading.value = false;
  }
}

function confirmPush() {
  if (!remote.value && (setUpstream.value || props.mode === "pick" || !hasUpstream.value)) {
    message.warning("请先选择 remote（或在 Branches 中添加）");
    return;
  }

  const opts: PushOptions = {
    remote: setUpstream.value || props.mode === "pick" || !hasUpstream.value ? remote.value : null,
    refspec:
      setUpstream.value || props.mode === "pick" || props.branchName
        ? branch.value
        : null,
    setUpstream: setUpstream.value || !hasUpstream.value,
    tags: tags.value,
    forceWithLease: forceWithLease.value && !force.value,
    force: force.value,
  };

  if (opts.force) {
    dialog.error({
      title: "确认强制推送？",
      content: "force 会覆盖远程历史，可能影响他人。仅在明确需要时使用。",
      positiveText: "强制推送",
      negativeText: "取消",
      onPositiveClick: () => doPush(opts),
    });
    return;
  }
  if (opts.forceWithLease) {
    dialog.warning({
      title: "确认 force-with-lease？",
      content: "若远程在你上次 fetch 后有新提交，推送会被拒绝；否则会覆盖远程分支。",
      positiveText: "继续",
      negativeText: "取消",
      onPositiveClick: () => doPush(opts),
    });
    return;
  }
  void doPush(opts);
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="title"
    style="width: 480px"
    :mask-closable="!loading"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <NForm label-placement="left" label-width="100" size="small">
      <NFormItem label="当前分支">
        <code class="mono">{{ branch || "—" }}</code>
      </NFormItem>
      <NFormItem v-if="hasUpstream && mode !== 'pick'" label="上游">
        <code class="mono">{{ project?.summary.upstream }}</code>
      </NFormItem>
      <NFormItem label="Remote">
        <NSelect
          v-model:value="remote"
          :options="remoteOptions"
          :loading="loadingRemotes"
          placeholder="选择 remote"
          filterable
        />
      </NFormItem>
      <NFormItem label="选项">
        <div class="checks">
          <NCheckbox v-model:checked="setUpstream" :disabled="!hasUpstream">
            设为上游并推送（-u）
          </NCheckbox>
          <NCheckbox v-model:checked="tags">同时推送 tags</NCheckbox>
          <NCheckbox
            v-if="git.allowForceWithLease"
            v-model:checked="forceWithLease"
            :disabled="force"
          >
            Force with lease
          </NCheckbox>
          <NCheckbox
            v-if="git.allowForce"
            v-model:checked="force"
            @update:checked="(v: boolean) => v && (forceWithLease = false)"
          >
            Force（危险）
          </NCheckbox>
        </div>
      </NFormItem>
    </NForm>
    <p v-if="!remotes.length && !loadingRemotes" class="hint warn">
      尚未配置 remote。请到 Branches → 管理 Remotes 添加。
    </p>
    <template #footer>
      <div class="footer">
        <NButton :disabled="loading" @click="close">取消</NButton>
        <NButton type="primary" :loading="loading" :disabled="!remotes.length" @click="confirmPush">
          Push
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.mono {
  font-family: var(--mono);
  font-size: 12.5px;
}

.checks {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.hint {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-dim);
}

.hint.warn {
  color: var(--warn);
}

.footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
