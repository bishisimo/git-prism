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
    <div class="start-layout">
      <section class="start-main">
        <div class="brand-mark" aria-hidden="true"><i /><i /><i /><i /></div>
        <p class="eyebrow">GIT WORKSPACE</p>
        <h1>Git Prism</h1>
        <p class="intro">在一个 Workspace 中组织仓库、工作树与跨仓文件。</p>
        <div class="actions">
          <NButton type="primary" size="large" @click="store.pickAndOpenWorkspace()">
            打开 Workspace…
          </NButton>
          <NButton size="large" @click="newWsShow = true">新建 Workspace…</NButton>
        </div>
        <div class="secondary-actions">
          <button type="button" @click="wizardShow = true">从蓝图创建</button>
          <button type="button" @click="openBlueprints">管理蓝图</button>
          <button type="button" @click="store.openSettings('ai')">AI 设置</button>
        </div>
      </section>

      <section class="recent-panel">
        <div class="recent-head">
          <h2>最近打开</h2>
          <span>{{ recentWorkspaces.length }} 个 Workspace</span>
        </div>
        <ul v-if="recentWorkspaces.length" class="recent">
          <li v-for="p in recentWorkspaces" :key="p">
            <button type="button" :title="p" @click="store.openWorkspacePath(p)">
              <span class="recent-name">{{ pathName(p) }}</span>
              <span class="recent-path">{{ pathParent(p) || p }}</span>
              <span class="recent-arrow" aria-hidden="true">→</span>
            </button>
          </li>
        </ul>
        <div v-else class="recent-empty">尚未打开过 Workspace</div>
      </section>
    </div>

    <BlueprintWizardModal v-model:show="wizardShow" />
    <NewWorkspaceModal v-model:show="newWsShow" />
  </div>
</template>

<style scoped>
.empty {
  flex: 1;
  display: grid;
  place-items: center;
  justify-content: center;
  padding: 36px;
  background: var(--bg-window);
  overflow: auto;
}

.start-layout {
  width: min(920px, 100%);
  display: grid;
  grid-template-columns: minmax(280px, 0.8fr) minmax(360px, 1.2fr);
  gap: 52px;
  align-items: center;
}

.start-main {
  min-width: 0;
}

.brand-mark {
  width: 30px;
  height: 30px;
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 3px;
  transform: rotate(45deg) scale(0.82);
  margin: 0 0 22px 2px;
}

.brand-mark i { display: block; border-radius: 2px; }
.brand-mark i:nth-child(1) { background: #51cf66; }
.brand-mark i:nth-child(2) { background: #4dabf7; }
.brand-mark i:nth-child(3) { background: #ffd43b; }
.brand-mark i:nth-child(4) { background: #ff6b6b; }

.eyebrow {
  margin: 0 0 8px;
  color: var(--accent-deep);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.1em;
}

h1 {
  margin: 0;
  font-size: 32px;
  line-height: 1.15;
  font-weight: 750;
}

.intro {
  color: var(--text-dim);
  font-size: 14px;
  max-width: 340px;
  margin: 12px 0 0;
  line-height: 1.6;
}

.actions {
  display: flex;
  gap: 8px;
  margin-top: 26px;
  flex-wrap: wrap;
}

.secondary-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  margin-top: 18px;
}

.secondary-actions button {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--text-dim);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.secondary-actions button:hover { color: var(--accent-deep); }

.recent-panel {
  min-height: 320px;
  padding: 18px 10px 10px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-soft);
}

.recent-head {
  padding: 0 10px 12px;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  border-bottom: 1px solid var(--border-subtle);
}

.recent-head h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
}

.recent-head span {
  font-size: 11px;
  color: var(--text-faint);
}

.recent {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
  max-height: min(360px, 48vh);
  overflow-y: auto;
}

.recent button {
  width: 100%;
  border: none;
  background: transparent;
  text-align: left;
  min-height: 52px;
  padding: 8px 36px 8px 10px;
  border-radius: var(--radius);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
  position: relative;
}

.recent button:hover {
  background: var(--bg-hover);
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

.recent-arrow {
  position: absolute;
  top: 50%;
  right: 12px;
  transform: translateY(-50%);
  color: var(--text-faint);
  opacity: 0;
}

.recent button:hover .recent-arrow { opacity: 1; }

.recent button:hover .recent-path {
  color: var(--text);
}

.recent-empty {
  min-height: 240px;
  display: grid;
  place-items: center;
  color: var(--text-faint);
  font-size: 12px;
}

@media (max-width: 760px) {
  .empty { place-items: start center; padding: 28px 20px; }
  .start-layout { grid-template-columns: 1fr; gap: 34px; }
  .recent-panel { min-height: 240px; }
}
</style>
