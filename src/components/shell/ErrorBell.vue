<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { NBadge, NButton, NIcon, NPopover } from "naive-ui";
import { AlertCircleOutline, CloseOutline, TrashOutline } from "@vicons/ionicons5";
import { useAppStore } from "../../stores/app";
import { writeClipboard } from "../../utils/clipboard";
import { useNotify } from "../../composables/useNotify";
import type { OpError } from "../../types";

const store = useAppStore();
const message = useNotify();
const open = ref(false);
const expandedId = ref<string | null>(null);

const unread = computed(() => store.unreadOpErrorCount);
const items = computed(() => store.opErrors);
const muted = computed(() => items.value.length === 0);

watch(open, (show) => {
  if (show) store.markOpErrorsRead();
});

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return "";
  }
}

function toggleDetail(id: string) {
  expandedId.value = expandedId.value === id ? null : id;
}

async function copyDetail(err: OpError) {
  const text = err.detail?.trim() || err.message;
  if (!text) return;
  try {
    await writeClipboard(text);
    message.success("已复制错误详情");
  } catch (e) {
    message.error(String(e));
  }
}

function removeOne(id: string) {
  if (expandedId.value === id) expandedId.value = null;
  store.removeOpError(id);
}

function clearAll() {
  expandedId.value = null;
  store.clearOpErrors();
}
</script>

<template>
  <NPopover
    v-model:show="open"
    trigger="click"
    placement="bottom-end"
    :width="420"
    raw
    :show-arrow="false"
  >
    <template #trigger>
      <NBadge :value="unread" :max="99" :show-zero="false" type="error">
        <NButton
          quaternary
          size="tiny"
          title="最近操作错误"
          :class="{ muted }"
        >
          <template #icon>
            <NIcon :component="AlertCircleOutline" />
          </template>
        </NButton>
      </NBadge>
    </template>

    <div class="error-panel">
      <header class="head">
        <span class="title">最近错误</span>
        <NButton
          quaternary
          size="tiny"
          :disabled="!items.length"
          title="清空全部"
          @click="clearAll"
        >
          <template #icon><NIcon :component="TrashOutline" /></template>
          清空
        </NButton>
      </header>

      <div v-if="!items.length" class="empty">暂无错误记录</div>

      <ul v-else class="list">
        <li v-for="err in items" :key="err.id" class="item">
          <div class="row">
            <button type="button" class="main" @click="toggleDetail(err.id)">
              <span class="item-title">{{ err.title }}</span>
              <span class="item-msg">{{ err.message }}</span>
              <span class="item-meta">
                <span v-if="err.projectName">{{ err.projectName }}</span>
                <span>{{ formatTime(err.at) }}</span>
              </span>
            </button>
            <button
              type="button"
              class="icon-btn"
              title="删除"
              @click="removeOne(err.id)"
            >
              <NIcon :component="CloseOutline" :size="14" />
            </button>
          </div>
          <div v-if="expandedId === err.id" class="detail">
            <pre class="detail-body">{{ err.detail || err.message }}</pre>
            <button type="button" class="copy" @click="copyDetail(err)">复制</button>
          </div>
        </li>
      </ul>
    </div>
  </NPopover>
</template>

<style scoped>
.error-panel {
  width: 420px;
  max-height: min(480px, 70vh);
  display: flex;
  flex-direction: column;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: var(--shadow-elevated);
  overflow: hidden;
}

.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px 8px 12px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.empty {
  padding: 28px 16px;
  text-align: center;
  font-size: 12px;
  color: var(--text-faint);
}

.list {
  margin: 0;
  padding: 0;
  list-style: none;
  overflow: auto;
}

.item {
  border-bottom: 1px solid var(--border);
}

.item:last-child {
  border-bottom: none;
}

.row {
  display: flex;
  align-items: flex-start;
  gap: 4px;
}

.main {
  flex: 1;
  min-width: 0;
  text-align: left;
  background: none;
  border: none;
  padding: 8px 4px 8px 12px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.main:hover {
  background: var(--bg-hover);
}

.item-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--danger);
}

.item-msg {
  font-size: 12px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-meta {
  display: flex;
  gap: 8px;
  font-size: 11px;
  color: var(--text-faint);
}

.icon-btn {
  flex-shrink: 0;
  margin: 6px 8px 0 0;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 4px;
  background: none;
  color: var(--text-faint);
  cursor: pointer;
  display: grid;
  place-items: center;
}

.icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text);
}

.detail {
  padding: 0 12px 10px;
}

.detail-body {
  margin: 0;
  max-height: 160px;
  overflow: auto;
  padding: 8px;
  font-size: 11px;
  line-height: 1.45;
  font-family: "JetBrains Mono", ui-monospace, monospace;
  background: var(--bg-input, var(--bg-muted));
  border: 1px solid var(--border);
  border-radius: 6px;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text-dim);
}

.copy {
  margin-top: 6px;
  border: none;
  background: none;
  padding: 0;
  font-size: 12px;
  color: var(--accent);
  cursor: pointer;
}

.muted :deep(.n-icon) {
  opacity: 0.45;
}
</style>
