<script setup lang="ts">
/**
 * 项目主视图分段导航。
 * 在项目工作视图间切换；⌘/Ctrl+1–4 与方向键均可操作。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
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
  "changes" | "branches" | "files" | "reflog"
>;

const TABS: {
  id: ProjectTab;
  label: string;
  shortcut: string;
  icon: typeof PulseOutline;
}[] = [
  { id: "changes", label: "变更", shortcut: "1", icon: GitCompareOutline },
  { id: "branches", label: "分支", shortcut: "2", icon: GitBranchOutline },
  { id: "files", label: "文件", shortcut: "3", icon: FolderOpenOutline },
  { id: "reflog", label: "引用日志", shortcut: "4", icon: TimeOutline },
];

const store = useAppStore();
const btnRefs: HTMLButtonElement[] = [];
const lastProjectView = ref<ProjectTab>("changes");

const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

const view = computed<ProjectTab | null>(() => {
  const v = store.activeWorkspace?.mainView;
  if (v && TABS.some((t) => t.id === v)) return v as ProjectTab;
  return null;
});

watch(view, (next) => {
  if (next) lastProjectView.value = next;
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

function openOverview() {
  if (view.value === null) {
    store.setMainView(lastProjectView.value);
    return;
  }
  store.setMainView("project-overview");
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
    <div class="track" role="tablist" aria-label="项目工作视图">
      <button
        v-for="(tab, i) in TABS"
        :key="tab.id"
        :ref="(el) => setBtnRef(el, i)"
        type="button"
        class="item"
        :class="{ active: view === tab.id }"
        role="tab"
        :aria-selected="view === tab.id"
        :tabindex="view === tab.id || (view === null && i === 0) ? 0 : -1"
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
    <span class="nav-divider" aria-hidden="true" />
    <button
      type="button"
      class="item overview-item"
      :class="{ active: view === null }"
      :aria-pressed="view === null"
      :title="view === null ? '返回上一个项目视图' : '查看项目概览'"
      @click="openOverview"
    >
      <NIcon class="icon" :component="PulseOutline" :size="15" />
      <span class="label">概览</span>
    </button>
  </nav>
</template>

<style scoped>
.nav {
  container-type: inline-size;
  padding: 0 12px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-toolbar);
  display: flex;
  align-items: stretch;
}

.track {
  display: flex;
  align-items: stretch;
  gap: 4px;
}

.nav-divider {
  width: 1px;
  height: 18px;
  margin: 0 4px;
  align-self: center;
  background: var(--border);
  flex-shrink: 0;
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

.overview-item {
  flex-shrink: 0;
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
