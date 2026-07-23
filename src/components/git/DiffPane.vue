<script setup lang="ts">
import { computed } from "vue";
import { NButton, NIcon, NSpin, NRadioGroup, NRadioButton, useMessage } from "naive-ui";
import { CopyOutline, OpenOutline } from "@vicons/ionicons5";
import { openPath } from "@tauri-apps/plugin-opener";
import { useAppStore } from "../../stores/app";

const props = defineProps<{
  file: string | null;
  text: string;
  loading: boolean;
  sideBySide: boolean;
}>();

const store = useAppStore();
const message = useMessage();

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

interface DiffLine {
  type: "hunk" | "add" | "del" | "ctx";
  text: string;
  a?: string;
  b?: string;
}

/** Side-by-side 成对行：旧文件 | 新文件 */
interface SideRow {
  kind: "hunk" | "change";
  hunk?: string;
  leftNum?: string;
  leftText?: string;
  leftType?: "del" | "ctx" | "empty";
  rightNum?: string;
  rightText?: string;
  rightType?: "add" | "ctx" | "empty";
}

function stripPrefix(raw: string): string {
  if (!raw) return "";
  return raw.startsWith("+") || raw.startsWith("-") || raw.startsWith(" ")
    ? raw.slice(1)
    : raw;
}

function isMeta(raw: string): boolean {
  return (
    raw.startsWith("diff ") ||
    raw.startsWith("index ") ||
    raw.startsWith("--- ") ||
    raw.startsWith("+++ ") ||
    raw.startsWith("new file") ||
    raw.startsWith("deleted file") ||
    raw.startsWith("similarity ") ||
    raw.startsWith("rename ") ||
    raw.startsWith("old mode") ||
    raw.startsWith("new mode")
  );
}

const lines = computed<DiffLine[]>(() => {
  if (!props.text) return [];
  const out: DiffLine[] = [];
  let a = 0;
  let b = 0;
  for (const raw of props.text.split("\n")) {
    if (isMeta(raw)) continue;
    if (raw.startsWith("@@")) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(raw);
      if (m) {
        a = Number(m[1]) - 1;
        b = Number(m[2]) - 1;
      }
      out.push({ type: "hunk", text: raw });
      continue;
    }
    if (raw.startsWith("+")) {
      b += 1;
      out.push({ type: "add", text: stripPrefix(raw), a: "", b: String(b) });
    } else if (raw.startsWith("-")) {
      a += 1;
      out.push({ type: "del", text: stripPrefix(raw), a: String(a), b: "" });
    } else if (raw.startsWith("\\")) {
      // "\ No newline at end of file"
      continue;
    } else {
      a += 1;
      b += 1;
      out.push({
        type: "ctx",
        text: stripPrefix(raw.startsWith(" ") ? raw : ` ${raw}`),
        a: String(a),
        b: String(b),
      });
    }
  }
  return out;
});

const sideRows = computed<SideRow[]>(() => {
  const rows: SideRow[] = [];
  const src = lines.value;
  let i = 0;
  while (i < src.length) {
    const line = src[i];
    if (line.type === "hunk") {
      rows.push({ kind: "hunk", hunk: line.text });
      i += 1;
      continue;
    }
    if (line.type === "ctx") {
      rows.push({
        kind: "change",
        leftNum: line.a,
        leftText: line.text,
        leftType: "ctx",
        rightNum: line.b,
        rightText: line.text,
        rightType: "ctx",
      });
      i += 1;
      continue;
    }

    // 收集连续 del / add，再按行配对
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < src.length && src[i].type === "del") {
      dels.push(src[i]);
      i += 1;
    }
    while (i < src.length && src[i].type === "add") {
      adds.push(src[i]);
      i += 1;
    }
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k += 1) {
      const d = dels[k];
      const a = adds[k];
      rows.push({
        kind: "change",
        leftNum: d?.a,
        leftText: d?.text,
        leftType: d ? "del" : "empty",
        rightNum: a?.b,
        rightText: a?.text,
        rightType: a ? "add" : "empty",
      });
    }
  }
  return rows;
});

const mode = computed({
  get: () => (store.settings.diffMode === "side-by-side" ? "side" : "unified"),
  set: async (v: string) => {
    store.settings.diffMode = v === "side" ? "side-by-side" : "unified";
    await store.persistSettings();
  },
});

function signOf(type: DiffLine["type"]): string {
  if (type === "add") return "+";
  if (type === "del") return "-";
  return " ";
}
</script>

