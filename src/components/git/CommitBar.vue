<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
  NButton,
  NCheckbox,
  NDropdown,
  NIcon,
  NInput,
  NSelect,
  NPopover,
  type DropdownOption,
  type SelectOption,
} from "naive-ui";
import { useNotify } from "../../composables/useNotify";
import { TimeOutline, OptionsOutline, ChevronUpOutline, ChevronDownOutline } from "@vicons/ionicons5";
import { useAppStore } from "../../stores/app";
import { commitDrafts as drafts, generatingCommitPaths as generatingPaths, committingPaths, commitGenerateSequences as generateSeqByPath } from "../../stores/commitDrafts";
import { api } from "../../api/tauri";

const props = defineProps<{ stagedCount: number }>();
const emit = defineEmits<{ committed: [] }>();

const store = useAppStore();
const message = useNotify();
const messageText = ref("");
const amend = ref(false);
const expanded = ref(false);
const optionsShow = ref(false);
const committing = computed(() => committingPaths.has(store.activeProject?.path ?? ""));
const generating = computed(() => generatingPaths.has(store.activeProject?.path ?? ""));
const historyLoading = ref(false);
/** Full messages for the history picker (newest first). */
const historyMessages = ref<string[]>([]);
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

const canCommit = computed(() => props.stagedCount > 0 && messageText.value.trim().length > 0 && !committing.value && !store.activeProject?.summary.conflicted);

const commitLabel = computed(() => {
  const n = props.stagedCount;
  if (amend.value) return `修正提交 · ${n} 个文件`;
  return `提交已暂存 (${n})`;
});

const commitTitle = computed(() => {
  if (store.activeProject?.summary.conflicted) return "请先解决冲突";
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
    expanded.value = false;
    optionsShow.value = false;
    projectEpoch += 1;
    historyMessages.value = [];
    historyLoading.value = false;

    if (next) {
      const draft = drafts.get(next);
      messageText.value = draft?.message ?? "";
      amend.value = draft?.amend ?? false;
    } else {
      messageText.value = "";
      amend.value = false;
    }
  },
  { immediate: true, flush: "sync" },
);

onBeforeUnmount(() => { projectEpoch += 1; });
watch(() => drafts.get(store.activeProject?.path ?? ""), draft => {
  messageText.value = draft?.message ?? "";
  amend.value = draft?.amend ?? false;
});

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
  committingPaths.add(path);
  try {
    await api.commit(path, body, doAmend);
    clearDraft(path);
    if (epoch !== projectEpoch) {
      message.success("先前项目已提交");
      return;
    }
    messageText.value = "";
    expanded.value = false;
    amend.value = false;
    historyMessages.value = [];
    message.success("已提交");
    emit("committed");
  } catch (e) {
    if (epoch !== projectEpoch) return;
    message.error(String(e));
  } finally {
    committingPaths.delete(path);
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
    }
  }
}
function onMessageKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.key !== "Enter") return;
  if (event.metaKey || event.ctrlKey) {
    event.preventDefault();
    void commit();
  } else {
    expanded.value = true;
  }
}

</script>

<template>
  <div class="commit-bar" :class="{ expanded }">
    <div class="message-field">
      <NInput
        v-model:value="messageText"
        type="textarea"
        :rows="expanded ? 5 : 1"
        :resizable="false"
        placeholder="提交消息…"
        :input-props="{ 'aria-label': '提交消息' }"
        :disabled="committing"
        @update:value="saveActiveDraft"
        @keydown="onMessageKeydown"
      />
      <NButton class="expand-message" quaternary size="tiny"
        :aria-label="expanded ? '收起消息' : '展开消息'"
        :title="expanded ? '收起消息' : '展开消息'"
        :aria-expanded="expanded" @click="expanded = !expanded">
        <template #icon><NIcon :component="expanded ? ChevronDownOutline : ChevronUpOutline" :size="14" /></template>
      </NButton>
    </div>
    <div class="commit-actions">
      <NDropdown trigger="click" placement="top-end" :options="historyOptions"
        :disabled="!store.activeProject || committing"
        @select="onHistorySelect" @update:show="(show: boolean) => show && onHistoryShow()">
        <NButton quaternary :disabled="!store.activeProject || committing" :loading="historyLoading"
          title="历史消息" aria-label="历史消息">
          <template #icon><NIcon :component="TimeOutline" :size="16" /></template>
        </NButton>
      </NDropdown>
      <NPopover v-model:show="optionsShow" trigger="click" placement="top-end">
        <template #trigger>
          <NButton quaternary :type="amend ? 'warning' : 'default'" :disabled="committing"
            :title="amend ? '提交选项 · 修正上次提交已启用' : '提交选项'" aria-label="提交选项">
            <template #icon><NIcon :component="OptionsOutline" :size="16" /></template>
          </NButton>
        </template>
        <div class="commit-options">
          <NCheckbox :checked="amend" :disabled="committing" @update:checked="onAmendChange">修正上次提交</NCheckbox>
          <div class="generate-options">
            <label>消息语言<NSelect v-model:value="genLanguage" aria-label="消息语言" :options="languageOptions" size="small" :disabled="generating" /></label>
            <label>详细程度<NSelect v-model:value="genVerbosity" aria-label="详细程度" :options="verbosityOptions" size="small" :disabled="generating" /></label>
          </div>
          <NButton type="primary" :loading="generating" :disabled="!stagedCount || committing" @click="generate">生成提交消息</NButton>
        </div>
      </NPopover>
      <NButton class="commit-btn" type="primary" :loading="committing"
        :disabled="!canCommit" :title="commitTitle" @click="commit">{{ commitLabel }}</NButton>
    </div>
  </div>
</template>

<style scoped>
.commit-bar {
  background: var(--bg-toolbar);
  border-top: 1px solid var(--border-strong);
  padding: 10px 14px;
  display: flex;
  gap: 10px;
  align-items: center;
  flex-shrink: 0;
}
.message-field { position: relative; flex: 1; min-width: 0; }
.message-field :deep(.n-input__textarea-el),
.message-field :deep(.n-input__textarea-mirror) { padding-right: 28px; line-height: 20px; }
.expand-message { position: absolute; right: 5px; top: 5px; }
.commit-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
.commit-btn { min-width: 150px; height: 36px; font-weight: 600; }
.commit-options { display: flex; flex-direction: column; gap: 14px; width: min(280px, calc(100vw - 48px)); padding: 4px; }
.generate-options { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.generate-options label { min-width: 0; display: flex; flex-direction: column; gap: 6px; color: var(--text-dim); font-size: 12px; }
@media (max-width: 760px) {
  .commit-bar { flex-wrap: wrap; padding: 8px; }
  .message-field { flex-basis: 100%; }
  .commit-actions { margin-left: auto; }
}
</style>
