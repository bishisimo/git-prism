<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  NBadge,
  NButton,
  NIcon,
  NPopover,
  NSelect,
  useDialog,
  useMessage,
} from "naive-ui";
import {
  CheckmarkDoneOutline,
  NotificationsOutline,
  RefreshOutline,
  SwapVerticalOutline,
} from "@vicons/ionicons5";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import {
  groupWatchEventsByRemote,
  isLatestWatchEvent,
  shortOid,
} from "../../utils/branchWatch";
import { presentConflictPause } from "../../utils/conflictFlow";
import type { ProjectRef, WatchEvent } from "../../types";

const props = defineProps<{
  probing?: boolean;
}>();

const emit = defineEmits<{
  probe: [];
}>();

const store = useAppStore();
const message = useMessage();
const dialog = useDialog();
const open = ref(false);
const busyId = ref<string | null>(null);
const selectedRemoteKey = ref<string | null>(null);
/** 右侧面板选用的本地执行路径（按 remote） */
const pathByRemote = ref<Record<string, string>>({});

const unread = computed(() => store.unreadWatchCount);
/** 仅未读；每项目每分支只保留最新一条。 */
const groups = computed(() =>
  groupWatchEventsByRemote(store.settings.watchEvents),
);

watch(open, (show) => {
  if (show && store.sparseWatchEvents().length) {
    void emit("probe");
  }
});

watch(
  groups,
  (gs) => {
    if (!gs.length) {
      selectedRemoteKey.value = null;
      return;
    }
    if (!selectedRemoteKey.value || !gs.some((g) => g.remoteKey === selectedRemoteKey.value)) {
      selectedRemoteKey.value = gs[0].remoteKey;
    }
  },
  { immediate: true },
);

const activeGroup = computed(
  () => groups.value.find((g) => g.remoteKey === selectedRemoteKey.value) ?? null,
);

function unreadInGroup(g: { events: WatchEvent[] }): number {
  return g.events.filter((e) => !e.read).length;
}

function projectsFor(remoteKey: string): ProjectRef[] {
  return store.findProjectsByRemoteKey(remoteKey);
}

function pathOptions(remoteKey: string) {
  return projectsFor(remoteKey).map((p) => ({
    label: `${p.name}${p.branch ? ` · ${p.branch}` : ""}${p.isWorktree ? " (wt)" : ""}`,
    value: p.path,
  }));
}

function selectedPath(remoteKey: string): string | null {
  const opts = pathOptions(remoteKey);
  if (!opts.length) return null;
  const cur = pathByRemote.value[remoteKey];
  if (cur && opts.some((o) => o.value === cur)) return cur;
  const active = store.activeProject;
  if (active?.remoteKey === remoteKey) return active.path;
  return opts[0].value;
}

function setPath(remoteKey: string, path: string) {
  pathByRemote.value = { ...pathByRemote.value, [remoteKey]: path };
}

function remoteRef(ev: WatchEvent): string {
  const watch = store.settings.watchedBaselines.find(
    (w) => w.remoteKey === ev.remoteKey && w.branch === ev.branch,
  );
  const remote = watch?.remoteName || "origin";
  return `${remote}/${ev.branch}`;
}

function authorsLine(ev: WatchEvent): string {
  const authors = ev.authors ?? [];
  if (!authors.length) {
    return ev.commitCount ? "作者待同步" : "作者待同步（点刷新重试）";
  }
  if (authors.length <= 2) return authors.join("、");
  return `${authors.slice(0, 2).join("、")} 等 ${authors.length} 人`;
}

function commitCountLabel(ev: WatchEvent): string {
  const n = ev.commitCount ?? ev.commits?.length ?? 0;
  if (!n) return "有更新";
  return `${n} 个提交`;
}

