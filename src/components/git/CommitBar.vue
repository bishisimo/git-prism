<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  NButton,
  NCheckbox,
  NDropdown,
  NIcon,
  NInput,
  useMessage,
  type DropdownOption,
} from "naive-ui";
import { TimeOutline } from "@vicons/ionicons5";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";

const props = defineProps<{ stagedCount: number }>();
const emit = defineEmits<{ committed: [] }>();

const store = useAppStore();
const message = useMessage();
const messageText = ref("");
const amend = ref(false);
const committing = ref(false);
const generating = ref(false);
const historyLoading = ref(false);
/** Full messages for the history picker (newest first). */
const historyMessages = ref<string[]>([]);

const canCommit = computed(() => props.stagedCount > 0 && messageText.value.trim().length > 0);

const commitLabel = computed(() => {
  const n = props.stagedCount;
  const unit = n === 1 ? "file" : "files";
  if (amend.value) return `Amend · ${n} ${unit}`;
  return `Commit · ${n} ${unit}`;
});

const commitTitle = computed(() => {
  if (!props.stagedCount) return "请先 Stage 文件";
  if (!messageText.value.trim()) return "请填写提交说明";
  return amend.value ? "修正上次提交（Amend）" : "创建新提交";
});

const historyOptions = computed<DropdownOption[]>(() => {
  if (historyLoading.value && !historyMessages.value.length) {
    return [{ key: "__loading", label: "加载中…", disabled: true }];
  }
  if (!historyMessages.value.length) {
    return [{ key: "__empty", label: "暂无历史消息", disabled: true }];
  }
  return historyMessages.value.map((msg, i) => {
    const first = msg.split("\n").find((l) => l.trim())?.trim() ?? msg;
    const label = first.length > 72 ? `${first.slice(0, 71)}…` : first;
    return { key: String(i), label };
  });
});

watch(
  () => store.activeProject?.path,
  () => {
    messageText.value = "";
    amend.value = false;
    historyMessages.value = [];
  },
);

async function loadHistory(force = false): Promise<string[]> {
  const project = store.activeProject;
  if (!project) return [];
  if (!force && historyMessages.value.length) return historyMessages.value;
  historyLoading.value = true;
  try {
    const msgs = await api.recentCommitMessages(project.path, 20);
    historyMessages.value = msgs;
    return msgs;
  } catch (e) {
    message.error(String(e));
    return historyMessages.value;
  } finally {
    historyLoading.value = false;
  }
}

async function onAmendChange(checked: boolean) {
  amend.value = checked;
  if (!checked) return;
  const msgs = await loadHistory(true);
  const last = msgs[0];
  if (last) messageText.value = last;
}

async function onHistoryShow() {
  await loadHistory(false);
}

function onHistorySelect(key: string | number) {
  const idx = Number(key);
  if (!Number.isFinite(idx)) return;
  const msg = historyMessages.value[idx];
  if (msg) messageText.value = msg;
}

async function commit() {
  const project = store.activeProject;
  if (!project || !canCommit.value) return;
  committing.value = true;
  try {
    await api.commit(project.path, messageText.value.trim(), amend.value);
    messageText.value = "";
    amend.value = false;
    historyMessages.value = [];
    message.success("已提交");
    emit("committed");
    await store.refreshActiveProject();
  } catch (e) {
    message.error(String(e));
  } finally {
    committing.value = false;
  }
}

async function generate() {
  const project = store.activeProject;
  if (!project) return;
  if (!props.stagedCount) {
    message.warning("请先 Stage 文件");
    return;
  }
  const ai = store.settings.ai;
  if (!ai?.apiKey && ai?.provider !== "ollama") {
    message.info("请先配置 AI");
    store.openSettings("ai");
    return;
  }
  generating.value = true;
  try {
    messageText.value = await api.generateCommitMessage(project.path);
    message.success("已生成，请确认后提交");
  } catch (e) {
    message.error(String(e));
  } finally {
    generating.value = false;
  }
}
</script>

<template>
  <div class="commit-bar">
    <div class="msg-col">
      <div class="msg-tools">
        <NDropdown
          trigger="click"
          placement="top-start"
          :options="historyOptions"
          :disabled="!store.activeProject"
          @select="onHistorySelect"
          @update:show="(show: boolean) => show && onHistoryShow()"
        >
          <NButton
            size="tiny"
            quaternary
            :disabled="!store.activeProject"
            :loading="historyLoading"
            title="选择历史提交消息"
          >
            <template #icon>
              <NIcon :component="TimeOutline" :size="14" />
            </template>
            历史消息
          </NButton>
        </NDropdown>
        <NCheckbox
          size="small"
          :checked="amend"
          :disabled="!stagedCount"
          @update:checked="onAmendChange"
        >
          Amend
        </NCheckbox>
        <NButton
          size="tiny"
          quaternary
          :loading="generating"
          :disabled="!stagedCount"
          @click="generate"
        >
          生成消息
        </NButton>
      </div>
      <NInput
        v-model:value="messageText"
        type="textarea"
        :rows="2"
        placeholder="Commit message — 描述本次变更…"
        :disabled="!stagedCount"
      />
    </div>
    <div class="side">
      <NButton
        class="commit-btn"
        type="primary"
        :loading="committing"
        :disabled="!canCommit"
        :title="commitTitle"
        @click="commit"
      >
        {{ commitLabel }}
      </NButton>
    </div>
  </div>
</template>

<style scoped>
.commit-bar {
  background: color-mix(in srgb, var(--bg-panel) 92%, var(--bg-muted));
  border-top: 1px solid var(--border);
  padding: 12px 14px;
  display: flex;
  gap: 12px;
  align-items: stretch;
  flex-shrink: 0;
  box-shadow: 0 -4px 12px rgba(26, 35, 48, 0.03);
}

.msg-col {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.msg-tools {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 4px;
}

.side {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: stretch;
  min-width: 156px;
  padding-top: 26px; /* 对齐 msg-tools 行高，与输入框齐平 */
}

.commit-btn {
  flex: 1;
  min-height: 56px;
  font-weight: 600;
  letter-spacing: 0.01em;
}

.commit-bar :deep(.commit-btn.n-button) {
  height: 100%;
}

.commit-bar :deep(.commit-btn .n-button__content) {
  white-space: nowrap;
}

.commit-bar :deep(.n-input) {
  flex: 1;
}

.commit-bar :deep(.n-input .n-input__textarea-el) {
  min-height: 56px;
}

.commit-bar :deep(.n-dropdown-option-body__label) {
  max-width: 420px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
