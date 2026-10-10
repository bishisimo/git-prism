<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { NButton, NInput, NModal, NSpin } from "naive-ui";
import { useNotify } from "../../composables/useNotify";
import { open } from "@tauri-apps/plugin-dialog";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import type {
  Blueprint,
  BlueprintInstantiateMember,
  BlueprintMemberPreview,
} from "../../types";
import NewWorkspaceModal from "./NewWorkspaceModal.vue";
import { expandUserPath, preferredWorkspaceParent } from "../../utils/userPath";

const props = defineProps<{ show: boolean }>();
const emit = defineEmits<{ "update:show": [boolean] }>();

const store = useAppStore();
const message = useNotify();

type Step = "pick" | "configure";

const step = ref<Step>("pick");
const loading = ref(false);
const submitting = ref(false);
const blueprints = ref<Blueprint[]>([]);
const selectedId = ref<string | null>(null);
const workspaceRoot = ref("");
const newBranchName = ref("");
const previews = ref<BlueprintMemberPreview[]>([]);
const newWsShow = ref(false);

const selected = computed(() => blueprints.value.find((b) => b.id === selectedId.value) ?? null);

const workspaceFolderName = computed(() => {
  const root = workspaceRoot.value.replace(/[/\\]+$/, "");
  const parts = root.split(/[/\\]/);
  return parts[parts.length - 1] || "feature";
});

const readyMembers = computed(() =>
  previews.value.filter((p) => p.sourceOk && !p.folderExists && p.suggestedBranch),
);

const blockedMembers = computed(() =>
  previews.value.filter((p) => !p.sourceOk || p.folderExists || !p.suggestedBranch),
);

const canInstantiate = computed(() => {
  if (!workspaceRoot.value.trim()) return false;
  if (!newBranchName.value.trim()) return false;
  return readyMembers.value.length > 0;
});

watch(
  () => props.show,
  async (openShow) => {
    if (!openShow) return;
    step.value = "pick";
    selectedId.value = null;
    workspaceRoot.value = "";
    newBranchName.value = "";
    previews.value = [];
    submitting.value = false;
    await loadList();
  },
);

watch(workspaceFolderName, (name) => {
  // 仅在仍是默认模板或空时自动同步，避免覆盖用户手改
  const cur = newBranchName.value.trim();
  if (!cur || cur.startsWith("feat/")) {
    newBranchName.value = `feat/${name || "feature"}`;
  }
});

async function loadList() {
  loading.value = true;
  try {
    blueprints.value = await api.listBlueprints();
  } catch (e) {
    message.error(String(e));
  } finally {
    loading.value = false;
  }
}

function close() {
  emit("update:show", false);
}

async function pickWorkspaceRoot() {
  const preferred = preferredWorkspaceParent(store.settings);
  const selectedPath = await open({
    directory: true,
    multiple: false,
    title: "选择 Workspace 目标目录",
    defaultPath: (await expandUserPath(preferred).catch(() => undefined)) || undefined,
  });
  if (!selectedPath || Array.isArray(selectedPath)) return;
  await applyWorkspaceRoot(selectedPath);
}

async function applyWorkspaceRoot(path: string) {
  workspaceRoot.value = path;
  newBranchName.value = `feat/${workspaceFolderName.value || "feature"}`;
  if (selectedId.value) await runPreview();
}

async function onNewWorkspaceCreated(rootPath: string) {
  await applyWorkspaceRoot(rootPath);
}

async function goConfigure() {
  if (!selectedId.value) {
    message.warning("请先选择蓝图");
    return;
  }
  if (!workspaceRoot.value.trim()) {
    await pickWorkspaceRoot();
    if (!workspaceRoot.value.trim()) return;
  }
  if (!newBranchName.value.trim()) {
    newBranchName.value = `feat/${workspaceFolderName.value || "feature"}`;
  }
  await runPreview();
  step.value = "configure";
}

