<script setup lang="ts">
import ProjectStatus from "../common/ProjectStatus.vue";
import { computed, ref } from "vue";
import { NButton, NDropdown, NIcon, NInput } from "naive-ui";
import { useAppStore } from "../../stores/app";
import SaveBlueprintModal from "../shell/SaveBlueprintModal.vue";
import BlueprintWizardModal from "../shell/BlueprintWizardModal.vue";

import { CloudDownloadOutline, FolderOutline, GitBranchOutline } from "@vicons/ionicons5";
import { projectMatchesStatus, type ProjectStatusFilter } from "../../utils/projectStatusFilter";
import type { WorkspaceFetchStatus } from "../../utils/workspaceFetch";
const query = ref("");
const status = ref<ProjectStatusFilter>("all");
const store = useAppStore();
const fetchState = computed(() => {
  const current = store.workspaceFetch;
  if (!current || current.workspaceId !== store.activeWorkspace?.id) return null;
  return current;
});
const fetchItems = computed(() => fetchState.value?.items ?? []);
const fetchRunning = computed(() => !!fetchState.value?.running);
const fetchBusyElsewhere = computed(() => !!store.workspaceFetch?.running && store.workspaceFetch.workspaceId !== store.activeWorkspace?.id);
const fetchSettled = computed(() => fetchItems.value.filter((item) => item.status === "done" || item.status === "failed").length);
const fetchFailed = computed(() => fetchItems.value.some((item) => item.status === "failed"));
const fetchLabels: Record<WorkspaceFetchStatus, string> = {
  pending: "等待",
  running: "获取中",
  done: "完成",
  failed: "失败",
};
const filters: { key: ProjectStatusFilter; label: string }[] = [{key:'all',label:'全部'},{key:'changed',label:'变更'},{key:'sync',label:'同步'},{key:'conflict',label:'操作'}];
const projects = computed(() => (store.activeWorkspace?.projects ?? []).filter(p => projectMatchesStatus(p,status.value) && `${p.name} ${p.branch} ${p.path}`.toLowerCase().includes(query.value.toLowerCase())));
const blueprintOptions = [{key:'manage',label:'管理蓝图'},{key:'save',label:'保存为蓝图'},{key:'create',label:'从蓝图创建'}];
function onBlueprint(key: string) { if(key==='manage') openBlueprints(); if(key==='save') saveShow.value=true; if(key==='create') wizardShow.value=true; }

const saveShow = ref(false);
const wizardShow = ref(false);

const fetchBlockedTitle = computed(() => {
  if (!store.activeWorkspace?.projects.length) return "工作区没有项目";
  if (store.workspaceFetch?.running && store.workspaceFetch.workspaceId !== store.activeWorkspace.id) {
    return "另一个工作区正在获取远程更新";
  }
  return "获取工作区全部项目的远程更新，不修改工作区文件";
});

function openProject(id: string) {
  store.selectProject(id);
}

/** 进入蓝图管理页（直接改 mainView，避免 store 方法 HMR 丢失）。 */
function openBlueprints() {
  const ws = store.activeWorkspace;
  if (!ws) return;
  ws.selectedProjectId = null;
  ws.mainView = "blueprints";
  store.blueprintsPageOpen = true;
}
</script>

<template>
  <div v-if="store.activeWorkspace" class="overview">
    <header class="head">
      <div class="titles">
        <h2>{{ store.activeWorkspace.name }}</h2>
        <p class="sub">{{ store.activeWorkspace.rootPath }}</p>
      </div>
      <div class="head-actions">
        <NButton
          size="small"
          :loading="fetchRunning"
          :disabled="fetchRunning || fetchBusyElsewhere || !store.activeWorkspace.projects.length"
          :title="fetchBlockedTitle"
          :aria-label="fetchRunning ? `获取中 ${fetchSettled}/${fetchItems.length}` : '获取全部'"
          @click="store.fetchWorkspaceRemotes()"
        >
          <template #icon><NIcon :component="CloudDownloadOutline" /></template>
          {{ fetchRunning ? `获取中 ${fetchSettled}/${fetchItems.length}` : "获取全部" }}
        </NButton>
        <NDropdown trigger="click" :options="blueprintOptions" @select="onBlueprint"><NButton size="small">蓝图 ▾</NButton></NDropdown>
        <NButton size="small" type="primary" @click="store.openAddProject()">＋ 添加项目</NButton>
      </div>
    </header>
    <section
      v-if="fetchState && (fetchRunning || fetchFailed)"
      class="fetch-progress"
      role="status"
      aria-live="polite"
      :aria-busy="fetchRunning"
    >
      <header>
        <strong>{{ fetchRunning ? "正在获取远程" : "部分项目获取失败" }}</strong>
        <span>{{ fetchSettled }}/{{ fetchItems.length }}</span>
        <button v-if="!fetchRunning" type="button" @click="store.dismissWorkspaceFetch()">关闭</button>
      </header>
      <ul>
        <li v-for="item in fetchItems" :key="item.id">
          <span class="fetch-name">{{ item.name }}</span>
          <span class="fetch-state" :class="item.status" :title="item.error">
            {{ fetchLabels[item.status] }}<template v-if="item.error"> · {{ item.error }}</template>
          </span>
        </li>
      </ul>
    </section>
    <div class="filters">
      <div class="filter-buttons"><button v-for="f in filters" :key="f.key" :aria-pressed="status === f.key" @click="status = f.key">{{ f.label }} <span>{{ store.activeWorkspace.projects.filter(p => projectMatchesStatus(p, f.key)).length }}</span></button></div>
      <NInput v-model:value="query" clearable size="small" placeholder="搜索项目或分支…" :input-props="{ 'aria-label': '搜索项目或分支' }" />
    </div>
    <div class="project-grid">
      <button v-for="p in projects" :key="p.id" class="project-card" :title="p.path" @click="openProject(p.id)">
        <span class="card-identity"><span class="repo-icon"><NIcon :component="FolderOutline" :size="17" /></span><span class="card-name"><strong>{{ p.name }}</strong><small>{{ p.isWorktree ? '关联工作树' : '本地仓库' }}</small></span></span>
        <span class="card-branch"><NIcon :component="GitBranchOutline" :size="15" />{{ p.branch || '未检出分支' }}</span>
        <span class="card-status"><ProjectStatus :summary="p.summary" /></span>
      </button>
    </div>
    <div v-if="!projects.length" class="empty-hint">
      <p>{{ store.activeWorkspace.projects.length ? '没有匹配的项目' : '工作区暂无项目' }}</p>
      <NButton v-if="!store.activeWorkspace.projects.length" @click="store.openAddProject()">添加项目</NButton>
      <NButton v-else @click="query = ''; status = 'all'">清除筛选</NButton>
    </div>

    <SaveBlueprintModal v-model:show="saveShow" />
    <BlueprintWizardModal v-model:show="wizardShow" />
  </div>
