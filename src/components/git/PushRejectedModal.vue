<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { NButton, NModal } from "naive-ui";
import { useNotify } from "../../composables/useNotify";
import { writeClipboard } from "../../utils/clipboard";
import type { PushPrompt, PushPromptActionId } from "../../utils/pushFailure";

const props = defineProps<{
  show: boolean;
  prompt: PushPrompt | null;
  busy?: boolean;
}>();

const emit = defineEmits<{
  "update:show": [boolean];
  action: [PushPromptActionId];
}>();

const message = useNotify();
const logOpen = ref(false);

watch(
  () => props.show,
  (open) => {
    if (open) logOpen.value = false;
  },
);

const tone = computed(() => props.prompt?.tone ?? "warn");

const divergence = computed(() => {
  const p = props.prompt;
  if (!p) return "";
  const parts: string[] = [];
  if (p.ahead > 0) parts.push(`本地 +${p.ahead}`);
  if (p.behind > 0) parts.push(`远程 +${p.behind}`);
  if (p.ahead > 0 && p.behind > 0) return `已分叉 · ${parts.join(" · ")}`;
  return parts.join(" · ");
});

function close() {
  if (props.busy) return;
  logOpen.value = false;
  emit("update:show", false);
}

async function copyLog() {
  const raw = props.prompt?.raw;
  if (!raw) return;
  try {
    await writeClipboard(raw);
    message.success("已复制 Git 输出");
  } catch (e) {
    message.error(String(e));
  }
}

function onAction(id: PushPromptActionId) {
  if (props.busy) return;
  emit("action", id);
}
</script>

<template>
  <NModal
    :show="show"
    :mask-closable="!busy"
    :auto-focus="false"
    transform-origin="center"
    @update:show="(v: boolean) => !v && close()"
  >
    <div v-if="prompt" class="sheet" :class="tone" role="dialog" aria-modal="true">
      <header class="head">
        <div class="head-text">
          <h2>{{ prompt.title }}</h2>
          <p class="sub">{{ prompt.subtitle }}</p>
        </div>
        <button type="button" class="close" :disabled="busy" aria-label="关闭" @click="close">
          ✕
        </button>
      </header>

      <div class="body">
        <div class="meta">
          <div v-if="prompt.branch" class="meta-item">
            <span class="meta-label">分支</span>
            <code class="meta-value">{{ prompt.branch }}</code>
          </div>
          <div v-if="prompt.upstream" class="meta-item">
            <span class="meta-label">跟踪远程</span>
            <code class="meta-value">{{ prompt.upstream }}</code>
          </div>
          <div v-if="divergence" class="meta-item">
            <span class="meta-label">相对位置</span>
            <span class="meta-value pill">{{ divergence }}</span>
          </div>
          <div v-if="prompt.rewriteLabel" class="meta-item">
            <span class="meta-label">线索</span>
            <span class="meta-value">{{ prompt.rewriteLabel }}</span>
          </div>
        </div>

        <p class="explain">{{ prompt.explanation }}</p>

        <div v-if="prompt.raw" class="log">
          <button type="button" class="log-toggle" @click="logOpen = !logOpen">
            {{ logOpen ? "收起 Git 输出" : "查看 Git 输出" }}
          </button>
          <pre v-if="logOpen" class="log-body">{{ prompt.raw }}</pre>
          <button v-if="logOpen" type="button" class="log-copy" @click="copyLog">复制</button>
        </div>
      </div>

      <footer class="foot">
        <NButton :disabled="busy" @click="close">关闭</NButton>
        <div class="foot-actions">
          <NButton
            v-if="prompt.secondary"
            :disabled="busy"
            @click="onAction(prompt.secondary.id)"
          >
            {{ prompt.secondary.label }}
          </NButton>
          <NButton
            v-if="prompt.primary"
            type="primary"
            :loading="busy"
            @click="onAction(prompt.primary.id)"
          >
            {{ prompt.primary.label }}
          </NButton>
        </div>
      </footer>
    </div>
  </NModal>
</template>

<style scoped>
.sheet {
  width: min(460px, calc(100vw - 32px));
  margin: 0 auto;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: var(--shadow-elevated);
  overflow: hidden;
}

.head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 18px 20px 14px;
  border-bottom: 1px solid var(--border);
}

.sheet.warn .head {
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--warn-soft) 85%, var(--bg-panel)) 0%,
    var(--bg-panel) 100%
  );
}

.sheet.danger .head {
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--danger-soft) 85%, var(--bg-panel)) 0%,
    var(--bg-panel) 100%
  );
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

.meta-label {
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-faint);
  flex-shrink: 0;
  width: 56px;
}

.meta-value {
  font-family: var(--mono);
  font-size: 12.5px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pill {
  font-family: var(--sans);
  font-size: 12px;
  color: var(--warn);
}

.explain {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--text-dim);
}

.log {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: flex-start;
}

.log-toggle,
.log-copy {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 12px;
  color: var(--accent-deep);
  cursor: pointer;
}

.log-toggle:hover,
.log-copy:hover {
  text-decoration: underline;
}

.log-body {
  margin: 0;
  width: 100%;
  max-height: 160px;
  overflow: auto;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--bg-muted);
  border: 1px dashed var(--border);
  font-family: var(--mono);
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-dim);
  white-space: pre-wrap;
  word-break: break-word;
}

.foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 12px 20px 16px;
  border-top: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-muted) 40%, var(--bg-panel));
}

.foot-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
</style>
