<script setup lang="ts">
import { computed, ref } from "vue";
import { useAppStore } from "../../stores/app";
import { NButton } from "naive-ui";
import BlueprintWizardModal from "./BlueprintWizardModal.vue";
import NewWorkspaceModal from "./NewWorkspaceModal.vue";

const store = useAppStore();
const wizardShow = ref(false);
const newWsShow = ref(false);

const recentWorkspaces = computed(() => store.settings.recentWorkspaces);

function pathName(p: string): string {
  const norm = p.replace(/\\/g, "/").replace(/\/+$/, "");
  const i = norm.lastIndexOf("/");
  return i >= 0 ? norm.slice(i + 1) : norm || p;
}

function pathParent(p: string): string {
  const norm = p.replace(/\\/g, "/").replace(/\/+$/, "");
  const i = norm.lastIndexOf("/");
  return i >= 0 ? norm.slice(0, i) : "";
}

function openBlueprints() {
  store.blueprintsPageOpen = true;
}
</script>

<template>
  <div class="empty">
    <div class="hero">
      <span class="mark" aria-hidden="true" />
      <div class="brand">Git Prism</div>
    </div>
    <p>以 Workspace 管理跨仓 Git。新建需求目录、打开已有 Workspace，或直接打开单个仓库。</p>
    <div class="actions">
      <NButton type="primary" @click="store.pickAndOpenWorkspace()">打开 Workspace…</NButton>
      <NButton @click="newWsShow = true">新建 Workspace…</NButton>
      <NButton @click="wizardShow = true">从蓝图创建</NButton>
      <NButton quaternary @click="openBlueprints">管理蓝图</NButton>
      <NButton
        v-if="recentWorkspaces[0]"
        @click="store.openWorkspacePath(recentWorkspaces[0])"
      >
        打开最近
      </NButton>
      <NButton quaternary @click="store.openSettings('ai')">AI 设置</NButton>
    </div>
    <ul v-if="recentWorkspaces.length" class="recent">
      <li class="recent-label">最近打开</li>
      <li v-for="p in recentWorkspaces" :key="p">
        <button type="button" :title="p" @click="store.openWorkspacePath(p)">
          <span class="recent-name">{{ pathName(p) }}</span>
          <span class="recent-path">{{ pathParent(p) || p }}</span>
        </button>
      </li>
    </ul>

    <BlueprintWizardModal v-model:show="wizardShow" />
    <NewWorkspaceModal v-model:show="newWsShow" />
  </div>
</template>

<style scoped>
.empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  text-align: center;
  padding: 48px 40px;
  background: var(--bg-window);
}

.hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
}

.mark {
  width: 36px;
  height: 36px;
  border-radius: var(--radius-lg);
  background: linear-gradient(135deg, var(--accent) 0%, var(--accent-deep) 55%, var(--warn) 130%);
  box-shadow: var(--shadow-soft), 0 0 0 1px color-mix(in srgb, var(--accent) 22%, transparent);
}

.brand {
  font-size: 34px;
  font-weight: 700;
  letter-spacing: -0.03em;
  background: linear-gradient(120deg, var(--accent) 0%, var(--text) 55%, var(--warn) 120%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

p {
  color: var(--text-dim);
  font-size: 14px;
  max-width: 400px;
  margin: 0;
  line-height: 1.55;
}

.actions {
  display: flex;
  gap: 8px;
  margin-top: 6px;
  flex-wrap: wrap;
  justify-content: center;
}

.recent {
  list-style: none;
  margin: 18px 0 0;
  padding: 10px;
  width: min(520px, 100%);
  max-height: min(360px, 45vh);
  overflow-y: auto;
  text-align: left;
  background: color-mix(in srgb, var(--bg-panel) 88%, transparent);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-soft);
}

.recent-label {
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 2px 8px 8px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-faint);
  background: color-mix(in srgb, var(--bg-panel) 96%, transparent);
}

.recent button {
  width: 100%;
  border: none;
  background: transparent;
  text-align: left;
  padding: 7px 8px;
  border-radius: var(--radius);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.recent button:hover {
  background: var(--accent-soft);
}

.recent-name {
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
}

.recent-path {
  color: var(--text-dim);
  font-size: 11px;
  font-family: var(--mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recent button:hover .recent-path {
  color: var(--text);
}
</style>
