<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import {
  NButton,
  NEmpty,
  NInput,
  NSelect,
  NSpin,
} from "naive-ui";
import { useNotify } from "../../composables/useNotify";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../../api/tauri";
import { useAppStore } from "../../stores/app";
import type { Blueprint, BlueprintMember, BranchInfo } from "../../types";

const store = useAppStore();
const message = useNotify();

const loading = ref(false);
const saving = ref(false);
const blueprints = ref<Blueprint[]>([]);
const selectedId = ref<string | null>(null);

const draftName = ref("");
const draftMembers = ref<BlueprintMember[]>([]);
const dirty = ref(false);

/** 当前正在独立编辑的成员下标；null 表示未打开编辑面板 */
const editingIndex = ref<number | null>(null);
const branchLoading = ref(false);
const branchOptions = ref<{ label: string; value: string }[]>([]);
const branchMeta = ref<Map<string, BranchInfo>>(new Map());

const selected = computed(() => blueprints.value.find((b) => b.id === selectedId.value) ?? null);
const editingMember = computed(() =>
  editingIndex.value == null ? null : draftMembers.value[editingIndex.value] ?? null,
);

onMounted(() => {
  void loadList();
});

watch(
  () => [store.blueprintsPageOpen, store.activeWorkspace?.mainView] as const,
  ([openPage, view]) => {
    if (openPage || view === "blueprints") void loadList(selectedId.value);
  },
);

watch(
  () => editingMember.value?.sourcePath,
  (path) => {
    if (path) void loadBranchesForSource(path);
    else {
      branchOptions.value = [];
      branchMeta.value = new Map();
    }
  },
);

async function loadList(preferId?: string | null) {
  loading.value = true;
  try {
    blueprints.value = await api.listBlueprints();
    const next =
      (preferId && blueprints.value.find((b) => b.id === preferId)?.id) ||
      selectedId.value ||
      blueprints.value[0]?.id ||
      null;
    if (next) selectBlueprint(next, true);
    else clearSelection();
  } catch (e) {
    message.error(String(e));
  } finally {
    loading.value = false;
  }
}

function clearSelection() {
  selectedId.value = null;
  draftName.value = "";
  draftMembers.value = [];
  editingIndex.value = null;
  dirty.value = false;
  branchOptions.value = [];
}

function selectBlueprint(id: string, force = false) {
  if (!force && dirty.value && selectedId.value && selectedId.value !== id) {
    if (!window.confirm("当前修改尚未保存，切换后将丢失。继续？")) return;
  }
  const bp = blueprints.value.find((b) => b.id === id);
  if (!bp) return;
  selectedId.value = id;
  draftName.value = bp.name;
  draftMembers.value = bp.members.map((m) => ({ ...m }));
  editingIndex.value = null;
  dirty.value = false;
}

function markDirty() {
  dirty.value = true;
}

function onBranchSelect(v: string | null) {
  const m = editingMember.value;
  if (!m) return;
  m.defaultBranch = v;
  markDirty();
}

function shortPath(p: string) {
  const parts = p.replace(/[/\\]+$/, "").split(/[/\\]/);
  if (parts.length <= 2) return p;
  return `…/${parts.slice(-2).join("/")}`;
}

async function loadBranchesForSource(path: string) {
  if (!path.trim()) {
    branchOptions.value = [];
    return;
  }
  branchLoading.value = true;
  try {
    const list = await api.listBranches(path);
    const meta = new Map<string, BranchInfo>();
    for (const b of list) meta.set(b.name, b);
    branchMeta.value = meta;
    const locals = list.filter((b) => !b.isRemote);
    const remotes = list.filter((b) => b.isRemote);
    branchOptions.value = [
      ...locals.map((b) => ({
        label: b.isCurrent ? `${b.name}（当前）` : b.name,
        value: b.name,
      })),
      ...remotes.map((b) => ({
        label: `${b.name}（远程）`,
        value: b.name,
      })),
    ];
  } catch (e) {
    branchOptions.value = [];
    branchMeta.value = new Map();
    message.warning(`无法加载分支：${e}`);
  } finally {
    branchLoading.value = false;
  }
}

