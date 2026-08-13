<script setup lang="ts">
import { ref } from "vue";
import { NButton } from "naive-ui";
import { useAppStore } from "../../stores/app";
import type { ProjectRef } from "../../types";
import SaveBlueprintModal from "../shell/SaveBlueprintModal.vue";
import BlueprintWizardModal from "../shell/BlueprintWizardModal.vue";

const store = useAppStore();
const saveShow = ref(false);
const wizardShow = ref(false);

function statusLabel(p: ProjectRef) {
  const s = p.summary;
  if (s.conflicted) return s.op && s.op !== "none" ? `conflict · ${s.op}` : "conflict";
  if (s.op && s.op !== "none") return s.op;
  if (!s.dirty && !s.ahead && !s.behind) return "clean";
  const parts: string[] = [];
  if (s.dirty) parts.push(`dirty ${s.stagedCount + s.unstagedCount}`);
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
        <h2>Workspace 总览 · {{ store.activeWorkspace.name }}</h2>
        <p class="sub">{{ store.activeWorkspace.rootPath }}</p>
      </div>
      <div class="head-actions">
        <NButton size="small" @click="openBlueprints">管理蓝图</NButton>
        <NButton
          type="primary"
          size="small"
          :disabled="!store.activeWorkspace.projects.length"
          @click="saveShow = true"
        >
          保存为蓝图
        </NButton>
        <NButton size="small" @click="wizardShow = true">从蓝图创建</NButton>
      </div>
    </header>
    <table>
      <thead>
        <tr>
          <th>Project</th>
          <th>Branch</th>
          <th>Status</th>
          <th>Path</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="p in store.activeWorkspace.projects"
          :key="p.id"
          @click="openProject(p.id)"
        >
          <td><strong>{{ p.name }}</strong></td>
          <td class="mono">{{ p.branch || "—" }}</td>
          <td>
            <span class="pill" :class="statusClass(p)">
              {{ statusLabel(p) }}
            </span>
          </td>
          <td class="mono dim">{{ p.path }}</td>
        </tr>
        <tr v-if="!store.activeWorkspace.projects.length">
          <td colspan="4" class="empty-hint">
            还没有项目。可在左侧「添加」挂载 worktree，或用「从蓝图创建」批量填充。
          </td>
        </tr>
      </tbody>
    </table>

    <SaveBlueprintModal v-model:show="saveShow" />
    <BlueprintWizardModal v-model:show="wizardShow" />
  </div>
</template>

<style scoped>
.overview {
  flex: 1;
  overflow: auto;
  padding: 28px 32px 40px;
  background: var(--bg-window);
}

.head {
  margin-bottom: 18px;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px 16px;
}

.titles {
  min-width: 0;
  flex: 1 1 240px;
}

.head-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
  margin-left: auto;
}

h2 {
  margin: 0 0 6px;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.sub {
  margin: 0;
  color: var(--text-dim);
  font-size: 13px;
  font-family: var(--mono);
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: var(--bg-panel);
  box-shadow: var(--shadow-soft);
}

th {
  text-align: left;
  font-size: 11px;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--text-faint);
  font-weight: 600;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-muted);
}

td {
  padding: 11px 12px;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
}

tbody tr:last-child td {
  border-bottom: none;
}

tr:hover td {
  background: var(--bg-hover);
}

.empty-hint {
  cursor: default;
  color: var(--text-dim);
  text-align: center;
  padding: 28px 16px;
  line-height: 1.5;
}

.mono {
  font-family: var(--mono);
  font-size: 12px;
}

.dim {
  color: var(--text-faint);
}

.pill {
  display: inline-flex;
  font-size: 12px;
  font-weight: 500;
  padding: 2px 8px;
  border-radius: var(--radius-pill);
  background: var(--warn-soft);
  color: var(--warn);
}

.pill.ok {
  background: var(--ok-soft);
  color: var(--ok);
}

.pill.warn {
  background: var(--warn-soft);
  color: var(--warn);
}

.pill.danger {
  background: var(--danger-soft);
  color: var(--danger);
}

.pill.sync {
  background: var(--bg-muted);
  color: var(--text-dim);
}
</style>
