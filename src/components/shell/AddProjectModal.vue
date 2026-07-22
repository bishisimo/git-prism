<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  NButton,
  NCheckbox,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NRadio,
  NRadioGroup,
  NSpin,
  NTabPane,
  NTabs,
  useMessage,
} from "naive-ui";
import { open } from "@tauri-apps/plugin-dialog";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import type { BranchInfo, ProjectRef } from "../../types";

const props = defineProps<{ show: boolean }>();
const emit = defineEmits<{ "update:show": [boolean] }>();

const store = useAppStore();
const message = useMessage();

const tab = ref<"worktree" | "link">("worktree");
const submitting = ref(false);

// —— Worktree ——
const sourcePath = ref("");
const sourceInfo = ref<ProjectRef | null>(null);
const sourceLoading = ref(false);
const branches = ref<BranchInfo[]>([]);
const branchFilter = ref("");
const selectedBranch = ref<string | null>(null);
const createNewBranch = ref(false);
const newBranchName = ref("");
const folderName = ref("");

// —— Link ——
const linkPath = ref("");
const linkInfo = ref<ProjectRef | null>(null);
const linkLoading = ref(false);

const selectedMeta = computed(() =>
  branches.value.find((b) => b.name === selectedBranch.value) ?? null,
);

const filteredBranches = computed(() => {
  const q = branchFilter.value.trim().toLowerCase();
  const list = branches.value;
  if (!q) return list;
  return list.filter((b) => b.name.toLowerCase().includes(q));
});

const localBranches = computed(() => filteredBranches.value.filter((b) => !b.isRemote));
const remoteBranches = computed(() => filteredBranches.value.filter((b) => b.isRemote));

const targetPreview = computed(() => {
  const root = store.activeWorkspace?.rootPath;
  const name = folderName.value.trim();
  if (!root || !name) return null;
  const sep = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  return `${root.replace(/[/\\]$/, "")}${sep}${name}`;
});

const canSubmitWorktree = computed(() => {
  if (!sourcePath.value || !folderName.value.trim()) return false;
  if (createNewBranch.value) return !!newBranchName.value.trim() && !!selectedBranch.value;
  return !!selectedBranch.value;
});

function resetWorktree() {
  sourcePath.value = "";
  sourceInfo.value = null;
  branches.value = [];
  branchFilter.value = "";
  selectedBranch.value = null;
  createNewBranch.value = false;
  newBranchName.value = "";
  folderName.value = "";
}

function resetLink() {
  linkPath.value = "";
  linkInfo.value = null;
}

watch(
  () => props.show,
  (open) => {
    if (!open) return;
    tab.value = "worktree";
    submitting.value = false;
    resetWorktree();
    resetLink();
  },
);

watch(selectedBranch, (name) => {
  if (!name || folderName.value.trim()) return;
  folderName.value = suggestFolderName(name);
});

watch(newBranchName, (name) => {
  if (!createNewBranch.value || !name.trim()) return;
  folderName.value = suggestFolderName(name.trim());
});

