<script setup lang="ts">
import { computed, ref } from "vue";
import { NButton, NInput, useDialog, useMessage } from "naive-ui";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";

const emit = defineEmits<{
  refreshed: [];
}>();

const store = useAppStore();
const message = useMessage();
const dialog = useDialog();
const busy = ref(false);
const messageDraft = ref("");
const showMessage = ref(false);

const session = computed(() => store.changeSession);
const caps = computed(() => store.changeCapabilities);
const opLabel = computed(() => {
  const s = session.value?.source;
  if (!s || s.kind !== "conflict") return "";
  return s.op;
});

const stopReason = computed(() => {
  const s = session.value?.source;
  if (!s || s.kind !== "conflict") return null;
  return s.stopReason ?? null;
});

const unresolved = computed(
  () => session.value?.files.filter((f) => f.conflicted).length ?? 0,
);

const canMarkCurrent = computed(() => {
  const s = session.value;
  if (!s?.selectedPath || !caps.value?.canMarkResolved) return false;
  return !!s.files.find((f) => f.path === s.selectedPath)?.conflicted;
});

const continueLabel = computed(() => {
  if (stopReason.value === "edit") return "完成编辑并 Continue";
  if (stopReason.value === "message") return "用说明 Continue";
  return "Continue";
});

async function markResolved() {
  const project = store.activeProject;
  const s = session.value;
  const path = s?.selectedPath;
  if (!project || !path || busy.value) return;
  busy.value = true;
  try {
    await api.markResolved(project.path, [path]);
    message.success(`已标记解决：${path}`);
    const remaining = s.files.filter((f) => f.conflicted && f.path !== path);
    if (remaining[0]) {
      store.selectChangeFile(remaining[0].path, remaining[0].staged ?? null);
    }
    emit("refreshed");
  } catch (e) {
    message.error(String(e));
  } finally {
    busy.value = false;
  }
}

async function doContinue(msg?: string | null) {
  const project = store.activeProject;
  if (!project || busy.value) return;
  if (unresolved.value > 0) {
    message.warning(`仍有 ${unresolved.value} 个冲突文件未解决`);
    return;
  }
  busy.value = true;
  try {
    const out = await api.continueOp(project.path, msg ?? null);
    message.success(out || "已继续");
    showMessage.value = false;
    messageDraft.value = "";
    emit("refreshed");
    const state = await api.repoOpState(project.path);
    if (state.op === "none") {
      store.closeChangeSession();
      store.setMainView("changes");
    }
  } catch (e) {
    message.error(String(e));
  } finally {
    busy.value = false;
  }
}

function continueOp() {
  if (caps.value?.canEditOpMessage || stopReason.value === "message") {
    if (!showMessage.value) {
      const s = session.value?.source;
      messageDraft.value =
        s && s.kind === "conflict" && s.currentSubject ? s.currentSubject : "";
      showMessage.value = true;
      return;
    }
    const text = messageDraft.value.trim();
    if (!text) {
      message.warning("请填写提交说明");
      return;
    }
    void doContinue(text);
    return;
  }
  void doContinue(null);
}

function abortOp() {
  const project = store.activeProject;
  if (!project || busy.value) return;
  dialog.warning({
    title: `中止 ${opLabel.value}`,
    content: `确定中止进行中的 ${opLabel.value}？工作区将恢复到操作开始前。`,
    positiveText: "中止",
    negativeText: "取消",
    onPositiveClick: async () => {
      busy.value = true;
      try {
        const msg = await api.abortOp(project.path);
        message.success(msg || "已中止");
        store.closeChangeSession();
        store.setMainView("changes");
        emit("refreshed");
      } catch (e) {
        message.error(String(e));
      } finally {
        busy.value = false;
      }
    },
  });
}

function skipRebase() {
  const project = store.activeProject;
  if (!project || busy.value || !caps.value?.canSkipOp) return;
  dialog.warning({
    title: "Skip rebase 提交",
    content: "跳过当前提交并继续 rebase？",
    positiveText: "Skip",
    negativeText: "取消",
    onPositiveClick: async () => {
      busy.value = true;
      try {
        const msg = await api.skipRebase(project.path);
        message.success(msg || "已 skip");
        emit("refreshed");
      } catch (e) {
        message.error(String(e));
      } finally {
        busy.value = false;
      }
    },
  });
}
</script>

<template>
  <div class="conflict-bar">
    <div class="info">
      <span class="op">{{ opLabel }}</span>
      <span v-if="stopReason && stopReason !== 'conflict'" class="reason">{{
        stopReason
      }}</span>
      <span v-if="session?.meta.subtitle" class="sub">{{ session.meta.subtitle }}</span>
      <span
        v-if="stopReason === 'conflict' || unresolved > 0"
        class="count"
        :class="{ done: unresolved === 0 }"
      >
        冲突 {{ unresolved }}
      </span>
    </div>
    <div class="actions">
      <NButton
        v-if="caps?.canMarkResolved"
        size="small"
        :disabled="!canMarkCurrent"
        :loading="busy"
        @click="markResolved"
      >
        标记已解决
      </NButton>
      <NButton
        size="small"
        type="primary"
        :disabled="unresolved > 0"
        :loading="busy"
        @click="continueOp"
      >
        {{ continueLabel }}
      </NButton>
      <NButton
        v-if="caps?.canSkipOp"
        size="small"
        :loading="busy"
        @click="skipRebase"
      >
        Skip
      </NButton>
      <NButton size="small" quaternary :loading="busy" @click="abortOp">
        Abort
      </NButton>
    </div>
  </div>
  <div v-if="showMessage" class="message-panel">
    <NInput
      v-model:value="messageDraft"
      type="textarea"
      :autosize="{ minRows: 2, maxRows: 6 }"
      placeholder="提交说明（reword / squash）"
      :disabled="busy"
    />
    <div class="message-actions">
      <NButton size="small" quaternary :disabled="busy" @click="showMessage = false">
        取消
      </NButton>
      <NButton
        size="small"
        type="primary"
        :loading="busy"
        :disabled="!messageDraft.trim()"
        @click="continueOp"
      >
        确认 Continue
      </NButton>
    </div>
  </div>
</template>

<style scoped>
.conflict-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;
  border-top: 1px solid var(--border);
  background: var(--bg-panel);
  flex-shrink: 0;
  position: relative;
}

.message-panel {
  padding: 8px 12px 10px;
  border-top: 1px solid var(--border);
  background: var(--bg-muted);
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.message-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.info {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  font-size: 12px;
  color: var(--text-dim);
}

.op {
  font-weight: 650;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--danger);
}

.reason {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 14%, transparent);
  padding: 1px 6px;
  border-radius: 4px;
}

.sub {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.count.done {
  color: var(--ok);
}

.actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
</style>