<template>
  <div class="diff-pane">
    <div class="header">
      <div class="title">
        <span class="title-label">Diff</span>
        <strong class="path" :title="file || undefined">{{
          file || "选择文件查看 diff"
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
      <NRadioGroup v-model:value="mode" size="small">
        <NRadioButton value="unified">统一</NRadioButton>
        <NRadioButton value="side">左右对比</NRadioButton>
      </NRadioGroup>
    </div>
    <NSpin :show="loading" class="body">
      <div v-if="!file" class="empty">选择文件查看 diff</div>

      <!-- 左右各一列独立 DOM，跨行选择不会串到另一侧 -->
      <div v-else-if="mode === 'side'" class="side">
        <div class="pane">
          <div class="gutter-col" aria-hidden="true">
            <div
              v-for="(row, i) in sideRows"
              :key="'lg' + i"
              class="gutter-line side-gutter"
              :class="row.kind === 'hunk' ? 'hunk' : row.leftType"
            >
              <span v-if="row.kind !== 'hunk'" class="ln" :data-n="row.leftNum || ''" />
            </div>
          </div>
          <div class="code-col">
            <div
              v-for="(row, i) in sideRows"
              :key="'lc' + i"
              class="code-line"
              :class="row.kind === 'hunk' ? 'hunk' : row.leftType"
            >
              {{ row.kind === "hunk" ? row.hunk : (row.leftText ?? "") }}
            </div>
          </div>
        </div>
        <div class="pane pane-right">
          <div class="gutter-col" aria-hidden="true">
            <div
              v-for="(row, i) in sideRows"
              :key="'rg' + i"
              class="gutter-line side-gutter"
              :class="row.kind === 'hunk' ? 'hunk' : row.rightType"
            >
              <span v-if="row.kind !== 'hunk'" class="ln" :data-n="row.rightNum || ''" />
            </div>
          </div>
          <div class="code-col">
            <div
              v-for="(row, i) in sideRows"
              :key="'rc' + i"
              class="code-line"
              :class="row.kind === 'hunk' ? 'hunk' : row.rightType"
            >
              {{ row.kind === "hunk" ? row.hunk : (row.rightText ?? "") }}
            </div>
          </div>
        </div>
      </div>

      <div v-else class="unified">
        <div class="gutter-col" aria-hidden="true">
          <div
            v-for="(l, i) in lines"
            :key="i"
            class="gutter-line"
            :class="l.type"
          >
            <template v-if="l.type === 'hunk'">
              <span class="ln-spacer" />
            </template>
            <template v-else>
              <span class="ln" :data-n="l.a || ''" />
              <span class="ln" :data-n="l.b || ''" />
              <span class="sign" :data-sign="signOf(l.type)" />
            </template>
          </div>
        </div>
        <div class="code-col">
          <div
            v-for="(l, i) in lines"
            :key="i"
            class="code-line"
            :class="l.type"
          >
            {{ l.text }}
          </div>
        </div>
      </div>
    </NSpin>
  </div>
</template>

<style scoped>
.diff-pane {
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
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.55;
}

.body :deep(.n-spin-content) {
  min-height: 100%;
}

.unified {
  display: flex;
  min-height: 100%;
  align-items: flex-start;
}

.gutter-col {
  flex: 0 0 auto;
  user-select: none;
  -webkit-user-select: none;
  position: sticky;
  left: 0;
  z-index: 1;
  background: #f7f9fb;
  border-right: 1px solid color-mix(in srgb, var(--border) 80%, transparent);
}

.gutter-line {
  display: grid;
  grid-template-columns: 44px 44px 14px;
  padding: 0 0 0 8px;
  white-space: pre;
  min-height: 1.55em;
}

.gutter-line.hunk {
  background: var(--diff-hunk-bg);
  margin: 2px 0;
  min-height: calc(1.55em + 8px);
  padding-top: 4px;
  padding-bottom: 4px;
}

.gutter-line.del {
  background: var(--diff-del-bg);
}

.gutter-line.add {
  background: var(--diff-add-bg);
}

.ln-spacer {
  grid-column: 1 / -1;
}

.code-col {
  flex: 1;
  min-width: 0;
}

.code-line {
  padding: 0 8px 0 4px;
  white-space: pre;
  min-height: 1.55em;
  overflow: hidden;
}

.code-line.hunk {
  color: var(--text-faint);
  background: var(--diff-hunk-bg);
  padding-top: 4px;
  padding-bottom: 4px;
  margin: 2px 0;
}

.code-line.del {
  background: var(--diff-del-bg);
}

.code-line.add {
  background: var(--diff-add-bg);
}

.sign {
  color: var(--text-faint);
}

.sign::before {
  content: attr(data-sign);
}

.ln {
  color: var(--text-faint);
  text-align: right;
  padding-right: 10px;
}

.ln::before {
  content: attr(data-n);
}

.side {
  display: grid;
  grid-template-columns: 1fr 1fr;
  min-height: 100%;
  align-items: start;
}

.pane {
  display: flex;
  min-width: 0;
  border-right: 1px solid var(--border);
}

.pane-right {
  border-right: none;
}

.side-gutter {
  grid-template-columns: 44px;
}

.gutter-line.empty,
.code-line.empty {
  background: #eef1f4;
}

.gutter-line.ctx,
.code-line.ctx {
  background: transparent;
}

.empty {
  padding: 48px 40px;
  text-align: center;
  color: var(--text-faint);
}
</style>