watch(createNewBranch, (on) => {
  if (on && selectedBranch.value && !newBranchName.value) {
    const base = selectedMeta.value?.isRemote
      ? selectedBranch.value.replace(/^[^/]+\//, "")
      : selectedBranch.value;
    newBranchName.value = `${base}-wt`;
  }
});

function suggestFolderName(branchOrName: string): string {
  const short = branchOrName.replace(/^[^/]+\//, "");
  return short.replace(/\//g, "-").replace(/[^\w.\-@+]+/g, "-").replace(/^-+|-+$/g, "") || "project";
}

async function pickSource() {
  const selected = await open({ directory: true, multiple: false, title: "选择源仓库目录" });
  if (!selected || Array.isArray(selected)) return;
  await loadSource(selected);
}

async function loadSource(path: string) {
  sourceLoading.value = true;
  sourcePath.value = path;
  sourceInfo.value = null;
  branches.value = [];
  selectedBranch.value = null;
  try {
    sourceInfo.value = await api.inspectRepo(path);
    branches.value = await api.listBranches(path);
    const current = branches.value.find((b) => b.isCurrent && !b.isRemote);
    selectedBranch.value = current?.name ?? branches.value.find((b) => !b.isRemote)?.name ?? null;
    if (selectedBranch.value && !folderName.value.trim()) {
      folderName.value = suggestFolderName(selectedBranch.value);
    }
  } catch (e) {
    sourcePath.value = "";
    message.error(String(e));
  } finally {
    sourceLoading.value = false;
  }
}

async function pickLink() {
  const selected = await open({ directory: true, multiple: false, title: "选择已有 Git 项目目录" });
  if (!selected || Array.isArray(selected)) return;
  linkLoading.value = true;
  linkPath.value = selected;
  linkInfo.value = null;
  try {
    linkInfo.value = await api.inspectRepo(selected);
  } catch (e) {
    linkPath.value = "";
    message.error(String(e));
  } finally {
    linkLoading.value = false;
  }
}

function close() {
  emit("update:show", false);
}

async function submitWorktree() {
  if (!canSubmitWorktree.value || !selectedBranch.value) return;
  submitting.value = true;
  try {
    const meta = selectedMeta.value;
    if (createNewBranch.value) {
      await store.addWorktreeToWorkspace({
        sourcePath: sourcePath.value,
        folderName: folderName.value.trim(),
        branch: selectedBranch.value,
        branchIsRemote: meta?.isRemote ?? false,
        newBranch: newBranchName.value.trim(),
        startPoint: selectedBranch.value,
      });
    } else {
      await store.addWorktreeToWorkspace({
        sourcePath: sourcePath.value,
        folderName: folderName.value.trim(),
        branch: selectedBranch.value,
        branchIsRemote: meta?.isRemote ?? false,
      });
    }
    close();
  } catch (e) {
    message.error(String(e));
  } finally {
    submitting.value = false;
  }
}

async function submitLink() {
  if (!linkPath.value || !linkInfo.value) return;
  submitting.value = true;
  try {
    await store.linkExistingProject(linkPath.value);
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
    title="添加项目"
    style="width: 560px"
    :mask-closable="!submitting"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <NTabs v-model:value="tab" type="segment" size="small" animated>
      <NTabPane name="worktree" tab="创建 Worktree">
        <p class="hint">
          从源仓库选择分支，在当前 Workspace 下创建独立 worktree 目录。
        </p>

        <NForm label-placement="top" size="small">
          <NFormItem label="源仓库">
            <div class="path-row">
              <NInput
                :value="sourcePath"
                readonly
                placeholder="选择原始 Git 项目目录…"
              />
              <NButton :disabled="submitting" @click="pickSource">浏览…</NButton>
            </div>
            <div v-if="sourceInfo" class="meta">
              {{ sourceInfo.name }}
              <span v-if="sourceInfo.branch" class="dim">· {{ sourceInfo.branch }}</span>
              <span v-if="sourceInfo.isWorktree" class="tag">worktree</span>
            </div>
          </NFormItem>

          <NSpin :show="sourceLoading">
            <NFormItem v-if="sourcePath" label="分支">
              <NInput
                v-model:value="branchFilter"
                clearable
                placeholder="筛选分支…"
                class="filter"
              />
              <NRadioGroup v-model:value="selectedBranch" class="branch-list">
                <div v-if="!filteredBranches.length" class="empty">无匹配分支</div>
                <template v-else>
                  <div v-if="localBranches.length" class="group-label">本地</div>
                  <label
                    v-for="b in localBranches"
                    :key="b.name"
                    class="branch-item"
                    :class="{ active: selectedBranch === b.name }"
                  >
                    <NRadio :value="b.name" />
                    <span class="b-name">{{ b.name }}</span>
                    <span v-if="b.isCurrent" class="tag">当前</span>
                    <span v-if="b.upstream" class="dim up">{{ b.upstream }}</span>
                  </label>
                  <div v-if="remoteBranches.length" class="group-label">远程</div>
                  <label
                    v-for="b in remoteBranches"
                    :key="b.name"
                    class="branch-item"
                    :class="{ active: selectedBranch === b.name }"
                  >
                    <NRadio :value="b.name" />
                    <span class="b-name">{{ b.name }}</span>
                  </label>
                </template>
              </NRadioGroup>
            </NFormItem>

            <NFormItem v-if="sourcePath">
              <NCheckbox v-model:checked="createNewBranch">
                基于选中分支新建分支再检出
              </NCheckbox>
            </NFormItem>

            <NFormItem v-if="createNewBranch" label="新分支名">
              <NInput
                v-model:value="newBranchName"
                placeholder="feature/my-work"
              />
            </NFormItem>

            <NFormItem v-if="sourcePath" label="目标文件夹名">
              <NInput
                v-model:value="folderName"
                placeholder="在当前 Workspace 根下创建"
              />
              <div v-if="targetPreview" class="meta path">→ {{ targetPreview }}</div>
            </NFormItem>
          </NSpin>
        </NForm>
      </NTabPane>

      <NTabPane name="link" tab="添加已有目录">
        <p class="hint">
          选择已存在的 Git 工作树根目录，加入当前 Workspace 项目列表（位于 Workspace 内时会重新扫描）。
        </p>
        <NForm label-placement="top" size="small">
          <NFormItem label="项目目录">
            <div class="path-row">
              <NInput
                :value="linkPath"
                readonly
                placeholder="选择 Git 项目目录…"
              />
              <NButton :disabled="submitting" @click="pickLink">浏览…</NButton>
            </div>
            <NSpin :show="linkLoading">
              <div v-if="linkInfo" class="meta">
                {{ linkInfo.name }}
                <span v-if="linkInfo.branch" class="dim">· {{ linkInfo.branch }}</span>
                <span v-if="linkInfo.isWorktree" class="tag">worktree</span>
              </div>
            </NSpin>
          </NFormItem>
        </NForm>
      </NTabPane>
    </NTabs>

    <template #footer>
      <div class="footer">
        <NButton :disabled="submitting" @click="close">取消</NButton>
        <NButton
          v-if="tab === 'worktree'"
          type="primary"
          :loading="submitting"
          :disabled="!canSubmitWorktree"
          @click="submitWorktree"
        >
          创建 Worktree
        </NButton>
        <NButton
          v-else
          type="primary"
          :loading="submitting"
          :disabled="!linkInfo"
          @click="submitLink"
        >
          添加
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.hint {
  margin: 0 0 14px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-dim);
}

.path-row {
  display: flex;
  gap: 8px;
  width: 100%;
}

.path-row .n-input {
  flex: 1;
}

.meta {
  margin-top: 6px;
  font-size: 12px;
  color: var(--text-dim);
}

.meta.path {
  font-family: var(--mono);
  font-size: 11.5px;
  word-break: break-all;
}

.dim {
  color: var(--text-faint);
}

.tag {
  display: inline-block;
  margin-left: 6px;
  font-size: 10px;
  font-weight: 600;
  padding: 0 5px;
  border-radius: 3px;
  background: var(--bg-muted);
  color: var(--text-dim);
}

.filter {
  margin-bottom: 8px;
}

.branch-list {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-height: 200px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
}

.group-label {
  padding: 6px 10px 2px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-faint);
}

.branch-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  cursor: pointer;
  font-size: 13px;
}

.branch-item:hover,
.branch-item.active {
  background: var(--accent-soft);
}

.b-name {
  font-family: var(--mono);
  font-size: 12.5px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.up {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 40%;
}

.empty {
  padding: 16px;
  text-align: center;
  color: var(--text-faint);
  font-size: 13px;
}

.footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