function openMemberEditor(idx: number) {
  editingIndex.value = idx;
  const m = draftMembers.value[idx];
  if (m?.sourcePath) void loadBranchesForSource(m.sourcePath);
}

function closeMemberEditor() {
  editingIndex.value = null;
}

async function pickSource() {
  if (editingIndex.value == null) return;
  const selectedPath = await open({
    directory: true,
    multiple: false,
    title: "选择源仓库目录",
  });
  if (!selectedPath || Array.isArray(selectedPath)) return;
  try {
    const info = await api.inspectRepo(selectedPath);
    const m = draftMembers.value[editingIndex.value];
    if (!m) return;
    m.sourcePath = info.path;
    m.repoKey = info.repoKey;
    if (!m.name.trim()) m.name = info.name;
    if (!m.defaultFolderName.trim()) m.defaultFolderName = info.name;
    if (!m.defaultBranch && info.branch) m.defaultBranch = info.branch;
    markDirty();
    await loadBranchesForSource(info.path);
  } catch (e) {
    message.error(String(e));
  }
}

function removeEditingMember() {
  if (editingIndex.value == null) return;
  if (draftMembers.value.length <= 1) {
    message.warning("蓝图至少保留一个项目");
    return;
  }
  draftMembers.value.splice(editingIndex.value, 1);
  editingIndex.value = null;
  markDirty();
}

async function save() {
  if (!selected.value) return;
  const name = draftName.value.trim();
  if (!name) {
    message.warning("请填写蓝图名称");
    return;
  }
  if (!draftMembers.value.length) {
    message.warning("蓝图至少需要一个项目");
    return;
  }
  for (const m of draftMembers.value) {
    if (!m.defaultFolderName.trim()) {
      message.warning(`项目「${m.name || "未命名"}」缺少文件夹名`);
      return;
    }
    if (!m.sourcePath.trim()) {
      message.warning(`项目「${m.name || "未命名"}」缺少源路径`);
      return;
    }
  }
  saving.value = true;
  try {
    const saved = await api.upsertBlueprint({
      ...selected.value,
      name,
      members: draftMembers.value.map((m) => ({
        ...m,
        name: m.name.trim() || m.defaultFolderName.trim(),
        defaultFolderName: m.defaultFolderName.trim(),
        sourcePath: m.sourcePath.trim(),
        defaultBranch: m.defaultBranch?.trim() || null,
        branchPolicy: "suggested",
      })),
    });
    dirty.value = false;
    message.success("蓝图已保存");
    await loadList(saved.id);
  } catch (e) {
    message.error(String(e));
  } finally {
    saving.value = false;
  }
}

async function removeBlueprint() {
  if (!selected.value) return;
  if (!window.confirm(`确定删除蓝图「${selected.value.name}」？`)) return;
  try {
    await api.deleteBlueprint(selected.value.id);
    dirty.value = false;
    clearSelection();
    message.success("已删除蓝图");
    await loadList();
  } catch (e) {
    message.error(String(e));
  }
}

function closePage() {
  if (dirty.value && !window.confirm("有未保存的修改，确定离开？")) return;
  store.closeBlueprintsPage();
}

function formatTime(ts: number) {
  if (!ts) return "—";
  try {
    return new Date(ts * 1000).toLocaleString();
  } catch {
    return String(ts);
  }
}
</script>

