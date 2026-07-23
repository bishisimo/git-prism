<script setup lang="ts">
import { computed, ref } from "vue";
import { NButton, NInput, useDialog, useMessage } from "naive-ui";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import { afterOpAdvance, finishConflictFlow, overviewFromOpState } from "../../utils/conflictFlow";
import { loadWorkingTreeSession } from "../../utils/changeSession";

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

const opKind = computed(() => {
  const s = session.value?.source;
  if (!s || s.kind !== "conflict") return "";
  return s.op;
});

const opTitle = computed(() => {
  const op = opKind.value;
  if (op === "rebase") return "变基进行中";
  if (op === "cherry-pick") return "Cherry-pick 进行中";
  if (op === "merge") return "合并进行中";
  return op;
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
  if (stopReason.value === "edit") return "完成编辑并继续";
  if (stopReason.value === "message") return "用说明继续";
  if (opKind.value === "rebase") return "继续变基";
  if (opKind.value === "cherry-pick") return "继续 Cherry-pick";
  if (opKind.value === "merge") return "完成合并";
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
    message.success(`已解决：${path}`);
    await loadWorkingTreeSession(store);
    await store.refreshActiveProject();
    if (path) {
      store.selectChangeFile(path, store.changeSession?.selectedStaged ?? null);
    }
    if (store.changeBrowserMode !== "focus") {
      store.setChangeBrowserMode("focus");
    }
    const conflicts = store.changeSession?.files.filter((f) => f.conflicted) ?? [];
    if (conflicts.length === 0 && opKind.value) {
      message.info(`本提交冲突已解决 · 可继续 review，然后「${continueLabel.value}」`);
    }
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
    message.info(`还有 ${unresolved.value} 个冲突文件未解决`);
    return;
  }
  busy.value = true;
  try {
    await api.continueOp(project.path, msg ?? null);
    showMessage.value = false;
    messageDraft.value = "";
    const phase = await afterOpAdvance(store);
    if (phase === "done") {
      message.success(
        opKind.value === "rebase"
          ? "变基已完成"
          : opKind.value === "cherry-pick"
            ? "Cherry-pick 已完成"
            : "操作已完成",
      );
    } else if (phase === "conflict") {
      message.info("下一提交仍有冲突，请继续处理");
    } else {
      message.info("已继续，请按提示完成当前步骤");
      emit("refreshed");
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
    title: `中止${opTitle.value.replace("进行中", "")}`,
    content: `确定中止？工作区将恢复到操作开始前。`,
    positiveText: "中止",
    negativeText: "取消",
    onPositiveClick: async () => {
      busy.value = true;
      try {
        const msg = await api.abortOp(project.path);
        message.success(msg || "已中止");
        finishConflictFlow(store);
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
    title: "跳过当前提交",
    content: "跳过正在应用的提交并继续变基？",
    positiveText: "跳过",
    negativeText: "取消",
    onPositiveClick: async () => {
      busy.value = true;
      try {
        await api.skipRebase(project.path);
        const phase = await afterOpAdvance(store);
        if (phase === "done") {
          message.success("变基已完成");
        } else if (phase === "conflict") {
          message.info("已跳过；下一提交仍有冲突");
        } else {
          message.success("已跳过当前提交");
          emit("refreshed");
        }
      } catch (e) {
        message.error(String(e));
      } finally {
        busy.value = false;
      }
    },
  });
}

async function reopenOverview() {
  const project = store.activeProject;
  if (!project) return;
  try {
    const state = await api.repoOpState(project.path);
    const overview = overviewFromOpState(project.path, state);
    if (overview) store.openConflictOverview(overview);
    else message.info("当前没有待处理的冲突文件");
  } catch (e) {
    message.error(String(e));
  }
}
</script>

<template>
  <div class="conflict-bar" :class="{ ready: unresolved === 0 && !!opKind }">
    <div class="info">
      <span class="op">{{ opTitle }}</span>
      <span v-if="stopReason && stopReason !== 'conflict'" class="reason">{{
        stopReason
      }}</span>
      <span v-if="session?.meta.subtitle" class="sub">{{ session.meta.subtitle }}</span>
      <span
        v-if="stopReason === 'conflict' || unresolved > 0"
        class="count"
        :class="{ done: unresolved === 0 }"
      >
        冲突文件 {{ unresolved }}
      </span>
      <span v-else-if="unresolved === 0 && opKind" class="next-hint">
        冲突已解决 · 下一步：{{ continueLabel }}
      </span>
    </div>
    <div class="actions">
      <NButton size="small" quaternary :disabled="busy" @click="reopenOverview">
        冲突概览
      </NButton>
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
        :title="unresolved > 0 ? `还有 ${unresolved} 个冲突文件` : undefined"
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
        跳过提交
      </NButton>
      <NButton size="small" quaternary :loading="busy" @click="abortOp">
        中止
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
        确认继续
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

.conflict-bar.ready {
  background: color-mix(in srgb, var(--accent-soft) 80%, var(--bg-panel));
  border-top-color: color-mix(in srgb, var(--accent-deep) 28%, var(--border));
}

.next-hint {
  color: var(--accent-deep);
  font-weight: 550;
  flex-shrink: 0;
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
  letter-spacing: 0.02em;
  color: var(--accent-deep);
  background: var(--accent-soft);
  padding: 2px 8px;
  border-radius: 4px;
  flex-shrink: 0;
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

.count {
  color: var(--warn);
  flex-shrink: 0;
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
