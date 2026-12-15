<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { NIcon, NPopover } from "naive-ui";
import {
  ChevronDownOutline,
  CloseOutline,
  FolderOpenOutline,
  GitBranchOutline,
  PinOutline,
  Pin,
  SearchOutline,
} from "@vicons/ionicons5";
import { homeDir } from "@tauri-apps/api/path";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import { useNotify } from "../../composables/useNotify";
import {
  buildEntries,
  displayParent,
  filterEntries,
  highlightParts,
  matchIndices,
  matchProjects,
  relativeTime,
  type SwitcherEntry,
  type SwitcherProject,
  type SwitcherSection,
} from "../../utils/workspaceSwitcher";

type Item =
  | { kind: "workspace"; key: string; entry: SwitcherEntry }
  | { kind: "project"; key: string; entry: SwitcherEntry; project: SwitcherProject };

const emit = defineEmits<{ new: []; blueprint: [] }>();

const store = useAppStore();
const message = useNotify();

const show = ref(false);
const query = ref("");
const activeIndex = ref(0);
const home = ref<string | null>(null);
const missing = ref(new Set<string>());
const now = ref(Date.now());
const inputRef = ref<HTMLInputElement | null>(null);
const rowRefs: (HTMLElement | null)[] = [];

const SECTION_LABEL: Record<SwitcherSection, string> = {
  open: "已打开",
  pinned: "固定",
  recent: "最近",
};

const entries = computed(() =>
  buildEntries({
    open: store.workspaces.map((w) => ({
      id: w.id,
      name: w.name,
      rootPath: w.rootPath,
      projectCount: w.projects.length,
      dirtyCount: w.projects.filter(
        (p) => p.summary.dirty || p.summary.conflicted || (p.summary.op && p.summary.op !== "none"),
      ).length,
      projects: w.projects.map((p) => ({ id: p.id, name: p.name })),
    })),
    activeId: store.activeWorkspaceId,
    pinned: store.settings.pinnedWorkspaces ?? [],
    recent: store.settings.recentWorkspaces,
    meta: store.settings.workspaceMeta ?? {},
  }),
);

const searching = computed(() => query.value.trim().length > 0);
const workspaceHits = computed(() => filterEntries(entries.value, query.value));
const projectHits = computed(() => matchProjects(entries.value, query.value));

/** 键盘导航用的扁平列表：搜索时工作区结果在前、项目结果在后。 */
const visible = computed<Item[]>(() => {
  const ws: Item[] = workspaceHits.value.map((entry) => ({ kind: "workspace", key: `w:${entry.path}`, entry }));
  if (!searching.value) return ws;
  const projects: Item[] = projectHits.value.map((h) => ({
    kind: "project",
    key: `p:${h.entry.path}:${h.project.id ?? h.project.name}`,
    entry: h.entry,
    project: h.project,
  }));
  return [...ws, ...projects];
});

const sectionCounts = computed(() => {
  const counts: Record<SwitcherSection, number> = { open: 0, pinned: 0, recent: 0 };
  for (const e of entries.value) counts[e.section] += 1;
  return counts;
});

/** 某一行上方要显示的分组标题；不需要时返回 null。 */
function headerAt(index: number): string | null {
  const item = visible.value[index];
  const prev = visible.value[index - 1];
  if (searching.value) {
    if (prev && prev.kind === item.kind) return null;
    return item.kind === "workspace"
      ? `工作区 (${workspaceHits.value.length})`
      : `项目 (${projectHits.value.length})`;
  }
  if (prev && prev.entry.section === item.entry.section) return null;
  return `${SECTION_LABEL[item.entry.section]} (${sectionCounts.value[item.entry.section]})`;
}

function nameParts(text: string) {
  return highlightParts(text, matchIndices(query.value, text));
}

function metaText(entry: SwitcherEntry): string {
  const parts: string[] = [];
  if (entry.projectCount != null) parts.push(`${entry.projectCount} 项目`);
  if (entry.dirtyCount) parts.push(`${entry.dirtyCount} 有改动`);
  if (entry.section !== "open") {
    const t = relativeTime(entry.lastOpenedAt, now.value);
    if (t) parts.push(t);
  }
  return parts.join(" · ");
}

function isMissing(entry: SwitcherEntry) {
  return entry.section !== "open" && missing.value.has(entry.path);
}

