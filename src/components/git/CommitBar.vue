<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  NButton,
  NCheckbox,
  NDropdown,
  NIcon,
  NInput,
  NSelect,
  type DropdownOption,
  type SelectOption,
} from "naive-ui";
import { useNotify } from "../../composables/useNotify";
import { TimeOutline } from "@vicons/ionicons5";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";

const props = defineProps<{ stagedCount: number }>();
const emit = defineEmits<{ committed: [] }>();

const store = useAppStore();
const message = useNotify();
const messageText = ref("");
const amend = ref(false);
const committing = ref(false);
const generating = ref(false);
const historyLoading = ref(false);
/** Full messages for the history picker (newest first). */
const historyMessages = ref<string[]>([]);
/** Per-project draft so switching away does not lose typed / generated text. */
const drafts = new Map<string, { message: string; amend: boolean }>();
/** Paths with an in-flight AI generate request. */
const generatingPaths = new Set<string>();
/** Latest generate seq per project path; only matching seq may write that draft. */
const generateSeqByPath = new Map<string, number>();
/** Bumped on project switch; stale history/amend/commit UI writes are ignored. */
let projectEpoch = 0;

/** 本次生成用的语言 / 简洁度；初始与变更跟随设置默认值。 */
const genLanguage = ref(store.settings.ai.language || "zh-CN");
const genVerbosity = ref(store.settings.ai.verbosity || "concise");

const languageOptions: SelectOption[] = [
  { label: "中文", value: "zh-CN" },
  { label: "English", value: "en" },
];

const verbosityOptions: SelectOption[] = [
  { label: "简洁", value: "concise" },
  { label: "标准", value: "standard" },
  { label: "详细", value: "detailed" },
];

const canCommit = computed(() => props.stagedCount > 0 && messageText.value.trim().length > 0);

const commitLabel = computed(() => {
  const n = props.stagedCount;
  if (amend.value) return `修正提交 · ${n} 个文件`;
  return `提交 · ${n} 个文件`;
});

const commitTitle = computed(() => {
  if (!props.stagedCount) return "请先暂存文件";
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
  () => [store.settings.ai.language, store.settings.ai.verbosity] as const,
  ([lang, verb]) => {
    genLanguage.value = lang || "zh-CN";
    genVerbosity.value = verb || "concise";
  },
);

watch(
  () => store.activeProject?.path ?? null,
  (next, prev) => {
    if (prev) {
      drafts.set(prev, { message: messageText.value, amend: amend.value });
    }
    projectEpoch += 1;
    historyMessages.value = [];
    historyLoading.value = false;
    committing.value = false;

    if (next) {
      const draft = drafts.get(next);
      messageText.value = draft?.message ?? "";
      amend.value = draft?.amend ?? false;
      generating.value = generatingPaths.has(next);
    } else {
      messageText.value = "";
      amend.value = false;
      generating.value = false;
    }
  },
);

function saveActiveDraft() {
  const path = store.activeProject?.path;
  if (!path) return;
  drafts.set(path, { message: messageText.value, amend: amend.value });
}

function clearDraft(path: string) {
  drafts.set(path, { message: "", amend: false });
}

async function loadHistory(force = false): Promise<string[]> {
  const project = store.activeProject;
  if (!project) return [];
  if (!force && historyMessages.value.length) return historyMessages.value;
  const path = project.path;
  const epoch = projectEpoch;
  historyLoading.value = true;
  try {
    const msgs = await api.recentCommitMessages(path, 20);
    if (epoch !== projectEpoch) return [];
    historyMessages.value = msgs;
    return msgs;
  } catch (e) {
    if (epoch !== projectEpoch) return [];
    message.error(String(e));
    return historyMessages.value;
  } finally {
    if (epoch === projectEpoch) historyLoading.value = false;
  }
}

async function onAmendChange(checked: boolean) {
  amend.value = checked;
  saveActiveDraft();
  if (!checked) return;
  const epoch = projectEpoch;
  const msgs = await loadHistory(true);
  if (epoch !== projectEpoch) return;
  const last = msgs[0];
  if (last) {
    messageText.value = last;
    saveActiveDraft();
  }
}

async function onHistoryShow() {
  await loadHistory(false);
}

function onHistorySelect(key: string | number) {
  const idx = Number(key);
  if (!Number.isFinite(idx)) return;
  const msg = historyMessages.value[idx];
  if (msg) {
    messageText.value = msg;
    saveActiveDraft();
  }
}

async function commit() {
  const project = store.activeProject;
  if (!project || !canCommit.value) return;
  const path = project.path;
  const body = messageText.value.trim();
  const doAmend = amend.value;
  const epoch = projectEpoch;
  committing.value = true;
  try {
    await api.commit(path, body, doAmend);
    clearDraft(path);
    if (epoch !== projectEpoch) {
      message.success("先前项目已提交");
      return;
    }
    messageText.value = "";
    amend.value = false;
    historyMessages.value = [];
    message.success("已提交");
    emit("committed");
  } catch (e) {
    if (epoch !== projectEpoch) return;
    message.error(String(e));
  } finally {
    if (epoch === projectEpoch) committing.value = false;
  }
}

async function generate() {
  const project = store.activeProject;
  if (!project) return;
  if (!props.stagedCount) {
    message.warning("请先暂存文件");
    return;
  }
  const ai = store.settings.ai;
  if (!ai?.apiKey && ai?.provider !== "ollama") {
    message.info("请先配置 AI");
    store.openSettings("ai");
    return;
  }
  const path = project.path;
  const seq = (generateSeqByPath.get(path) ?? 0) + 1;
  generateSeqByPath.set(path, seq);
  generatingPaths.add(path);
  generating.value = true;
  try {
    const text = await api.generateCommitMessage(path, {
      language: genLanguage.value,
      verbosity: genVerbosity.value,
    });
    if (generateSeqByPath.get(path) !== seq) return;

    const prev = drafts.get(path);
    drafts.set(path, {
      message: text,
      amend: store.activeProject?.path === path ? amend.value : (prev?.amend ?? false),
    });

    if (store.activeProject?.path === path) {
      messageText.value = text;
      message.success("已生成，请确认后提交");
    } else {
      message.success("提交消息已生成，已保存到原项目");
    }
  } catch (e) {
    if (generateSeqByPath.get(path) !== seq) return;
    if (store.activeProject?.path === path) message.error(String(e));
  } finally {
    if (generateSeqByPath.get(path) === seq) {
      generatingPaths.delete(path);
      if (store.activeProject?.path === path) generating.value = false;
    }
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
          修正提交
        </NCheckbox>
        <div
          class="gen-group"
          :class="{ disabled: !stagedCount, busy: generating }"
          title="仅影响本次生成；默认值请在设置中修改"
        >
          <NSelect
            v-model:value="genLanguage"
            size="tiny"
            :options="languageOptions"
            :consistent-menu-width="false"
            class="gen-select gen-lang"
            :disabled="generating || !stagedCount"
          />
          <span class="gen-sep" aria-hidden="true" />
          <NSelect
            v-model:value="genVerbosity"
            size="tiny"
            :options="verbosityOptions"
            :consistent-menu-width="false"
            class="gen-select gen-verb"
            :disabled="generating || !stagedCount"
          />
          <span class="gen-sep" aria-hidden="true" />
          <NButton
            size="tiny"
            class="gen-action"
            :loading="generating"
            :disabled="!stagedCount"
            @click="generate"
          >
            生成消息
          </NButton>
        </div>
      </div>
      <NInput
        v-model:value="messageText"
        type="textarea"
        :autosize="{ minRows: 1, maxRows: 8 }"
        placeholder="提交说明 — 描述本次变更…"
        :disabled="!stagedCount"
        @update:value="saveActiveDraft"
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
  background: var(--bg-toolbar);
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
  flex-wrap: wrap;
  gap: 6px;
}

.gen-group {
  display: inline-flex;
  align-items: stretch;
  height: 24px;
  margin-left: 2px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-panel);
  overflow: hidden;
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease,
    opacity 0.15s ease;
}

.gen-group:hover:not(.disabled) {
  border-color: var(--border-strong);
}

.gen-group.busy {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 18%, transparent);
}

