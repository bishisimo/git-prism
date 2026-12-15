<script setup lang="ts">
/**
 * 项目命令视图：左侧是 repo 级命令列表，右侧是选中命令最近一次运行的日志。
 * 命令配置按 repoKey 共享；运行状态按当前 worktree 路径区分。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  NButton,
  NCheckbox,
  NForm,
  NFormItem,
  NIcon,
  NInput,
  NModal,
  useDialog,
} from "naive-ui";
import {
  AddOutline,
  CheckmarkCircleOutline,
  CloseCircleOutline,
  CopyOutline,
  CreateOutline,
  FolderOutline,
  PlayOutline,
  StopCircleOutline,
  StopOutline,
  TerminalOutline,
  TrashOutline,
} from "@vicons/ionicons5";
import { api } from "../../api/tauri";
import ShellCommand from "./ShellCommand.vue";
import { useAppStore } from "../../stores/app";
import { useNotify } from "../../composables/useNotify";
import { writeClipboard } from "../../utils/clipboard";
import {
  initTasks,
  latestRun,
  loadTaskLog,
  runCommand,
  stopRun,
  taskLogs,
} from "../../stores/tasks";
import type { ProjectCommand, TaskRunInfo } from "../../types";

/** 日志区最多渲染的行数，避免超长日志拖慢界面；复制时仍包含全部已缓存行。 */
const DISPLAY_LINES = 5000;

const store = useAppStore();
const message = useNotify();
const dialog = useDialog();

const commands = ref<ProjectCommand[]>([]);
const loading = ref(false);
const selectedId = ref<string | null>(null);
const starting = ref<string | null>(null);

const project = computed(() => store.activeProject);
const repoKey = computed(() => project.value?.repoKey ?? "");
const projectPath = computed(() => project.value?.path ?? "");

const selected = computed(
  () => commands.value.find((c) => c.id === selectedId.value) ?? null,
);
const selectedRun = computed(() =>
  selected.value ? latestRun(projectPath.value, selected.value.id) : undefined,
);
const log = computed(() =>
  selectedRun.value ? taskLogs.get(selectedRun.value.runId) : undefined,
);
const visibleLines = computed(() => {
  const lines = log.value?.lines ?? [];
  return lines.length > DISPLAY_LINES ? lines.slice(-DISPLAY_LINES) : lines;
});
const hiddenCount = computed(
  () => (log.value?.lines.length ?? 0) - visibleLines.value.length,
);

function runOf(cmd: ProjectCommand) {
  return latestRun(projectPath.value, cmd.id);
}

async function reload() {
  const key = repoKey.value;
  if (!key) return;
  loading.value = true;
  try {
    const list = await api.listProjectCommands(key);
    if (key !== repoKey.value) return;
    commands.value = list;
    if (!list.some((c) => c.id === selectedId.value)) {
      selectedId.value = list[0]?.id ?? null;
    }
  } catch (e) {
    message.error(String(e), { title: "读取命令失败" });
  } finally {
    loading.value = false;
  }
}

watch(repoKey, () => void reload(), { immediate: true });

watch(
  () => selectedRun.value?.runId,
  (runId) => {
    if (runId) void loadTaskLog(runId).catch(() => {});
  },
  { immediate: true },
);

// ---- 运行 / 停止 ----

async function start(cmd: ProjectCommand) {
  const p = project.value;
  if (!p) return;
  selectedId.value = cmd.id;
  starting.value = cmd.id;
  try {
    const run = await runCommand(p.repoKey, p.path, cmd.id);
    stickToBottom.value = true;
    await loadTaskLog(run.runId);
  } catch (e) {
    message.error(String(e), { title: `运行「${cmd.name}」失败`, projectPath: p.path, projectName: p.name });
  } finally {
    starting.value = null;
  }
}

function requestRun(cmd: ProjectCommand) {
  if (!cmd.confirm) {
    void start(cmd);
    return;
  }
  dialog.warning({
    title: `运行「${cmd.name}」`,
    content: () => cmd.command,
    positiveText: "运行",
    negativeText: "取消",
    onPositiveClick: () => void start(cmd),
  });
}

async function stop(run: TaskRunInfo) {
  try {
    await stopRun(run.runId);
  } catch (e) {
    message.error(String(e), { title: "停止命令失败" });
  }
}

// ---- 编辑 ----

const editorOpen = ref(false);
const editingId = ref<string | null>(null);
const formName = ref("");
const formCommand = ref("");
const formCwd = ref("");
const formConfirm = ref(false);
const saving = ref(false);