async function refreshMissing() {
  const paths = entries.value.filter((e) => e.section !== "open").map((e) => e.path);
  if (!paths.length) {
    missing.value = new Set();
    return;
  }
  try {
    const exists = await api.checkPathsExist(paths);
    missing.value = new Set(paths.filter((_, i) => !exists[i]));
  } catch {
    missing.value = new Set();
  }
}

watch(show, async (open) => {
  if (!open) return;
  query.value = "";
  now.value = Date.now();
  // 默认高亮第一个非当前工作区，方便 Enter 直接切过去
  const firstOther = visible.value.findIndex((item) => !item.entry.current);
  activeIndex.value = firstOther >= 0 ? firstOther : 0;
  // 先确认哪些目录已失效，再只给仍存在且缺元数据的条目补扫
  void refreshMissing().then(() => {
    const meta = store.settings.workspaceMeta ?? {};
    const paths = entries.value
      .filter((e) => e.section !== "open" && !meta[e.path] && !missing.value.has(e.path))
      .map((e) => e.path);
    void store.backfillWorkspaceMeta(paths);
  });
  await nextTick();
  inputRef.value?.focus();
  scrollActiveIntoView();
});

watch(query, () => {
  activeIndex.value = 0;
  void nextTick(scrollActiveIntoView);
});

function scrollActiveIntoView() {
  rowRefs[activeIndex.value]?.scrollIntoView({ block: "nearest" });
}

function moveActive(delta: number) {
  const n = visible.value.length;
  if (!n) return;
  activeIndex.value = (activeIndex.value + delta + n) % n;
  void nextTick(scrollActiveIntoView);
}

async function choose(item: Item, background = false) {
  const entry = item.entry;
  if (isMissing(entry)) {
    message.warning("该目录已不存在，可从列表中移除");
    return;
  }
  show.value = false;
  if (item.kind === "project") {
    const wasOpen = !!entry.workspaceId;
    const found = await store.openWorkspaceProject(entry.path, item.project, { activate: !background });
    const opened = store.workspaces.some((w) => w.rootPath === entry.path);
    if (opened && !found) message.warning(`${entry.name} 里已找不到项目 ${item.project.name}`);
    else if (background && opened && !wasOpen) message.success(`已在后台打开 ${entry.name}`);
    return;
  }
  if (entry.workspaceId) {
    store.selectWorkspace(entry.workspaceId);
    return;
  }
  await store.openWorkspacePath(entry.path, { activate: !background });
  if (background && store.workspaces.some((w) => w.rootPath === entry.path)) {
    message.success(`已在后台打开 ${entry.name}`);
  }
}

function onInputKeydown(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    moveActive(1);
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    moveActive(-1);
  } else if (e.key === "Enter") {
    e.preventDefault();
    const item = visible.value[activeIndex.value];
    if (item) void choose(item, e.metaKey || e.ctrlKey);
  } else if (e.key === "Escape") {
    e.preventDefault();
    if (query.value) query.value = "";
    else show.value = false;
  }
}

async function togglePin(entry: SwitcherEntry) {
  try {
    await store.pinWorkspace(entry.path, !entry.pinned);
  } catch (err) {
    message.error(String(err));
  }
  inputRef.value?.focus();
}

async function forget(entry: SwitcherEntry) {
  try {
    await store.forgetRecentWorkspace(entry.path);
  } catch (err) {
    message.error(String(err));
  }
  activeIndex.value = Math.min(activeIndex.value, Math.max(0, visible.value.length - 1));
  inputRef.value?.focus();
}

async function reveal(entry: SwitcherEntry) {
  try {
    await revealItemInDir(entry.path);
  } catch (err) {
    message.error(String(err));
  }
}

function footer(action: "open" | "new" | "blueprint") {
  show.value = false;
  if (action === "open") void store.pickAndOpenWorkspace();
  else if (action === "new") emit("new");
  else emit("blueprint");
}

function onGlobalKeydown(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing) return;
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
  if (e.key !== "k" && e.key !== "K") return;
  e.preventDefault();
  show.value = !show.value;
}

onMounted(() => {
  window.addEventListener("keydown", onGlobalKeydown);
  homeDir()
    .then((h) => (home.value = h))
    .catch(() => (home.value = null));
});
onBeforeUnmount(() => window.removeEventListener("keydown", onGlobalKeydown));

const isMac = navigator.platform.toLowerCase().includes("mac");
const shortcutLabel = isMac ? "⌘K" : "Ctrl+K";
</script>

