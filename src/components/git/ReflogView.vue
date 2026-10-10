<script setup lang="ts">
import { computed, h, ref, watch, type Component } from "vue";
import {
  NButton,
  NDropdown,
  NIcon,
  NSelect,
  NSpin,
  useDialog,
} from "naive-ui";
import { useNotify } from "../../composables/useNotify";
import type { DropdownOption, SelectOption } from "naive-ui";
import { ArrowUndoOutline } from "@vicons/ionicons5";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import type { ReflogEntry } from "../../types";

type ResetMode = "soft" | "mixed" | "hard";

/** 右键菜单项语义色：图标必用，危险项可同时着色文案。 */
type MenuTone = "warn" | "danger" | "dim";

const MENU_TONE: Record<MenuTone, string> = {
  warn: "var(--warn)",
  danger: "var(--danger)",
  dim: "var(--text-dim)",
};

function menuIcon(icon: Component, tone?: MenuTone) {
  return () =>
    h(
      NIcon,
      { size: 15, color: tone ? MENU_TONE[tone] : undefined },
      { default: () => h(icon) },
    );
}

function menuLabel(text: string, tone?: MenuTone) {
  if (!tone) return text;
  return () => h("span", { style: { color: MENU_TONE[tone] } }, text);
}

function menuItem(opts: {
  label: string;
  key: string;
  icon?: Component;
  tone?: MenuTone;
  colorLabel?: boolean;
  disabled?: boolean;
  children?: DropdownOption[];
}): DropdownOption {
  return {
    key: opts.key,
    label: opts.colorLabel ? menuLabel(opts.label, opts.tone) : opts.label,
    icon: opts.icon ? menuIcon(opts.icon, opts.tone) : undefined,
    disabled: opts.disabled,
    children: opts.children,
  };
}

const store = useAppStore();
const message = useNotify();
const dialog = useDialog();

const loading = ref(false);
const resetting = ref(false);
const entries = ref<ReflogEntry[]>([]);
const filter = ref("");
/** HEAD 或本地分支名 */
const refTarget = ref("HEAD");

const menuShow = ref(false);
const menuX = ref(0);
const menuY = ref(0);
const menuEntry = ref<ReflogEntry | null>(null);

const refOptions = computed<SelectOption[]>(() => {
  const opts: SelectOption[] = [{ label: "HEAD", value: "HEAD" }];
  const branch = store.activeProject?.branch;
  if (branch && branch !== "HEAD") {
    opts.push({ label: branch, value: branch });
  }
  return opts;
});

const filtered = computed(() => {
  const q = filter.value.trim().toLowerCase();
  if (!q) return entries.value;
  return entries.value.filter(
    (e) =>
      e.hash.toLowerCase().includes(q) ||
      e.shortHash.toLowerCase().includes(q) ||
      e.selector.toLowerCase().includes(q) ||
      e.action.toLowerCase().includes(q) ||
      e.subject.toLowerCase().includes(q),
  );
});

const menuOptions = computed<DropdownOption[]>(() => {
  const e = menuEntry.value;
  if (!e) return [];
  return [
    menuItem({
      label: `重置当前分支到 ${e.shortHash}…`,
      key: "reset",
      icon: ArrowUndoOutline,
      tone: "warn",
      disabled: resetting.value,
      children: [
        menuItem({
          label: "Soft — 仅移动 HEAD，保留暂存区与工作区",
          key: "reset-soft",
          icon: ArrowUndoOutline,
          tone: "dim",
        }),
        menuItem({
          label: "Mixed — 保留工作区，重置暂存区（默认）",
          key: "reset-mixed",
          icon: ArrowUndoOutline,
          tone: "warn",
        }),
        menuItem({
          label: "Hard — 丢弃暂存区与工作区全部改动",
          key: "reset-hard",
          icon: ArrowUndoOutline,
          tone: "danger",
          colorLabel: true,
        }),
      ],
    }),
  ];
});

async function reload() {
  const project = store.activeProject;
  if (!project) return;
  loading.value = true;
  try {
    entries.value = await api.listReflog(
      project.path,
      150,
      refTarget.value === "HEAD" ? "HEAD" : refTarget.value,
    );
  } catch (e) {
    message.error(String(e));
    entries.value = [];
  } finally {
    loading.value = false;
  }
}

function onContext(e: MouseEvent, entry: ReflogEntry) {
  e.preventDefault();
  menuEntry.value = entry;
  menuX.value = e.clientX;
  menuY.value = e.clientY;
  menuShow.value = true;
}

function onMenuSelect(key: string | number) {
  menuShow.value = false;
  if (key === "reset-soft") confirmReset("soft");
  if (key === "reset-mixed") confirmReset("mixed");
  if (key === "reset-hard") confirmReset("hard");
}