function openEditor(cmd?: ProjectCommand) {
  editingId.value = cmd?.id ?? null;
  formName.value = cmd?.name ?? "";
  formCommand.value = cmd?.command ?? "";
  formCwd.value = cmd?.cwd ?? "";
  formConfirm.value = cmd?.confirm ?? false;
  editorOpen.value = true;
}

async function persist(next: ProjectCommand[]) {
  const saved = await api.saveProjectCommands(repoKey.value, next);
  commands.value = saved;
  return saved;
}

async function saveEditor() {
  const name = formName.value.trim();
  if (!name || !formCommand.value.trim()) {
    message.warning("名称和命令不能为空");
    return;
  }
  const item: ProjectCommand = {
    id: editingId.value ?? "",
    name,
    command: formCommand.value,
    cwd: formCwd.value.trim() || null,
    confirm: formConfirm.value,
  };
  saving.value = true;
  try {
    const next = editingId.value
      ? commands.value.map((c) => (c.id === editingId.value ? item : c))
      : [...commands.value, item];
    const saved = await persist(next);
    selectedId.value = editingId.value ?? saved[saved.length - 1]?.id ?? null;
    editorOpen.value = false;
  } catch (e) {
    message.error(String(e), { title: "保存命令失败" });
  } finally {
    saving.value = false;
  }
}

function remove(cmd: ProjectCommand) {
  dialog.warning({
    title: "删除命令",
    content: `确定删除「${cmd.name}」？同仓库的所有 worktree 都会移除这个命令。`,
    positiveText: "删除",
    negativeText: "取消",
    onPositiveClick: async () => {
      try {
        await persist(commands.value.filter((c) => c.id !== cmd.id));
        if (selectedId.value === cmd.id) selectedId.value = commands.value[0]?.id ?? null;
      } catch (e) {
        message.error(String(e), { title: "删除命令失败" });
      }
    },
  });
}

// ---- 日志 ----

const logEl = ref<HTMLElement | null>(null);
const stickToBottom = ref(true);

function onLogScroll() {
  const el = logEl.value;
  if (!el) return;
  stickToBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
}

watch(
  () => [log.value?.lastSeq, selectedRun.value?.runId, selectedRun.value?.status],
  async () => {
    if (!stickToBottom.value) return;
    await nextTick();
    const el = logEl.value;
    if (el) el.scrollTop = el.scrollHeight;
  },
);

watch(selectedId, () => {
  stickToBottom.value = true;
});

async function copyLog() {
  const lines = log.value?.lines ?? [];
  try {
    await writeClipboard(lines.map((l) => l.plain).join("\n"));
    message.success("日志已复制");
  } catch (e) {
    message.error(String(e), { title: "复制失败" });
  }
}

// ---- 时间 ----

const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  void initTasks();
  timer = setInterval(() => (now.value = Date.now()), 1000);
});
onBeforeUnmount(() => clearInterval(timer));

/** 超过这么久没有新输出时，在末尾提示「N 秒无新输出」。 */
const QUIET_HINT_SECS = 10;

/** 距最近一次输出（没有输出时从开始运行算起）的秒数。 */
const quietFor = computed(() => {
  const run = selectedRun.value;
  if (!run || run.status !== "running") return null;
  const since = Math.max(log.value?.lastOutputAt ?? 0, run.startedAt);
  return Math.max(0, Math.floor((now.value - since) / 1000));
});

function duration(run: TaskRunInfo) {
  return formatSecs(Math.round(((run.finishedAt ?? now.value) - run.startedAt) / 1000));
}