.gen-group.disabled {
  opacity: 0.55;
}

.gen-sep {
  width: 1px;
  align-self: stretch;
  background: var(--border);
  flex-shrink: 0;
}

.gen-select {
  min-width: 0;
}

.gen-lang {
  width: 78px;
}

.gen-verb {
  width: 64px;
}

.gen-action {
  flex-shrink: 0;
  border: none !important;
  border-radius: 0 !important;
  height: 100% !important;
  padding: 0 10px !important;
  font-weight: 600;
  color: var(--accent-deep) !important;
  background: var(--accent-soft) !important;
}

.gen-action:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent-soft) 70%, var(--accent)) !important;
  color: var(--accent-deep) !important;
}

.gen-action:disabled {
  opacity: 0.7;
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
  min-height: 34px; /* 对齐单行 textarea，随 body 增高一起拉长 */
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

/* 单行时紧凑；有 body 时由 autosize 增高，超出 maxRows 再滚动 */
.commit-bar :deep(.n-input .n-input__textarea-el) {
  line-height: 1.45;
  resize: none;
}

.commit-bar :deep(.n-dropdown-option-body__label) {
  max-width: 420px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 选择器融入分组：去边框、统一高度 */
.commit-bar :deep(.gen-select .n-base-selection) {
  --n-height: 22px;
  --n-border: transparent;
  --n-border-hover: transparent;
  --n-border-active: transparent;
  --n-border-focus: transparent;
  --n-box-shadow-active: none;
  --n-box-shadow-focus: none;
  --n-color: transparent;
  --n-color-active: transparent;
  --n-border-radius: 0;
  font-size: 12px;
}

.commit-bar :deep(.gen-select .n-base-selection-label) {
  padding: 0 6px 0 8px;
}

.commit-bar :deep(.gen-action.n-button) {
  --n-border: transparent;
  --n-border-hover: transparent;
  --n-border-pressed: transparent;
  --n-border-disabled: transparent;
  --n-ripple-color: transparent;
}
</style>
