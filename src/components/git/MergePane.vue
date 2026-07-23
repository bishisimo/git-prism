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

const emit = defineEmits<{
  resolved: [];
}>();

const store = useAppStore();
const message = useMessage();
type Side = "ours" | "theirs" | "base" | "worktree";
const side = ref<Side>("worktree");
const loading = ref(false);
const busy = ref(false);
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

async function adopt(which: "ours" | "theirs") {
  const project = store.activeProject;
  if (!project || !props.file || busy.value) return;
  busy.value = true;
  try {
    await api.checkoutConflictSide(project.path, props.file, which);
    message.success(`已采用 ${which === "ours" ? "Ours" : "Theirs"}`);
    emit("resolved");
  } catch (e) {
    message.error(String(e));
  } finally {
    busy.value = false;
  }
}

async function load() {
  const project = store.activeProject;
  if (!project || !props.file) {
    text.value = "";
    loading.value = false;
    return;
  }
  loading.value = true;
  const path = project.path;
  const file = props.file;
  try {
    if (side.value === "worktree") {
      text.value = await api.readFile(path, file);
    } else {
      const stages = await api.readConflictStages(path, file);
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
    // 仅当仍是同一次目标时结束 loading，避免切换仓库后被旧请求卡死
    if (store.activeProject?.path === path && props.file === file) {
      loading.value = false;
    }
  }
}

watch(
  () => [props.file, side.value, store.activeProject?.path],
  () => {
    void load();
  },
  { immediate: true },
);

type LineKind = "plain" | "marker" | "ours" | "theirs" | "base";

const annotated = computed(() => {
  const out: { text: string; kind: LineKind }[] = [];
  let region: "none" | "ours" | "theirs" | "base" = "none";
  for (const line of text.value.split("\n")) {
    if (line.startsWith("<<<<<<<")) {
      region = "ours";
      out.push({ text: line, kind: "marker" });
      continue;
    }
    if (line.startsWith("|||||||")) {
      region = "base";
      out.push({ text: line, kind: "marker" });
      continue;
    }
    if (line.startsWith("=======")) {
      region = "theirs";
      out.push({ text: line, kind: "marker" });
      continue;
    }
    if (line.startsWith(">>>>>>>")) {
      region = "none";
      out.push({ text: line, kind: "marker" });
      continue;
    }
    out.push({
      text: line,
      kind: region === "none" ? "plain" : region,
    });
  }
  return out;
});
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
      <div class="header-tools">
        <NButton
          size="tiny"
          secondary
          :loading="busy"
          :disabled="!file"
          @click="adopt('ours')"
        >
          采用 Ours
        </NButton>
        <NButton
          size="tiny"
          secondary
          :loading="busy"
          :disabled="!file"
          @click="adopt('theirs')"
        >
          采用 Theirs
        </NButton>
        <NRadioGroup v-model:value="side" size="small">
          <NRadioButton value="worktree">工作区</NRadioButton>
          <NRadioButton value="ours">Ours</NRadioButton>
          <NRadioButton value="theirs">Theirs</NRadioButton>
          <NRadioButton value="base">Base</NRadioButton>
        </NRadioGroup>
      </div>
    </div>
    <NSpin :show="loading" class="body">
      <div class="code">
        <div
          v-for="(line, i) in annotated"
          :key="i"
          class="line"
          :class="line.kind"
        >
          {{ line.text || "\u00a0" }}
        </div>
      </div>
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
  flex-wrap: wrap;
}

.header-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  flex-wrap: wrap;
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
  color: var(--text);
}

.line {
  white-space: pre;
  min-height: 1.55em;
}

.line.marker {
  color: var(--warn);
  font-weight: 650;
  background: color-mix(in srgb, var(--warn) 12%, transparent);
}

.line.ours {
  background: var(--diff-del-bg);
}

.line.theirs {
  background: var(--diff-add-bg);
}

.line.base {
  background: color-mix(in srgb, var(--info) 12%, transparent);
}
</style>