<template>
  <NPopover
    v-model:show="show"
    trigger="click"
    placement="bottom-start"
    :show-arrow="false"
    raw
    class="ws-switcher-popover"
  >
    <template #trigger>
      <button
        type="button"
        class="ws-switch-trigger"
        :title="`切换或打开工作区（${shortcutLabel}）`"
        aria-label="切换或打开工作区"
        aria-haspopup="dialog"
        :aria-expanded="show"
      >
        <NIcon :component="ChevronDownOutline" :size="15" />
      </button>
    </template>

    <div class="switcher" role="dialog" aria-label="切换工作区">
      <div class="search">
        <NIcon :component="SearchOutline" :size="14" class="search-icon" />
        <input
          ref="inputRef"
          v-model="query"
          type="text"
          placeholder="搜索工作区、路径或项目名…"
          spellcheck="false"
          autocomplete="off"
          role="combobox"
          aria-controls="ws-switcher-list"
          :aria-activedescendant="visible.length ? `ws-sw-${activeIndex}` : undefined"
          @keydown="onInputKeydown"
        />
        <kbd>{{ shortcutLabel }}</kbd>
      </div>

      <div id="ws-switcher-list" class="list" role="listbox">
        <template v-for="(item, index) in visible" :key="item.key">
          <div v-if="headerAt(index)" class="section-head">{{ headerAt(index) }}</div>
          <div
            :id="`ws-sw-${index}`"
            :ref="(el) => (rowRefs[index] = el as HTMLElement | null)"
            class="row"
            role="option"
            :aria-selected="index === activeIndex"
            :class="{
              active: index === activeIndex,
              current: item.kind === 'workspace' && item.entry.current,
              missing: isMissing(item.entry),
            }"
            :title="item.entry.path"
            @mousemove="activeIndex = index"
            @click="choose(item, $event.metaKey || $event.ctrlKey)"
          >
            <template v-if="item.kind === 'workspace'">
              <span
                class="dot"
                :class="{ open: item.entry.section === 'open', dirty: !!item.entry.dirtyCount }"
                aria-hidden="true"
              />
              <span class="main">
                <span class="name">
                  <template v-for="(part, pi) in nameParts(item.entry.name)" :key="pi">
                    <mark v-if="part.hit">{{ part.text }}</mark>
                    <template v-else>{{ part.text }}</template>
                  </template>
                </span>
                <span class="parent">{{ displayParent(item.entry.path, home) }}</span>
              </span>
              <span class="meta">
                <span v-if="item.entry.current" class="badge">当前</span>
                <span v-if="isMissing(item.entry)" class="badge warn">已失效</span>
                <span v-else>{{ metaText(item.entry) }}</span>
              </span>
              <span class="row-actions" @click.stop>
                <button
                  type="button"
                  class="icon-btn"
                  :class="{ on: item.entry.pinned }"
                  :title="item.entry.pinned ? '取消固定' : '固定到顶部'"
                  :aria-label="item.entry.pinned ? `取消固定 ${item.entry.name}` : `固定 ${item.entry.name}`"
                  @click="togglePin(item.entry)"
                >
                  <NIcon :component="item.entry.pinned ? Pin : PinOutline" :size="13" />
                </button>
                <button
                  v-if="!isMissing(item.entry)"
                  type="button"
                  class="icon-btn"
                  title="在访达中显示"
                  :aria-label="`在访达中显示 ${item.entry.name}`"
                  @click="reveal(item.entry)"
                >
                  <NIcon :component="FolderOpenOutline" :size="13" />
                </button>
                <button
                  v-if="item.entry.section !== 'open'"
                  type="button"
                  class="icon-btn"
                  title="从最近列表移除"
                  :aria-label="`从最近列表移除 ${item.entry.name}`"
                  @click="forget(item.entry)"
                >
                  <NIcon :component="CloseOutline" :size="13" />
                </button>
              </span>
            </template>
            <template v-else>
              <NIcon :component="GitBranchOutline" :size="13" class="project-icon" aria-hidden="true" />
              <span class="main">
                <span class="name">
                  <template v-for="(part, pi) in nameParts(item.project.name)" :key="pi">
                    <mark v-if="part.hit">{{ part.text }}</mark>
                    <template v-else>{{ part.text }}</template>
                  </template>
                </span>
                <span class="parent">位于 {{ item.entry.name }} · {{ displayParent(item.entry.path, home) }}</span>
              </span>
              <span class="meta">
                <span v-if="isMissing(item.entry)" class="badge warn">已失效</span>
                <span v-else-if="item.entry.current" class="badge">当前</span>
                <span v-else>{{ item.entry.section === "open" ? "已打开" : relativeTime(item.entry.lastOpenedAt, now) }}</span>
              </span>
              <span class="row-actions" />
            </template>
          </div>
        </template>
        <div v-if="!visible.length" class="empty">
          {{ searching ? "没有匹配的工作区或项目" : "还没有打开过工作区" }}
        </div>
      </div>

      <div class="footer">
        <button type="button" @click="footer('open')">打开其他工作区…</button>
        <button type="button" @click="footer('new')">新建…</button>
        <button type="button" @click="footer('blueprint')">从蓝图创建…</button>
        <span class="hint">↑↓ 选择 · Enter 打开 · {{ isMac ? "⌘" : "Ctrl+" }}Enter 后台打开</span>
      </div>
    </div>
  </NPopover>
