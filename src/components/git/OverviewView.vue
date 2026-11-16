<script setup lang="ts">
import { computed, ref } from "vue";
import { NButton, NDropdown, NIcon, NInput } from "naive-ui";
import { useAppStore } from "../../stores/app";
import type { ProjectRef } from "../../types";
import SaveBlueprintModal from "../shell/SaveBlueprintModal.vue";
import BlueprintWizardModal from "../shell/BlueprintWizardModal.vue";

import { FolderOutline, GitBranchOutline } from "@vicons/ionicons5";
import { projectMatchesStatus, type ProjectStatusFilter } from "../../utils/projectStatusFilter";
const query = ref("");
const status = ref<ProjectStatusFilter>("all");
const store = useAppStore();
const filters: { key: ProjectStatusFilter; label: string }[] = [{key:'all',label:'全部'},{key:'changed',label:'变更'},{key:'sync',label:'同步'},{key:'conflict',label:'操作'}];
const projects = computed(() => (store.activeWorkspace?.projects ?? []).filter(p => projectMatchesStatus(p,status.value) && `${p.name} ${p.branch} ${p.path}`.toLowerCase().includes(query.value.toLowerCase())));
const blueprintOptions = [{key:'manage',label:'管理蓝图'},{key:'save',label:'保存为蓝图'},{key:'create',label:'从蓝图创建'}];
function onBlueprint(key: string) { if(key==='manage') openBlueprints(); if(key==='save') saveShow.value=true; if(key==='create') wizardShow.value=true; }

const saveShow = ref(false);
const wizardShow = ref(false);

function statusLabel(p: ProjectRef) {
  const s = p.summary;
  if (s.conflicted) return s.op && s.op !== "none" ? `冲突 · ${s.op}` : "有冲突";
  if (s.op && s.op !== "none") return s.op;
  if (!s.dirty && !s.ahead && !s.behind) return "工作区干净";
  const parts: string[] = [];
  if (s.dirty) parts.push(`${s.stagedCount + s.unstagedCount} 个变更`);
  if (s.ahead) parts.push(`↑${s.ahead}`);
  if (s.behind) parts.push(`↓${s.behind}`);
  return parts.join(" ");
}

function statusClass(p: ProjectRef) {
  const s = p.summary;
  if (s.conflicted) return "danger";
  if (s.op && s.op !== "none") return "warn";
  if (!s.dirty && !s.ahead && !s.behind) return "ok";
  if (s.dirty || s.ahead) return "warn";
  return "sync";
}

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
        <NDropdown trigger="click" :options="blueprintOptions" @select="onBlueprint"><NButton size="small">蓝图 ▾</NButton></NDropdown>
        <NButton size="small" type="primary" @click="store.openAddProject()">＋ 添加项目</NButton>
      </div>
    </header>
    <div class="filters">
      <div class="filter-buttons"><button v-for="f in filters" :key="f.key" :aria-pressed="status === f.key" @click="status = f.key">{{ f.label }} <span>{{ store.activeWorkspace.projects.filter(p => projectMatchesStatus(p, f.key)).length }}</span></button></div>
      <NInput v-model:value="query" clearable size="small" placeholder="搜索项目或分支…" :input-props="{ 'aria-label': '搜索项目或分支' }" />
    </div>
    <div class="project-grid">
      <button v-for="p in projects" :key="p.id" class="project-card" :title="p.path" @click="openProject(p.id)">
        <span class="card-identity"><span class="repo-icon"><NIcon :component="FolderOutline" :size="17" /></span><span class="card-name"><strong>{{ p.name }}</strong><small>{{ p.isWorktree ? '关联工作树' : '本地仓库' }}</small></span></span>
        <span class="card-branch"><NIcon :component="GitBranchOutline" :size="15" />{{ p.branch || '未检出分支' }}</span>
        <span class="card-status" :class="statusClass(p)"><i />{{ statusLabel(p) }}</span>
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