/** 左侧列表：只展示名称末段，如 org/repo → repo。 */
function shortProjectName(label: string): string {
  const s = (label || "").trim().replace(/\/+$/, "");
  if (!s) return "项目";
  const i = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  return i >= 0 ? s.slice(i + 1) : s;
}

async function updateBaseline(ev: WatchEvent) {
  const path = selectedPath(ev.remoteKey);
  if (!path) {
    message.warning("请先打开该远程对应的本地项目");
    return;
  }
  busyId.value = ev.id;
  const toast = message.loading(`正在更新 ${ev.branch}…`, { duration: 0 });
  try {
    const rref = remoteRef(ev);
    await api.updateBranch(path, rref, true);
    try {
      await api.updateBranch(path, ev.branch, false, rref);
    } catch {
      // 本地无该分支或已分叉
    }
    toast.destroy();
    message.success(`已更新 ${ev.label} · ${ev.branch}`);
    await store.markWatchEventRead(ev.id);
    await store.refreshAllProjects();
  } catch (e) {
    toast.destroy();
    message.error(String(e));
  } finally {
    busyId.value = null;
  }
}

function confirmRebase(ev: WatchEvent) {
  const path = selectedPath(ev.remoteKey);
  if (!path) {
    message.warning("请先打开该远程对应的本地项目");
    return;
  }
  const project = projectsFor(ev.remoteKey).find((p) => p.path === path);
  const current = project?.branch ?? "当前分支";
  const upstream = remoteRef(ev);
  dialog.warning({
    title: "变基到基线",
    content: `在「${project?.name ?? path}」上将「${current}」变基到「${upstream}」。\n\n建议先更新基线。工作区须干净；已推送分支之后可能需要 force-with-lease。`,
    positiveText: "变基",
    negativeText: "取消",
    onPositiveClick: () => runRebase(ev, path, upstream),
  });
}

async function runRebase(ev: WatchEvent, path: string, upstream: string) {
  busyId.value = ev.id;
  try {
    try {
      await api.updateBranch(path, upstream, true);
    } catch {
      // continue
    }
    const result = await api.startRebase(path, upstream);
    if (result.conflict) {
      message.info("变基暂停，需要处理冲突");
      await store.markWatchEventRead(ev.id);
      const proj = store.allOpenProjects().find((p) => p.path === path);
      if (proj) {
        for (const ws of store.workspaces) {
          if (ws.projects.some((p) => p.id === proj.id)) {
            store.selectWorkspace(ws.id);
            store.selectProject(proj.id);
            break;
          }
        }
      }
      await presentConflictPause(store);
      return;
    }
    message.success(result.message);
    await store.markWatchEventRead(ev.id);
    await store.refreshAllProjects();
  } catch (e) {
    message.error(String(e));
  } finally {
    busyId.value = null;
  }
}

async function markAllRead() {
  await store.markAllWatchEventsRead();
}

async function markProjectRead() {
  const key = activeGroup.value?.remoteKey;
  if (!key) return;
  await store.markRemoteWatchEventsRead(key);
}

function openSettings() {
  open.value = false;
  store.openSettings("watches");
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return "";
  }
}
</script>