function confirmReset(mode: ResetMode) {
  const project = store.activeProject;
  const entry = menuEntry.value;
  if (!project || !entry || resetting.value) return;

  const branch = store.activeProject?.branch || "HEAD";
  const short = entry.shortHash;
  const label = entry.action || entry.subject;

  if (mode === "hard") {
    dialog.error({
      title: "硬重置",
      content: `将把当前分支「${branch}」硬重置到 ${short}（${entry.selector} · ${label}）。\n\n未提交的暂存区与工作区改动都会被丢弃。确定继续？`,
      positiveText: "硬重置",
      negativeText: "取消",
      onPositiveClick: () => runReset(entry.hash, mode),
    });
    return;
  }

  const modeTitle = mode === "soft" ? "软重置" : "混合重置";
  const modeDesc =
    mode === "soft"
      ? "仅移动 HEAD，暂存区与工作区中的改动都会保留。"
      : "移动 HEAD 并重置暂存区；工作区文件改动会保留（可能变为未暂存）。";

  dialog.warning({
    title: modeTitle,
    content: `将把当前分支「${branch}」重置到 ${short}（${entry.selector} · ${label}）。\n\n${modeDesc}`,
    positiveText: mode === "soft" ? "软重置" : "混合重置",
    negativeText: "取消",
    onPositiveClick: () => runReset(entry.hash, mode),
  });
}

async function runReset(hash: string, mode: ResetMode) {
  const project = store.activeProject;
  if (!project || resetting.value) return;
  resetting.value = true;
  try {
    const msg = await api.resetTo(project.path, hash, mode);
    message.success(msg);
    await store.refreshActiveProject();
    await reload();
  } catch (e) {
    message.error(String(e));
  } finally {
    resetting.value = false;
  }
}

watch(
  () => [store.activeProject?.path, refTarget.value] as const,
  () => {
    void reload();
  },
  { immediate: true },
);
</script>

<template>
  <div class="reflog">
    <div class="toolbar">
      <NSelect
        v-model:value="refTarget"
        :options="refOptions"
        size="small"
        class="ref-select"
      />
      <input
        v-model="filter"
        class="filter"
        type="search"
        placeholder="筛选 hash / 动作 / 说明…"
      />
      <NButton size="small" quaternary :loading="loading" @click="reload">
        刷新
      </NButton>
    </div>
    <p class="hint">
      高级：查看 {{ refTarget }} 的引用日志。右键可将当前分支软 / 混合 / 硬重置到该条目（对应
      <code>git reset</code>）。条目可能随 gc 过期。
    </p>

    <NSpin :show="loading" class="body">
      <div class="list">
        <button
          v-for="e in filtered"
          :key="`${e.selector}-${e.hash}`"
          type="button"
          class="row"
          :class="{ head: e.index === 0 }"
          :title="e.hash"
          @contextmenu="onContext($event, e)"
        >
          <span class="sel">{{ e.selector }}</span>
          <span class="hash">{{ e.shortHash }}</span>
          <span class="action">{{ e.action }}</span>
          <span class="subject">{{ e.subject }}</span>
          <span class="time">{{ e.relativeTime }}</span>
        </button>
        <div v-if="!filtered.length" class="empty">
          {{ filter.trim() ? "无匹配条目" : "暂无 reflog" }}
        </div>
      </div>
    </NSpin>

    <NDropdown
      placement="bottom-start"
      trigger="manual"
      :x="menuX"
      :y="menuY"
      :show="menuShow"
      :options="menuOptions"
      @select="onMenuSelect"
      @clickoutside="menuShow = false"
      @update:show="(v: boolean) => (menuShow = v)"
    />
  </div>
</template>

<style scoped>
.reflog {
  flex: 1;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-window);
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px 0;
  flex-shrink: 0;
}

.ref-select {
  width: 160px;
  flex-shrink: 0;
}

.filter {
  flex: 1;
  min-width: 0;
  height: 28px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-panel);
  color: var(--text);
  padding: 0 10px;
  font-size: 13px;
  outline: none;
}

.filter:focus {
  border-color: var(--accent);
}

.hint {
  margin: 8px 16px 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-faint);
  flex-shrink: 0;
}

.hint code {
  font-family: var(--mono);
  font-size: 11.5px;
}

.body {
  flex: 1;
  min-height: 0;
  margin-top: 8px;
}

.body :deep(.n-spin-container),
.body :deep(.n-spin-content) {
  height: 100%;
}

.list {
  height: 100%;
  overflow: auto;
  margin: 8px 12px 12px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-soft);
}

.row {
  display: grid;
  grid-template-columns: 110px 72px minmax(140px, 1.2fr) minmax(120px, 1fr) 88px;
  gap: 10px;
  align-items: center;
  width: 100%;
  border: none;
  background: transparent;
  text-align: left;
  padding: 9px 12px;
  border-radius: var(--radius);
  cursor: default;
  color: var(--text);
  font-size: 12.5px;
}

.row:hover {
  background: var(--bg-hover);
}

.row.head {
  background: color-mix(in srgb, var(--accent-soft) 70%, transparent);
}

.sel,
.hash {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--text-dim);
}

.hash {
  color: var(--accent-deep);
  font-weight: 600;
}

.action {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.subject {
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.time {
  text-align: right;
  color: var(--text-faint);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.empty {
  padding: 32px;
  text-align: center;
  color: var(--text-faint);
  font-size: 13px;
}

@media (max-width: 900px) {
  .row {
    grid-template-columns: 100px 64px 1fr 80px;
  }
  .subject {
    display: none;
  }
}
</style>