async function runPreview() {
  if (!selectedId.value || !workspaceRoot.value.trim()) return;
  loading.value = true;
  try {
    previews.value = await api.previewBlueprintInstantiate(
      selectedId.value,
      workspaceRoot.value.trim(),
    );
  } catch (e) {
    message.error(String(e));
  } finally {
    loading.value = false;
  }
}

function memberStatus(p: BlueprintMemberPreview): { text: string; kind: string } {
  if (!p.sourceOk) return { text: p.sourceError || "源不可用", kind: "bad" };
  if (p.folderExists) return { text: "目标已存在", kind: "warn" };
  if (!p.suggestedBranch) return { text: "未配置源分支", kind: "warn" };
  return { text: "就绪", kind: "ok" };
}

async function submit() {
  if (!canInstantiate.value) return;
  const branch = newBranchName.value.trim();
  submitting.value = true;
  try {
    const members: BlueprintInstantiateMember[] = previews.value.map((p) => {
      const ok = p.sourceOk && !p.folderExists && !!p.suggestedBranch;
      return {
        sourcePath: p.sourcePath,
        folderName: p.folderName,
        newBranch: branch,
        startPoint: p.suggestedBranch,
        skip: !ok,
      };
    });

    if (!members.some((m) => !m.skip)) {
      message.warning("没有可创建的项目，请检查源路径、源分支或目标冲突");
      return;
    }

    if (typeof store.instantiateBlueprintAndOpen === "function") {
      await store.instantiateBlueprintAndOpen(workspaceRoot.value.trim(), members);
    } else {
      const result = await api.instantiateBlueprint(workspaceRoot.value.trim(), members);
      const ok = result.created.length;
      const fail = result.errors.length;
      if (fail && !ok) {
        message.error(
          `全部失败：${result.errors.map((e) => `${e.folderName || "?"}: ${e.message}`).join("；")}`,
        );
        return;
      }
      if (fail) {
        message.warning(
          `已创建 ${ok} 个项目，${fail} 个失败：${result.errors
            .map((e) => `${e.folderName || "?"}: ${e.message}`)
            .join("；")}`,
        );
      } else {
        message.success(`已从蓝图创建 ${ok} 个项目`);
      }
      await store.openWorkspacePath(result.workspaceRoot);
    }
    close();
  } catch (e) {
    message.error(String(e));
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="step === 'pick' ? '从蓝图创建 Workspace' : `创建 · ${selected?.name ?? ''}`"
    style="width: min(680px, 94vw)"
    :mask-closable="!submitting"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <NSpin :show="loading">
      <div v-if="step === 'pick'" class="pick">
        <div v-if="!blueprints.length" class="empty">
          还没有蓝图。先打开一个多仓 Workspace，在总览里「保存为蓝图」。
        </div>
        <button
          v-for="bp in blueprints"
          :key="bp.id"
          type="button"
          class="bp-item"
          :class="{ active: selectedId === bp.id }"
          @click="selectedId = bp.id"
        >
          <div class="bp-main">
            <strong>{{ bp.name }}</strong>
            <span class="meta">{{ bp.members.length }} 个项目</span>
          </div>
        </button>
      </div>

      <div v-else class="configure">
        <div class="field">
          <label>目标 Workspace</label>
          <div class="path-row">
            <code class="path">{{ workspaceRoot || "—" }}</code>
            <NButton size="tiny" :disabled="submitting" @click="pickWorkspaceRoot">选择…</NButton>
            <NButton size="tiny" :disabled="submitting" @click="newWsShow = true">新建…</NButton>
          </div>
        </div>

        <div class="field">
          <label>新建分支名（各仓统一）</label>
          <NInput
            v-model:value="newBranchName"
            placeholder="feat/workspace-name"
            :disabled="submitting"
          />
          <p class="hint">
            每个项目会：基于「源分支」新建该分支，并把 upstream 设为 origin/&lt;源分支&gt;（例如跟踪
            origin/main）。文件夹与源分支来自蓝图，创建后可在 Workspace 内调整。
          </p>
        </div>

        <div class="section-head">
          <span>将创建 · {{ readyMembers.length }} / {{ previews.length }}</span>
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>项目</th>
                <th>文件夹</th>
                <th>起点 → 跟踪</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="p in previews"
                :key="p.memberId"
                :class="{ muted: !p.sourceOk || p.folderExists || !p.suggestedBranch }"
              >
                <td>
                  <div class="name">{{ p.name }}</div>
                  <div class="src" :title="p.sourcePath">{{ p.sourcePath }}</div>
                </td>
                <td class="mono">{{ p.folderName }}</td>
                <td class="mono">
                  <template v-if="p.suggestedBranch">
                    {{ p.suggestedBranch }}
                    <span class="arrow">→</span>
                    origin/{{ p.suggestedBranch.replace(/^origin\//, "") }}
                  </template>
                  <template v-else>—</template>
                </td>
                <td class="status">
                  <span :class="memberStatus(p).kind">{{ memberStatus(p).text }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <p v-if="blockedMembers.length" class="note warn">
          {{ blockedMembers.length }} 个成员将被跳过（源不可用、未配置源分支或目标已存在）。可之后在 Workspace 内补齐。
        </p>
      </div>
    </NSpin>

    <template #footer>
      <div class="footer">
        <NButton v-if="step === 'configure'" :disabled="submitting" @click="step = 'pick'">
          返回
        </NButton>
        <div class="spacer" />
        <NButton :disabled="submitting" @click="close">取消</NButton>
        <NButton
          v-if="step === 'pick'"
          type="primary"
          :disabled="!selectedId"
          @click="goConfigure"
        >
          下一步
        </NButton>
        <NButton
          v-else
          type="primary"
          :loading="submitting"
          :disabled="!canInstantiate"
          @click="submit"
        >
          创建并打开
        </NButton>
      </div>
    </template>
  </NModal>

  <NewWorkspaceModal
    v-model:show="newWsShow"
    mode="pathOnly"
    @created="onNewWorkspaceCreated"
  />
</template>

<style scoped>
.pick {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 160px;
  max-height: 360px;
  overflow: auto;
}

.empty {
  padding: 28px 12px;
  text-align: center;
  color: var(--text-dim);
  font-size: 13px;
  line-height: 1.5;
}

.bp-item {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  text-align: left;
  border: 1px solid var(--border);
  background: var(--bg-panel);
  border-radius: var(--radius);
  padding: 10px 12px;
  cursor: pointer;
  color: var(--text);
}

.bp-item:hover {
  background: var(--bg-hover);
}

.bp-item.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.bp-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.meta {
  font-size: 12px;
  color: var(--text-faint);
}

.configure {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-faint);
}

.path-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.path {
  flex: 1;
  min-width: 0;
  font-family: var(--mono);
  font-size: 12px;
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-faint);
  line-height: 1.45;
}

.section-head {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-dim);
}

.table-wrap {
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: auto;
  max-height: 280px;
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

th {
  text-align: left;
  font-size: 11px;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--text-faint);
  font-weight: 600;
  padding: 8px 10px;
  background: var(--bg-muted);
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}

td {
  padding: 8px 10px;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}

tbody tr:last-child td {
  border-bottom: none;
}

tr.muted td {
  opacity: 0.55;
}

.name {
  font-weight: 600;
}

.src {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-faint);
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mono {
  font-family: var(--mono);
  font-size: 12px;
}

.arrow {
  margin: 0 4px;
  color: var(--text-faint);
  font-family: var(--sans, inherit);
}

.status {
  font-size: 12px;
  white-space: nowrap;
}

.ok {
  color: var(--ok);
}

.warn {
  color: var(--warn);
}

.bad {
  color: var(--danger);
}

.note {
  margin: 0;
  font-size: 12px;
  color: var(--text-faint);
  line-height: 1.45;
}

.note.warn {
  color: var(--warn);
}

.footer {
  display: flex;
  align-items: center;
  gap: 8px;
}

.spacer {
  flex: 1;
}
</style>