</template>

<style scoped>
.ws-switch-trigger {
  width: 28px;
  height: 32px;
  margin: 0 0 0 2px;
  border: none;
  background: transparent;
  color: var(--text-on-chrome-dim);
  cursor: pointer;
  border-radius: var(--radius);
  display: grid;
  place-items: center;
}
.ws-switch-trigger:hover,
.ws-switch-trigger[aria-expanded="true"] {
  background: var(--bg-hover);
  color: var(--text-on-chrome);
}

.switcher {
  width: min(480px, calc(100vw - 24px));
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-elevated);
  color: var(--text);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.search {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px;
  height: 40px;
  border-bottom: 1px solid var(--border-subtle);
}
.search-icon { color: var(--text-faint); flex-shrink: 0; }
.search input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 13px;
}
.search input::placeholder { color: var(--text-faint); }
kbd {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-faint);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 1px 5px;
}

.list {
  max-height: min(420px, calc(100vh - 180px));
  overflow-y: auto;
  padding: 4px;
}

.section-head {
  padding: 8px 8px 4px;
  font-size: 11px;
  color: var(--text-faint);
  letter-spacing: 0.3px;
}

.row {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 0 8px;
  border-radius: var(--radius);
  cursor: pointer;
}
.row.active { background: var(--bg-hover); }
.row.current .name { color: var(--accent); }
.row.missing .main { opacity: 0.5; }

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  background: transparent;
}
.dot.open { background: var(--ok); opacity: 0.5; }
.project-icon { color: var(--text-faint); flex-shrink: 0; margin-left: -3px; }
.dot.dirty { background: var(--warn); opacity: 1; }

.main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.25;
}
.name,
.parent {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.name { font-size: 13px; }
.name mark {
  background: transparent;
  color: var(--accent);
  font-weight: 650;
}
.parent {
  font-size: 11px;
  color: var(--text-faint);
  font-family: var(--mono);
}

.meta {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-dim);
  white-space: nowrap;
}
.badge {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent);
}
.badge.warn { background: var(--warn-soft); color: var(--warn); }

.row-actions {
  display: flex;
  gap: 2px;
  flex-shrink: 0;
  width: 70px;
  justify-content: flex-end;
}
.icon-btn {
  width: 22px;
  height: 22px;
  border: none;
  background: transparent;
  color: var(--text-faint);
  border-radius: var(--radius-sm);
  display: grid;
  place-items: center;
  cursor: pointer;
  opacity: 0;
}
.icon-btn.on { opacity: 1; color: var(--accent); }
.row.active .icon-btn,
.icon-btn:focus-visible { opacity: 1; }
.icon-btn:hover { background: var(--bg-active); color: var(--text); }

.empty {
  padding: 24px 8px;
  text-align: center;
  font-size: 12px;
  color: var(--text-faint);
}

.footer {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 8px;
  border-top: 1px solid var(--border-subtle);
}
.footer button {
  border: none;
  background: transparent;
  color: var(--text-dim);
  font: inherit;
  font-size: 12px;
  padding: 4px 8px;
  border-radius: var(--radius-sm);
  cursor: pointer;
}
.footer button:hover { background: var(--bg-hover); color: var(--text); }
.hint {
  margin-left: auto;
  font-size: 10px;
  color: var(--text-faint);
  white-space: nowrap;
}
@media (max-width: 560px) {
  .hint { display: none; }
}
</style>
