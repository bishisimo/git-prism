<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { NButton, NIcon, NRadioButton, NRadioGroup, NSpin, useMessage } from "naive-ui";
import { CopyOutline, OpenOutline } from "@vicons/ionicons5";
import { openPath } from "@tauri-apps/plugin-opener";
import { api } from "../../api/tauri";
import { useAppStore } from "../../stores/app";

const props = defineProps<{
  file: string | null;
}>();

const store = useAppStore();
const message = useMessage();
type Side = "ours" | "theirs" | "base" | "worktree";
const side = ref<Side>("worktree");
const loading = ref(false);
const text = ref("");

const labels: Record<Side, string> = {
  worktree: "工作区",
  ours: "Ours",
  theirs: "Theirs",
  base: "Base",
};

async function copyPath() {
  if (!props.file) return;
  try {
    await navigator.clipboard.writeText(props.file);
    message.success("已复制路径");
  } catch {
    message.error("复制失败");
  }
}

async function openExternal() {
  const project = store.activeProject;
  if (!project || !props.file) return;
  const full = `${project.path.replace(/\/$/, "")}/${props.file}`;
  const editor = store.settings.externalEditor.trim();
  try {
    await openPath(full, editor || undefined);
  } catch (e) {
    message.error(`无法打开：${e}`);
  }
}

async function load() {
  const project = store.activeProject;
  if (!project || !props.file) {
    text.value = "";
    return;
  }
  loading.value = true;
  try {
    if (side.value === "worktree") {
      text.value = await api.readFile(project.path, props.file);
    } else {
      const stages = await api.readConflictStages(project.path, props.file);
      const map = {
        ours: stages.ours,
        theirs: stages.theirs,
        base: stages.base,
      } as const;
      text.value = map[side.value] ?? `（无 ${labels[side.value]} 版本）`;
    }
  } catch (e) {
    text.value = String(e);
  } finally {
    loading.value = false;
  }
}

watch(
  () => [props.file, side.value, store.activeProject?.path],
  () => {
    void load();
  },
  { immediate: true },
);

const lines = computed(() => text.value.split("\n"));
</script>

<template>
  <div class="merge-pane">
    <div class="header">
      <div class="title">
        <span class="title-label">冲突</span>
        <strong class="path" :title="file || undefined">{{
          file || "未选择文件"
        }}</strong>
        <NButton
          v-if="file"
          size="tiny"
          quaternary
          class="path-action"
          title="复制路径"
          @click="copyPath"
        >
          <NIcon :component="CopyOutline" :size="14" />
        </NButton>
        <NButton
          v-if="file"
          size="tiny"
          quaternary
          class="path-action"
          title="外部打开"
          @click="openExternal"
        >
          <NIcon :component="OpenOutline" :size="14" />
        </NButton>
      </div>
      <NRadioGroup v-model:value="side" size="small">
        <NRadioButton value="worktree">工作区</NRadioButton>
        <NRadioButton value="ours">Ours</NRadioButton>
        <NRadioButton value="theirs">Theirs</NRadioButton>
        <NRadioButton value="base">Base</NRadioButton>
      </NRadioGroup>
    </div>
    <NSpin :show="loading" class="body">
      <pre class="code">{{ lines.join("\n") }}</pre>
    </NSpin>
  </div>
</template>

<style scoped>
.merge-pane {
  min-width: 0;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #f7f9fb;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-panel);
  flex-shrink: 0;
}

.title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 12.5px;
  color: var(--text-dim);
  overflow: hidden;
}

.title-label {
  flex-shrink: 0;
}

.title-label::after {
  content: "·";
  margin-left: 6px;
  color: var(--text-faint);
}

.path {
  color: var(--text);
  font-family: var(--mono);
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.path-action {
  flex-shrink: 0;
  color: var(--text-faint);
}

.path-action:hover {
  color: var(--text);
}

.body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.code {
  margin: 0;
  padding: 12px 16px;
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.55;
  white-space: pre;
  color: var(--text);
}
</style>