<template>
  <NPopover
    v-model:show="open"
    trigger="click"
    placement="bottom-end"
    :width="560"
    raw
    :show-arrow="false"
  >
    <template #trigger>
      <NBadge :value="unread" :max="99" :show-zero="false" type="warning">
        <NButton quaternary size="tiny" title="基线更新通知">
          <template #icon>
            <NIcon :component="NotificationsOutline" />
          </template>
        </NButton>
      </NBadge>
    </template>

    <div class="watch-panel">
      <header class="head">
        <span class="title">基线通知</span>
        <div class="head-actions">
          <NButton
            quaternary
            size="tiny"
            title="立即探测"
            :loading="props.probing"
            @click="emit('probe')"
          >
            <template #icon><NIcon :component="RefreshOutline" /></template>
          </NButton>
          <NButton quaternary size="tiny" title="清理全部过时（保留每分支最新）" @click="markAllRead">
            <template #icon><NIcon :component="CheckmarkDoneOutline" /></template>
          </NButton>
        </div>
      </header>

      <div v-if="!groups.length" class="empty">
        暂无通知。可在
        <button type="button" class="link" @click="openSettings">设置 → 基线订阅</button>
        中先添加远程项目再选择分支，或在分支右键「关注基线」。
      </div>

      <div v-else class="split">
        <aside class="proj-list">
          <button
            v-for="g in groups"
            :key="g.remoteKey"
            type="button"
            class="proj-item"
            :class="{ active: g.remoteKey === selectedRemoteKey }"
            :title="g.remoteKey"
            @click="selectedRemoteKey = g.remoteKey"
          >
            <span class="proj-name">{{ shortProjectName(g.label) }}</span>
            <span v-if="unreadInGroup(g)" class="proj-badge">{{ unreadInGroup(g) }}</span>
          </button>
        </aside>

        <section v-if="activeGroup" class="detail">
          <header class="detail-head">
            <div class="detail-top">
              <div class="detail-title">
                <span class="detail-label">{{ activeGroup.label }}</span>
                <span class="detail-sub">最新分支变动</span>
              </div>
              <NButton size="tiny" secondary @click="markProjectRead">
                清理过时
              </NButton>
            </div>
            <div v-if="pathOptions(activeGroup.remoteKey).length" class="detail-path">
              <NSelect
                size="tiny"
                :value="selectedPath(activeGroup.remoteKey)"
                :options="pathOptions(activeGroup.remoteKey)"
                :consistent-menu-width="false"
                placeholder="执行用本地项目"
                @update:value="(v: string) => setPath(activeGroup!.remoteKey, v)"
              />
            </div>
            <div v-else class="no-local">未打开本地项目</div>
          </header>

          <div class="event-list">
            <article
              v-for="ev in activeGroup.events"
              :key="ev.id"
              class="event"
              :class="{
                stale: !isLatestWatchEvent(activeGroup.events, ev),
                read: ev.read,
              }"
            >
              <div class="event-top">
                <span class="branch">{{ ev.branch }}</span>
                <span class="count">{{ commitCountLabel(ev) }}</span>
                <span class="tips">{{ shortOid(ev.oldTip) }}→{{ shortOid(ev.newTip) }}</span>
                <span v-if="ev.read" class="read-tag">已读</span>
              </div>
              <div class="authors">{{ authorsLine(ev) }}</div>
              <ul v-if="ev.commits?.length" class="commits">
                <li v-for="c in ev.commits.slice(0, 4)" :key="c.hash">
                  <span class="c-author">{{ c.author }}</span>
                  <span class="c-subj" :title="c.subject">{{ c.subject || "(无说明)" }}</span>
                </li>
              </ul>
              <div class="meta">{{ formatTime(ev.detectedAt) }}</div>
              <div class="event-actions">
                <template v-if="isLatestWatchEvent(activeGroup.events, ev)">
                  <NButton
                    size="tiny"
                    :disabled="!selectedPath(ev.remoteKey)"
                    :loading="busyId === ev.id"
                    @click="updateBaseline(ev)"
                  >
                    更新基线
                  </NButton>
                  <NButton
                    size="tiny"
                    type="warning"
                    secondary
                    :disabled="!selectedPath(ev.remoteKey)"
                    :loading="busyId === ev.id"
                    @click="confirmRebase(ev)"
                  >
                    <template #icon><NIcon :component="SwapVerticalOutline" /></template>
                    变基到此
                  </NButton>
                  <NButton
                    v-if="!ev.read"
                    size="tiny"
                    quaternary
                    @click="store.markWatchEventRead(ev.id)"
                  >
                    已读
                  </NButton>
                </template>
                <template v-else>
                  <span class="stale-tag">历史</span>
                  <NButton size="tiny" quaternary @click="store.markWatchEventRead(ev.id)">
                    已读
                  </NButton>
                </template>
              </div>
            </article>
          </div>
        </section>
      </div>

      <footer class="foot">
        <span class="foot-hint">作者来自 git 提交；平台 MR 合入人需对接托管 API</span>
        <button type="button" class="link" @click="openSettings">管理订阅…</button>
      </footer>
    </div>
  </NPopover>