function formatSecs(secs: number) {
  const s = Math.max(0, secs);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

function statusLabel(run: TaskRunInfo) {
  switch (run.status) {
    case "running":
      return "运行中";
    case "success":
      return "成功";
    case "stopped":
      return "已停止";
    default:
      return run.exitCode != null ? `失败 · 退出码 ${run.exitCode}` : "失败";
  }
}

/** 运行结束时间的相对描述，用在列表卡片上。 */
function ago(ts: number) {
  const secs = Math.max(0, Math.floor((now.value - ts) / 1000));
  if (secs < 60) return "刚刚";
  const m = Math.floor(secs / 60);
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.floor(h / 24)} 天前`;
}

function firstLine(text: string) {
  const lines = text.split("\n");
  return lines.length > 1 ? `${lines[0]} …` : lines[0];
}
</script>

<template>
  <div class="commands">
    <aside class="list-pane">
      <header class="pane-head">
        <span class="pane-title">命令</span>
        <NButton size="tiny" quaternary @click="openEditor()">
          <template #icon><NIcon :component="AddOutline" /></template>
          新增
        </NButton>
      </header>

      <div class="list" role="listbox" aria-label="项目命令">
        <div v-if="loading && !commands.length" class="empty"><span class="spinner" aria-hidden="true" />加载中…</div>
        <div v-else-if="!commands.length" class="empty">
          <NIcon :component="TerminalOutline" :size="22" />
          <p>还没有命令</p>
          <p class="hint">添加常用命令（如 <code>make deploy</code>），同仓库的所有 worktree 共享。</p>
          <NButton size="small" @click="openEditor()">新增命令</NButton>
        </div>
        <div
          v-for="cmd in commands"
          :key="cmd.id"
          class="row"
          :class="{ active: cmd.id === selectedId, running: runOf(cmd)?.status === 'running' }"
          role="option"
          :aria-selected="cmd.id === selectedId"
          tabindex="0"
          @click="selectedId = cmd.id"
          @keydown.enter="selectedId = cmd.id"
        >
          <div class="row-head">
            <span class="state" :class="runOf(cmd)?.status ?? 'idle'" :title="runOf(cmd) ? statusLabel(runOf(cmd)!) : '尚未运行'">
              <span v-if="runOf(cmd)?.status === 'running'" class="spinner" aria-hidden="true" />
              <NIcon
                v-else-if="runOf(cmd)"
                :component="runOf(cmd)!.status === 'success' ? CheckmarkCircleOutline : runOf(cmd)!.status === 'stopped' ? StopCircleOutline : CloseCircleOutline"
                :size="15"
              />
              <span v-else class="idle-dot" aria-hidden="true" />
            </span>
            <span class="row-name">{{ cmd.name }}</span>
            <span v-if="cmd.confirm" class="tag" title="运行前需要确认">需确认</span>
            <div class="row-ops" @click.stop @keydown.enter.stop>
              <NButton size="tiny" quaternary class="op-extra" title="编辑" aria-label="编辑" @click="openEditor(cmd)">
                <template #icon><NIcon :component="CreateOutline" /></template>
              </NButton>
              <NButton size="tiny" quaternary class="op-extra" title="删除" aria-label="删除" @click="remove(cmd)">
                <template #icon><NIcon :component="TrashOutline" /></template>
              </NButton>
              <NButton
                v-if="runOf(cmd)?.status === 'running'"
                size="tiny"
                quaternary
                type="error"
                title="停止"
                aria-label="停止"
                @click="stop(runOf(cmd)!)"
              >
                <template #icon><NIcon :component="StopOutline" /></template>
              </NButton>
              <NButton
                v-else
                size="tiny"
                quaternary
                type="primary"
                title="运行"
                aria-label="运行"
                :loading="starting === cmd.id"
                @click="requestRun(cmd)"
              >
                <template #icon><NIcon :component="PlayOutline" /></template>
              </NButton>
            </div>
          </div>
          <code class="row-cmd" :title="cmd.command"><span class="row-prompt" aria-hidden="true">$</span><ShellCommand :command="firstLine(cmd.command)" /></code>
          <div v-if="runOf(cmd) || cmd.cwd" class="row-meta">
            <template v-if="runOf(cmd)">
              <span class="meta-status" :class="runOf(cmd)!.status">{{ statusLabel(runOf(cmd)!) }}</span>
              <span>{{ duration(runOf(cmd)!) }}</span>
              <span v-if="runOf(cmd)!.finishedAt">{{ ago(runOf(cmd)!.finishedAt!) }}</span>
            </template>
            <span v-if="cmd.cwd" class="cwd" :title="`工作目录：${cmd.cwd}`">
              <NIcon :component="FolderOutline" :size="12" />{{ cmd.cwd }}
            </span>
          </div>
        </div>
      </div>
    </aside>

    <section class="log-pane">
      <template v-if="selected">
        <header class="pane-head log-head">
          <div class="log-title">
            <span class="pane-title">{{ selected.name }}</span>
            <template v-if="selectedRun">
              <span class="badge" :class="selectedRun.status">{{ statusLabel(selectedRun) }}</span>
              <span class="meta">{{ duration(selectedRun) }}</span>
            </template>
            <span v-else class="meta">尚未运行</span>
          </div>
          <div class="log-ops">
            <NButton v-if="log?.lines.length" size="tiny" quaternary @click="copyLog">
              <template #icon><NIcon :component="CopyOutline" /></template>
              复制
            </NButton>
            <NButton
              v-if="selectedRun?.status === 'running'"
              size="tiny"
              type="error"
              secondary
              @click="stop(selectedRun)"
            >
              <template #icon><NIcon :component="StopOutline" /></template>
              停止
            </NButton>
            <NButton
              v-else
              size="tiny"
              type="primary"
              secondary
              :loading="starting === selected.id"
              @click="requestRun(selected)"
            >
              <template #icon><NIcon :component="PlayOutline" /></template>
              {{ selectedRun ? "重新运行" : "运行" }}
            </NButton>
          </div>
        </header>
        <div ref="logEl" class="log" role="log" aria-live="polite" @scroll="onLogScroll">
          <div v-if="!selectedRun" class="log-empty">
            <pre class="preview"><ShellCommand :command="selected.command" /></pre>
            <p>点击「运行」执行，输出会显示在这里。</p>
          </div>
          <template v-else>
            <div v-if="hiddenCount > 0 || log?.truncated" class="log-note">
              仅显示最近 {{ visibleLines.length }} 行，复制可获取全部已缓存日志。
            </div>
            <div v-for="line in visibleLines" :key="line.seq" class="line" :class="line.stream"><template v-if="line.plain"><span
                v-for="(seg, i) in line.segments"
                :key="i"
                :style="seg.style || undefined"
              >{{ seg.text }}</span></template><template v-else>{{ " " }}</template></div>
            <div v-if="selectedRun.status === 'running'" class="live" role="status">
              <span class="spinner" aria-hidden="true" />
              <span>运行中 · 已运行 {{ duration(selectedRun) }}</span>
              <span v-if="quietFor !== null && quietFor >= QUIET_HINT_SECS" class="quiet">
                · {{ formatSecs(quietFor) }}无新输出
              </span>
            </div>
          </template>
        </div>
      </template>
      <div v-else class="log-empty center">选择左侧命令查看日志</div>
    </section>

    <NModal
      v-model:show="editorOpen"
      preset="card"
      :title="editingId ? '编辑命令' : '新增命令'"
      style="width: 560px"
    >
      <NForm label-placement="top" size="small" @submit.prevent>
        <NFormItem label="名称">
          <NInput v-model:value="formName" placeholder="部署" maxlength="60" />
        </NFormItem>
        <NFormItem label="命令">
          <NInput
            v-model:value="formCommand"
            type="textarea"
            class="mono"
            :autosize="{ minRows: 3, maxRows: 10 }"
            placeholder="make deploy"
          />
        </NFormItem>
        <NFormItem label="工作目录（相对项目根目录，可留空）">
          <NInput v-model:value="formCwd" placeholder="例如 deploy" />
        </NFormItem>
        <NCheckbox v-model:checked="formConfirm">运行前确认</NCheckbox>
        <p class="form-hint">
          使用登录 shell 的环境变量执行，多行按脚本依次运行。不支持需要交互输入的命令。
        </p>
      </NForm>
      <template #footer>
        <div class="footer">
          <NButton @click="editorOpen = false">取消</NButton>
          <NButton type="primary" :loading="saving" @click="saveEditor">保存</NButton>
        </div>
      </template>
    </NModal>
  </div>
</template>

<style scoped>
.commands {
  display: flex;
  min-height: 0;
  height: 100%;
  background: var(--bg-editor);
}

.list-pane {
  width: 300px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-right: 1px solid var(--border);
  background: var(--bg-panel);
}

.pane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: var(--chrome-h);
  padding: 0 10px 0 12px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.pane-title {
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.list {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 32px 18px;
  color: var(--text-dim);
  text-align: center;
}

.empty p {
  margin: 0;
}

.empty .hint {
  font-size: 12px;
  color: var(--text-faint);
  margin-bottom: 8px;
}

.list {
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 7px 6px 8px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius);
  background: var(--bg-editor);
  cursor: pointer;
  transition: border-color 0.12s, background-color 0.12s;
}

.row:hover {
  border-color: var(--border);
  background: var(--bg-hover);
}

.row.active {
  border-color: var(--chrome-selected-edge);
  background: var(--chrome-selected-bg);
}

.row.running {
  box-shadow: inset 3px 0 0 var(--info);
}

.row:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: 1px;
}

.row-head {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 22px;
}

.row-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
  color: var(--text);
}

.tag {
  flex-shrink: 0;
  padding: 0 5px;
  border-radius: var(--radius-pill);
  font-size: 11px;
  line-height: 16px;
  background: var(--warn-soft);
  color: var(--warn);
}

.row-cmd {
  display: block;
  padding: 3px 8px;
  border-left: 2px solid var(--border-strong);
  border-radius: 0 calc(var(--radius) - 2px) calc(var(--radius) - 2px) 0;
  background: color-mix(in srgb, var(--bg-muted) 70%, transparent);
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row-prompt {
  margin-right: 6px;
  color: var(--text-faint);
  user-select: none;
}

.row-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 10px;
  padding-left: 1px;
  font-size: 11.5px;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
}

.meta-status.running { color: var(--info); }
.meta-status.success { color: var(--ok); }
.meta-status.failed { color: var(--danger); }

.cwd {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--mono);
}

.state {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  flex-shrink: 0;
}

.idle-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  border: 1.5px solid var(--text-faint);
}

.spinner {
  display: inline-block;
  width: 11px;
  height: 11px;
  flex-shrink: 0;
  border: 1.5px solid color-mix(in srgb, var(--info) 25%, transparent);
  border-top-color: var(--info);
  border-radius: 50%;
  animation: cmd-spin 0.8s linear infinite;
}

@keyframes cmd-spin {
  to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
  .spinner { animation-duration: 2.4s; }
}

.live {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
  font-family: var(--sans);
  color: var(--info);
}

.live .quiet {
  color: var(--text-faint);
}

.state.success { color: var(--ok); }
.state.failed { color: var(--danger); }
.state.stopped { color: var(--text-faint); }

.row-ops {
  display: flex;
  flex-shrink: 0;
  margin: -2px 0;
}

/* 编辑/删除只在悬停、选中或键盘聚焦时出现，平时不占位，让名称有更多空间。 */
.row:not(:hover):not(.active):not(:focus-within) .row-ops .op-extra {
  display: none;
}

.log-pane {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.log-head {
  background: var(--bg-toolbar);
}

.log-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.log-ops {
  display: flex;
  gap: 6px;
  flex-shrink: 0;
}

.badge {
  flex-shrink: 0;
  padding: 1px 7px;
  border-radius: var(--radius-pill);
  font-size: 11.5px;
  background: var(--bg-muted);
  color: var(--text-dim);
}

.badge.running { background: var(--info-soft); color: var(--info); }
.badge.success { background: var(--ok-soft); color: var(--ok); }
.badge.failed { background: var(--danger-soft); color: var(--danger); }

.meta {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
}

.log {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 8px 12px 16px;
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.55;
  color: var(--text);
  user-select: text;
}

.line {
  white-space: pre-wrap;
  word-break: break-all;
}

/* stderr 不再整体标红：很多工具把进度和普通信息写到 stderr，颜色交给程序自己的颜色码。 */
.line.err { color: var(--text); }
.line.sys { color: var(--text-faint); }

/* ANSI 16 色调色板（亮色主题）。 */
.log {
  --ansi-0: #24292f;
  --ansi-1: #cf222e;
  --ansi-2: #116329;
  --ansi-3: #8a6100;
  --ansi-4: #0550ae;
  --ansi-5: #8250df;
  --ansi-6: #1b7c83;
  --ansi-7: #6e7781;
  --ansi-8: #57606a;
  --ansi-9: #a40e26;
  --ansi-10: #1a7f37;
  --ansi-11: #9a6700;
  --ansi-12: #0969da;
  --ansi-13: #a475f9;
  --ansi-14: #3192aa;
  --ansi-15: #8c959f;
}

/* 深色主题下提高亮度，保证在深色背景上可读。 */
:global([data-theme="dark"]) .log {
  --ansi-0: #6e7681;
  --ansi-1: #ff7b72;
  --ansi-2: #3fb950;
  --ansi-3: #d29922;
  --ansi-4: #58a6ff;
  --ansi-5: #bc8cff;
  --ansi-6: #39c5cf;
  --ansi-7: #b1bac4;
  --ansi-8: #8b949e;
  --ansi-9: #ffa198;
  --ansi-10: #56d364;
  --ansi-11: #e3b341;
  --ansi-12: #79c0ff;
  --ansi-13: #d2a8ff;
  --ansi-14: #56d4dd;
  --ansi-15: #f0f6fc;
}

.log-note {
  margin-bottom: 6px;
  font-family: var(--sans);
  color: var(--text-faint);
}

.log-empty {
  color: var(--text-dim);
  font-family: var(--sans);
}

.log-empty.center {
  flex: 1;
  display: grid;
  place-items: center;
}

.log-empty p {
  margin: 8px 0 0;
}

.preview {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-muted);
  font-family: var(--mono);
  white-space: pre-wrap;
  color: var(--text);
}

.mono :deep(textarea) {
  font-family: var(--mono);
}

.form-hint {
  margin: 10px 0 0;
  font-size: 12px;
  color: var(--text-faint);
}

.footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
