<script setup lang="ts">
/**
 * 项目主视图分段导航。
 * 在概览 / 变更 / 分支 / 文件 / 引用日志之间切换；⌘/Ctrl+1–5 与方向键均可操作。
 */
import { computed, nextTick, onBeforeUnmount, onMounted } from "vue";
import { NIcon } from "naive-ui";
import {
  FolderOpenOutline,
  GitBranchOutline,
  GitCompareOutline,
  PulseOutline,
  TimeOutline,
} from "@vicons/ionicons5";
import { useAppStore } from "../../stores/app";
import type { MainView } from "../../types";

type ProjectTab = Extract<
  MainView,
  "project-overview" | "changes" | "branches" | "files" | "reflog"
>;

const TABS: {
  id: ProjectTab;
  label: string;
  shortcut: string;
  icon: typeof PulseOutline;
}[] = [
  { id: "project-overview", label: "概览", shortcut: "1", icon: PulseOutline },
  { id: "changes", label: "变更", shortcut: "2", icon: GitCompareOutline },
  { id: "branches", label: "分支", shortcut: "3", icon: GitBranchOutline },
  { id: "files", label: "文件", shortcut: "4", icon: FolderOpenOutline },
  { id: "reflog", label: "引用日志", shortcut: "5", icon: TimeOutline },
];

const store = useAppStore();
const btnRefs: HTMLButtonElement[] = [];

const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

const view = computed<ProjectTab>(() => {
  const v = store.activeWorkspace?.mainView;
  if (v && TABS.some((t) => t.id === v)) return v as ProjectTab;
  return "project-overview";
});

const changeBadge = computed(() => {
  const s = store.activeProject?.summary;
  if (!s) return null;
  if (s.conflicted) return { text: "!", tone: "danger" as const };
  const n = s.stagedCount + s.unstagedCount;
  if (n > 0) return { text: n > 99 ? "99+" : String(n), tone: "warn" as const };
  if (s.dirty) return { text: "•", tone: "warn" as const };
  return null;
});

function setBtnRef(el: unknown, i: number) {
  if (el instanceof HTMLButtonElement) btnRefs[i] = el;
}

function select(id: ProjectTab) {
  if (view.value === id) return;
  store.setMainView(id);
}

function onTabKeydown(e: KeyboardEvent, index: number) {
  let next = -1;
  if (e.key === "ArrowRight") next = (index + 1) % TABS.length;
  else if (e.key === "ArrowLeft") next = (index - 1 + TABS.length) % TABS.length;
  else if (e.key === "Home") next = 0;
  else if (e.key === "End") next = TABS.length - 1;
  if (next < 0) return;
  e.preventDefault();
  select(TABS[next].id);
  void nextTick(() => btnRefs[next]?.focus());
}

function onGlobalKeydown(e: KeyboardEvent) {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
  const n = Number(e.key);
  if (n < 1 || n > TABS.length) return;
  e.preventDefault();
  select(TABS[n - 1].id);
}

onMounted(() => {
  window.addEventListener("keydown", onGlobalKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onGlobalKeydown);
});
</script>

<template>
  <nav class="nav" aria-label="项目视图">
    <div class="track" role="tablist">
      <button
        v-for="(tab, i) in TABS"
        :key="tab.id"
        :ref="(el) => setBtnRef(el, i)"
        type="button"
        class="item"
        :class="{ active: view === tab.id }"
        role="tab"
        :aria-selected="view === tab.id"
        :tabindex="view === tab.id ? 0 : -1"
        :title="`${tab.label} (${mod}${tab.shortcut})`"
        @click="select(tab.id)"
        @keydown="onTabKeydown($event, i)"
      >
        <NIcon class="icon" :component="tab.icon" :size="15" />
        <span class="label">{{ tab.label }}</span>
        <span
          v-if="tab.id === 'changes' && changeBadge"
          class="badge"
          :class="changeBadge.tone"
        >{{ changeBadge.text }}</span>
      </button>
    </div>
  </nav>
</template>

<style scoped>
.nav {
  container-type: inline-size;
  padding: 0 12px;
  border-top: 1px solid var(--border-subtle);
  background: color-mix(in srgb, var(--bg-toolbar) 84%, var(--bg-window));
}

.track {
  display: flex;
  align-items: stretch;
  gap: 4px;
}

.item {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 0;
  height: var(--chrome-h);
  padding: 0 12px;
  border: none;
  border-bottom: 2px solid transparent;
  border-radius: 0;
  background: transparent;
  color: var(--text-dim);
  font: inherit;
  font-size: 13px;
  font-weight: 400;
  cursor: pointer;
  user-select: none;
}

.item:hover {
  color: var(--text);
  background: color-mix(in srgb, var(--bg-hover) 70%, transparent);
}

.item.active {
  color: var(--accent-deep);
  font-weight: 650;
  border-bottom-color: var(--accent);
}

.item:focus {
  outline: none;
}

.item:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: -1px;
}

.icon {
  flex-shrink: 0;
  opacity: 0.85;
}

.item.active .icon {
  opacity: 1;
}

.label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.badge {
  flex-shrink: 0;
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.badge.warn {
  color: var(--warn);
}

.badge.danger {
  color: var(--danger);
}

@container (max-width: 560px) {
  .label {
    display: none;
  }

  .item {
    gap: 4px;
    padding: 0 6px;
  }
}

</style>
