<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { NButton, NModal, useDialog } from "naive-ui";
import { useNotify } from "../../composables/useNotify";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import {
  deferConflictResolve,
  finishConflictFlow,
  isEnteringConflictResolve,
  startResolvingConflicts,
} from "../../utils/conflictFlow";

const store = useAppStore();
const message = useNotify();
const dialog = useDialog();
const busy = ref(false);

const overview = computed(() => store.conflictOverview);
const show = computed(() => !!overview.value);
/** 刚打开时忽略 NModal 偶发的 update:show(false)，避免概览被立刻 defer 关掉。 */
let openedAt = 0;
watch(
  overview,
  (v) => {
    if (v) openedAt = Date.now();
  },
  { flush: "sync" },
);

function onUpdateShow(v: boolean) {
  if (v) return;
  if (isEnteringConflictResolve()) return;
  if (!overview.value) return;
  if (Date.now() - openedAt < 120) return;
  // 遮罩/Esc 关闭与「稍后处理」一致，不留下嵌入的冲突会话
  deferConflictResolve(store);
}

const title = computed(() => {
  const op = overview.value?.op;
  if (op === "rebase") return "变基需要处理冲突";
  if (op === "cherry-pick") return "拣选需要处理冲突";
  if (op === "merge") return "合并需要处理冲突";
  return "需要处理冲突";
});

const direction = computed(() => {
  const o = overview.value;
  if (!o) return "";
  if (o.headName && o.onto) return `${o.headName} → ${o.onto}`;
  if (o.onto) return `onto ${o.onto}`;
  if (o.headName) return o.headName;
  return "";
});

const progress = computed(() => overview.value?.stepLabel ?? "");

const commitGroups = computed(() => {
  const o = overview.value;
  if (!o) return [];
  if (o.commits?.length) return o.commits;
  return [
    {
      hash: o.currentHash ?? "",
      subject: o.currentSubject ?? "",
      files: o.conflictedFiles,
      current: true,
    },
  ];
});

const totalConflictFiles = computed(() =>
  commitGroups.value.reduce((n, c) => n + c.files.length, 0),
);

async function startResolve(file?: string) {
  busy.value = true;
  try {
    await startResolvingConflicts(store, file);
  } catch (e) {
    message.error(String(e));
  } finally {
    busy.value = false;
  }
}

function defer() {
  deferConflictResolve(store);
  message.info("可在项目工具栏「继续处理」再次打开");
}

function abortOp() {
  const o = overview.value;
  const project = store.activeProject;
  if (!o || !project || busy.value) return;
  const label =
    o.op === "rebase" ? "变基" : o.op === "cherry-pick" ? "cherry-pick" : "合并";
  dialog.warning({
    title: `中止${label}`,
    content: `确定中止进行中的${label}？工作区将恢复到操作开始前。`,
    positiveText: "中止",
    negativeText: "取消",
    onPositiveClick: async () => {
      busy.value = true;
      try {
        const msg = await api.abortOp(project.path);
        message.success(msg || "已中止");
        finishConflictFlow(store);
        await store.refreshActiveProject();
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
  <NModal
    :show="show"
    preset="card"
    :title="title"
    :bordered="false"
    :mask-closable="true"
    style="width: min(560px, 92vw)"
    class="conflict-overview-modal"
    @update:show="onUpdateShow"
  >
    <div v-if="overview" class="body">
      <div v-if="direction || progress" class="meta">
        <span v-if="direction" class="dir">{{ direction }}</span>
        <span v-if="progress" class="prog">{{ progress }}</span>
      </div>

      <div class="files">
        <div class="label">
          冲突 · {{ commitGroups.length }} 个提交 · {{ totalConflictFiles }} 个文件
        </div>
        <div v-for="c in commitGroups" :key="c.hash + c.subject" class="commit-group">
          <div class="commit-head">
            <span v-if="c.hash" class="hash">{{ c.hash }}</span>
            <span class="subj">{{ c.subject || "提交" }}</span>
            <span v-if="c.current" class="now">当前</span>
          </div>
          <ul>
            <li v-for="f in c.files" :key="f">
              <button
                type="button"
                class="file"
                :disabled="busy || !c.current"
                :title="c.current ? '开始解决此文件' : '需先处理当前提交'"
                @click="startResolve(f)"
              >
                {{ f }}
              </button>
            </li>
          </ul>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="footer">
        <NButton quaternary :disabled="busy" @click="abortOp">
          中止{{ overview?.op === "rebase" ? "变基" : overview?.op === "merge" ? "合并" : "操作" }}…
        </NButton>
        <div class="footer-right">
          <NButton :disabled="busy" @click="defer">稍后处理</NButton>
          <NButton type="primary" :loading="busy" @click="startResolve()">
            开始解决
          </NButton>
        </div>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.meta {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-family: var(--mono);
  font-size: 12px;
  color: var(--text-dim);
}

.dir {
  color: var(--accent-deep);
  background: var(--accent-soft);
  padding: 2px 8px;
  border-radius: 4px;
}

.prog {
  color: var(--warn);
}

.files .label {
  font-size: 11px;
  font-weight: 650;
  color: var(--text-faint);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin-bottom: 8px;
}

.commit-group + .commit-group {
  margin-top: 10px;
}

.commit-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  padding: 0 2px 6px;
  font-size: 12px;
}

.hash {
  font-family: var(--mono);
  color: var(--accent-deep);
  flex-shrink: 0;
}

.subj {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text);
  font-weight: 550;
}

.now {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 650;
  letter-spacing: 0.04em;
  color: var(--accent-deep);
  background: var(--accent-soft);
  padding: 1px 6px;
  border-radius: 4px;
}

.files ul {
  list-style: none;
  margin: 0;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow: hidden;
}

.files {
  max-height: 360px;
  overflow-y: auto;
}

.files li + li {
  border-top: 1px solid var(--border);
}

.file {
  display: block;
  width: 100%;
  text-align: left;
  border: none;
  background: var(--bg-panel);
  padding: 8px 12px;
  font-family: var(--mono);
  font-size: 12px;
  color: var(--text);
  cursor: pointer;
}

.file:hover:not(:disabled) {
  background: var(--accent-soft);
}

.file:disabled {
  color: var(--text-dim);
  cursor: default;
  opacity: 0.85;
}

.footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
}

.footer-right {
  display: flex;
  gap: 8px;
}
</style>