<template>
  <div class="page">
    <header class="top">
      <div class="top-left">
        <button type="button" class="back" @click="closePage">← 返回</button>
        <h2>管理蓝图</h2>
        <span v-if="dirty" class="dirty-tag">未保存</span>
      </div>
      <div class="top-actions">
        <NButton
          v-if="selected"
          quaternary
          type="error"
          size="small"
          :disabled="saving"
          @click="removeBlueprint"
        >
          删除蓝图
        </NButton>
        <NButton
          type="primary"
          size="small"
          :loading="saving"
          :disabled="!selected || !dirty"
          @click="save"
        >
          保存修改
        </NButton>
      </div>
    </header>

    <NSpin :show="loading" class="body-spin">
      <div class="body">
        <aside class="list">
          <div class="list-head">蓝图</div>
          <div v-if="!blueprints.length" class="list-empty">暂无蓝图</div>
          <button
            v-for="bp in blueprints"
            :key="bp.id"
            type="button"
            class="bp-item"
            :class="{ active: selectedId === bp.id }"
            @click="selectBlueprint(bp.id)"
          >
            <strong>{{ bp.name }}</strong>
            <span class="meta">{{ bp.members.length }} 个项目</span>
          </button>
        </aside>

        <section v-if="selected" class="main-pane">
          <div class="bp-header">
            <div class="field name-field">
              <label>蓝图名称</label>
              <NInput
                v-model:value="draftName"
                :disabled="saving"
                @update:value="markDirty"
              />
            </div>
            <p class="timestamps">
              创建 {{ formatTime(selected.createdAt) }} · 更新
              {{ formatTime(selected.updatedAt) }}
            </p>
          </div>

          <div class="section-head">
            <span>组成项目 · {{ draftMembers.length }}</span>
            <span class="hint">点击卡片编辑</span>
          </div>

          <div class="cards">
            <button
              v-for="(m, idx) in draftMembers"
              :key="m.id"
              type="button"
              class="card"
              :class="{ active: editingIndex === idx }"
              @click="openMemberEditor(idx)"
            >
              <div class="card-title">{{ m.name || m.defaultFolderName || "未命名" }}</div>
              <div class="card-row">
                <span class="k">文件夹</span>
                <span class="v mono">{{ m.defaultFolderName || "—" }}</span>
              </div>
              <div class="card-row">
                <span class="k">源分支</span>
                <span class="v mono">{{ m.defaultBranch || "—" }}</span>
              </div>
              <div class="card-path mono" :title="m.sourcePath">
                {{ shortPath(m.sourcePath) || "未设置源路径" }}
              </div>
            </button>
          </div>
        </section>

        <section v-else class="main-pane empty-pane">
          <NEmpty description="选择左侧蓝图查看组成项目" />
        </section>

        <aside v-if="editingMember" class="editor">
          <div class="editor-head">
            <strong>编辑项目</strong>
            <button type="button" class="icon-close" @click="closeMemberEditor">×</button>
          </div>
          <div class="field">
            <label>显示名</label>
            <NInput
              v-model:value="editingMember.name"
              size="small"
              :disabled="saving"
              @update:value="markDirty"
            />
          </div>
          <div class="field">
            <label>目标文件夹</label>
            <NInput
              v-model:value="editingMember.defaultFolderName"
              size="small"
              :disabled="saving"
              @update:value="markDirty"
            />
          </div>
          <div class="field">
            <label>源路径</label>
            <div class="path-row">
              <NInput
                v-model:value="editingMember.sourcePath"
                size="small"
                :disabled="saving"
                @update:value="markDirty"
              />
              <NButton size="tiny" :disabled="saving" @click="pickSource">浏览</NButton>
            </div>
          </div>
          <div class="field">
            <label>源分支（起点 / 跟踪目标）</label>
            <NSelect
              :value="editingMember.defaultBranch"
              size="small"
              filterable
              clearable
              tag
              placeholder="通常为 main，创建时从此检出并设为 upstream"
              :loading="branchLoading"
              :options="branchOptions"
              :disabled="saving || !editingMember.sourcePath"
              @update:value="onBranchSelect"
            />
          </div>
          <p class="repo-key" :title="editingMember.repoKey">
            repoKey · {{ editingMember.repoKey || "—" }}
          </p>
          <div class="editor-foot">
            <NButton size="small" quaternary type="error" :disabled="saving" @click="removeEditingMember">
              从蓝图移除
            </NButton>
            <NButton size="small" @click="closeMemberEditor">完成</NButton>
          </div>
        </aside>
      </div>
    </NSpin>
  </div>
</template>

<style scoped>
.page {
  flex: 1;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--bg-panel);
  overflow: hidden;
}

