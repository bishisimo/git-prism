<script setup lang="ts">
/**
 * 项目主视图分段导航。
 * 在概览 / 变更 / 分支 / 文件 / 引用日志之间切换；⌘/Ctrl+1–5 与方向键均可操作。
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
const trackRef = ref<HTMLElement | null>(null);
const btnRefs: HTMLButtonElement[] = [];
const ready = ref(false);
const thumb = ref({ width: 0, x: 0 });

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

function updateThumb() {
  const track = trackRef.value;
  const active = btnRefs[TABS.findIndex((t) => t.id === view.value)];
  if (!track || !active) return;
  const tr = track.getBoundingClientRect();
  const ar = active.getBoundingClientRect();
  thumb.value = {
    width: ar.width,
    x: ar.left - tr.left,
  };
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

let ro: ResizeObserver | null = null;

onMounted(() => {
  window.addEventListener("keydown", onGlobalKeydown);
  ro = new ResizeObserver(() => updateThumb());
  if (trackRef.value) ro.observe(trackRef.value);
  void nextTick(() => {
    updateThumb();
    requestAnimationFrame(() => {
      ready.value = true;
    });
  });
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onGlobalKeydown);
  ro?.disconnect();
});

watch([view, changeBadge], async () => {
  await nextTick();
  updateThumb();
});
</script>

<template>
  <nav class="nav" aria-label="项目视图">
    <div ref="trackRef" class="track" role="tablist">
      <div
        class="thumb"
        :class="{ ready }"
        :style="{
          width: `${thumb.width}px`,
          transform: `translateX(${thumb.x}px)`,
        }"
        aria-hidden="true"
      />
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
  padding: 0 12px 8px;
}

.track {
  position: relative;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 2px;
  padding: 3px;
  border-radius: var(--radius-lg);
  background: var(--bg-muted);
}

.thumb {
  position: absolute;
  top: 3px;
  bottom: 3px;
  left: 0;
  border-radius: var(--radius);
  background: var(--bg-elevated);
  box-shadow: var(--shadow-soft);
  pointer-events: none;
  z-index: 0;
}

.thumb.ready {
  transition:
    transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1),
    width 180ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.item {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 0;
  height: 30px;
  padding: 0 8px;
  border: none;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text-dim);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
  cursor: pointer;
  user-select: none;
}

.item:hover {
  color: var(--text);
}

.item:not(.active):hover {
  background: color-mix(in srgb, var(--bg-hover) 70%, transparent);
}

.item.active {
  color: var(--accent-deep);
}

.item:focus {
  outline: none;
}

.item:focus-visible {
  box-shadow: var(--focus-ring);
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
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 8px;
  display: inline-grid;
  place-items: center;
  font-size: 10px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.badge.warn {
  color: var(--warn);
  background: var(--warn-soft);
}

.badge.danger {
  color: var(--danger);
  background: var(--danger-soft);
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

@media (prefers-reduced-motion: reduce) {
  .thumb.ready {
    transition: none;
  }
}
</style>