</template>

<style scoped>
.watch-panel {
  width: 560px;
  max-height: min(72vh, 560px);
  display: flex;
  flex-direction: column;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.12);
  overflow: hidden;
}

.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.head-actions {
  display: flex;
  gap: 2px;
}

.empty {
  padding: 20px 16px;
  font-size: 12px;
  color: var(--text-dim);
  line-height: 1.5;
}

.split {
  display: grid;
  grid-template-columns: 148px minmax(0, 1fr);
  min-height: 220px;
  flex: 1;
  overflow: hidden;
}

.proj-list {
  border-right: 1px solid var(--border);
  overflow: auto;
  background: color-mix(in srgb, var(--bg-muted) 55%, transparent);
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.proj-item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  border: none;
  background: transparent;
  text-align: left;
  padding: 8px 8px;
  border-radius: 6px;
  cursor: pointer;
  color: var(--text-dim);
}

.proj-item:hover {
  background: rgba(255, 255, 255, 0.55);
  color: var(--text);
}

.proj-item.active {
  background: var(--bg-panel);
  color: var(--text);
  box-shadow: inset 2px 0 0 var(--accent);
}

.proj-name {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.proj-badge {
  flex-shrink: 0;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: var(--warn);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  display: grid;
  place-items: center;
}

.proj-count {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--text-faint);
}

.detail {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
}

.detail-head {
  padding: 10px 12px 8px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.detail-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.detail-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.detail-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.detail-sub {
  font-size: 11px;
  color: var(--text-faint);
  flex-shrink: 0;
}

.detail-path {
  max-width: 280px;
}

.no-local {
  font-size: 11px;
  color: var(--warn);
}

.event-list {
  overflow: auto;
  flex: 1;
  padding: 4px 0;
}

.event {
  padding: 10px 12px 12px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
  background: color-mix(in srgb, var(--accent) 6%, transparent);
}

.event.stale {
  background: transparent;
  opacity: 0.78;
}

.event.read {
  background: transparent;
  opacity: 0.72;
}

.read-tag {
  font-size: 10px;
  font-weight: 600;
  color: var(--text-faint);
  border: 1px solid var(--border);
  border-radius: 3px;
  padding: 0 5px;
  line-height: 16px;
}

.event-top {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.branch {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  font-family: var(--font-mono, ui-monospace, monospace);
}

.count {
  font-size: 11px;
  color: var(--accent);
  font-weight: 600;
}

.tips {
  font-size: 10px;
  color: var(--text-faint);
  font-family: var(--font-mono, ui-monospace, monospace);
}

.authors {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-dim);
}

.commits {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.commits li {
  display: grid;
  grid-template-columns: 72px minmax(0, 1fr);
  gap: 8px;
  font-size: 11px;
  line-height: 1.35;
}

.c-author {
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.c-subj {
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meta {
  margin-top: 6px;
  font-size: 10px;
  color: var(--text-faint);
}

.event-actions {
  margin-top: 8px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.stale-tag {
  font-size: 11px;
  color: var(--text-faint);
  margin-right: 4px;
}

.foot {
  padding: 8px 12px;
  border-top: 1px solid var(--border);
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.foot-hint {
  font-size: 10px;
  color: var(--text-faint);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.link {
  border: none;
  background: none;
  padding: 0;
  color: var(--accent);
  font-size: 12px;
  cursor: pointer;
  flex-shrink: 0;
}

.link:hover {
  text-decoration: underline;
}
</style>