.top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 20px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.top-left {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.back {
  border: none;
  background: transparent;
  color: var(--accent-deep);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  padding: 0;
}

.back:hover {
  color: var(--accent);
}

h2 {
  margin: 0;
  font-size: 16px;
  letter-spacing: -0.01em;
}

.dirty-tag {
  font-size: 11px;
  font-weight: 600;
  color: var(--warn);
  background: var(--warn-soft);
  padding: 2px 7px;
  border-radius: 4px;
}

.top-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.body-spin {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.body-spin :deep(.n-spin-container),
.body-spin :deep(.n-spin-content) {
  height: 100%;
}

.body {
  height: 100%;
  display: grid;
  grid-template-columns: 220px minmax(0, 1fr) auto;
  min-height: 0;
  overflow: hidden;
}

.list {
  border-right: 1px solid var(--border);
  overflow: auto;
  padding: 10px 8px;
  background: color-mix(in srgb, var(--bg-muted) 70%, var(--bg-panel));
}

.list-head {
  padding: 4px 8px 10px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-faint);
}

.list-empty {
  padding: 16px 8px;
  font-size: 12px;
  color: var(--text-faint);
  text-align: center;
}

.bp-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  text-align: left;
  border: none;
  background: transparent;
  border-radius: var(--radius);
  padding: 9px 10px;
  cursor: pointer;
  color: var(--text);
}

.bp-item:hover {
  background: var(--bg-hover);
}

.bp-item.active {
  background: var(--accent-soft);
}

.meta {
  font-size: 11px;
  color: var(--text-faint);
}

.main-pane {
  min-width: 0;
  overflow: auto;
  padding: 18px 22px 28px;
}

.empty-pane {
  display: grid;
  place-items: center;
}

.bp-header {
  margin-bottom: 18px;
}

.name-field {
  max-width: 420px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.field label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-faint);
}

.timestamps {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--text-faint);
}

.section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-dim);
}

.hint {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-faint);
}

.cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 12px;
}

.card {
  text-align: left;
  border: 1px solid var(--border);
  background: var(--bg-window);
  border-radius: 10px;
  padding: 14px 14px 12px;
  cursor: pointer;
  color: var(--text);
  display: flex;
  flex-direction: column;
  gap: 7px;
  box-shadow: var(--shadow-soft);
  transition: border-color 0.12s ease, background 0.12s ease;
}

.card:hover {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
  background: var(--bg-panel);
}

.card.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.card-title {
  font-size: 14px;
  font-weight: 650;
  letter-spacing: -0.01em;
}

.card-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  min-width: 0;
}

.k {
  color: var(--text-faint);
  flex-shrink: 0;
  width: 42px;
}

.v {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mono {
  font-family: var(--mono);
}

.pill {
  margin-left: auto;
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 3px;
  background: var(--bg-muted);
  color: var(--text-dim);
}

.card-path {
  font-size: 11px;
  color: var(--text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-top: 2px;
}

.editor {
  width: min(340px, 38vw);
  border-left: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-muted) 55%, var(--bg-panel));
  padding: 14px 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow: auto;
}

.editor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 2px;
}

.icon-close {
  width: 28px;
  height: 28px;
  border: none;
  background: transparent;
  border-radius: var(--radius);
  color: var(--text-dim);
  font-size: 18px;
  cursor: pointer;
  line-height: 1;
}

.icon-close:hover {
  background: var(--bg-hover);
  color: var(--text);
}

.path-row {
  display: flex;
  gap: 6px;
  align-items: center;
}

.repo-key {
  margin: 0;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-faint);
  word-break: break-all;
}

.editor-foot {
  margin-top: auto;
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding-top: 8px;
}

@media (max-width: 900px) {
  .body {
    grid-template-columns: 180px minmax(0, 1fr);
  }

  .editor {
    position: absolute;
    right: 0;
    top: 49px;
    bottom: 0;
    z-index: 5;
    box-shadow: -8px 0 24px rgba(0, 0, 0, 0.08);
  }
}
</style>