</template>

<style scoped>
.overview { flex: 1; overflow: auto; padding: 24px; background: var(--bg-window); }
.head { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 22px; }
.titles { min-width: 0; } h2 { margin: 0 0 6px; font-size: 22px; } .sub { margin: 0; color: var(--text-dim); font: 12px var(--mono); overflow-wrap: anywhere; }
.head-actions { display: flex; gap: 8px; flex-shrink: 0; }
.fetch-progress { max-width: 480px; margin: -6px 0 16px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-panel); }
.fetch-progress header { display: flex; align-items: center; gap: 8px; font-size: 13px; }
.fetch-progress header span { color: var(--text-dim); font: 12px var(--mono); }
.fetch-progress header button { margin-left: auto; padding: 4px 0; border: 0; background: transparent; color: var(--text-dim); cursor: pointer; }
.fetch-progress ul { max-height: 168px; margin: 8px 0 0; padding: 0; overflow: auto; list-style: none; }
.fetch-progress li { display: flex; align-items: baseline; gap: 12px; padding: 4px 0; font-size: 12px; }
.fetch-name { flex: 0 1 42%; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fetch-state { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-faint); }
.fetch-state.running { color: var(--info); }
.fetch-state.done { color: var(--ok); }
.fetch-state.failed { color: var(--danger); }
.filters { display: flex; justify-content: space-between; gap: 12px; margin-bottom: 16px; }
.filters :deep(.n-input) { width: 240px; }
.filter-buttons { display: flex; gap: 4px; }
.filter-buttons button { padding: 6px 10px; background: transparent; color: var(--text-dim); border: 1px solid transparent; border-radius: var(--radius); cursor: pointer; white-space: nowrap; }
.filter-buttons button[aria-pressed=true] { color: var(--text); border-color: var(--border-strong); background: var(--bg-muted); }
.filter-buttons span { margin-left: 6px; color: var(--text-faint); }
.project-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 350px)); gap: 14px; }
.project-card { display: flex; flex-direction: column; gap: 16px; min-width: 0; padding: 15px; text-align: left; color: var(--text); background: var(--bg-panel); border: 1px solid var(--border); border-radius: 8px; cursor: pointer; }
.project-card:hover { border-color: var(--selected-border); background: var(--bg-active); }
.card-identity,.card-branch { display: flex; gap: 9px; align-items: center; min-width: 0; }
.card-identity strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; }
.card-identity small { display: block; margin-top: 5px; color: var(--text-faint); font-size: 10px; }
.card-branch { color: var(--text-dim); font: 12px var(--mono); overflow-wrap: anywhere; }
.card-name { flex: 1; min-width: 0; }
.repo-icon { display: grid; place-items: center; width: 32px; height: 32px; border: 1px solid var(--border-strong); border-radius: 7px; background: var(--bg-muted); color: var(--text-dim); flex-shrink: 0; }
.card-status i { width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
.card-status { display: flex; align-items: center; gap: 6px; border-top: 1px solid var(--border); padding-top: 12px; font-size: 12px; }
.ok { color: var(--ok); }.warn { color: var(--warn); }.danger { color: var(--danger); }.sync { color: var(--info); }
.empty-hint { padding: 32px; text-align: center; color: var(--text-dim); }
@media(max-width:760px) { .overview { padding: 16px; }.head,.filters { flex-wrap: wrap; }.filters :deep(.n-input) { width: 100%; } }
</style>
