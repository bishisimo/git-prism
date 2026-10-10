<script setup lang="ts">
import { ref, watch } from "vue";
import {
  NButton,
  NForm,
  NFormItem,
  NInput,
  NModal,
  useDialog,
} from "naive-ui";
import { useNotify } from "../../composables/useNotify";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import type { RemoteInfo } from "../../types";

const props = defineProps<{ show: boolean }>();
const emit = defineEmits<{ "update:show": [boolean]; changed: [] }>();

const store = useAppStore();
const message = useNotify();
const dialog = useDialog();

const remotes = ref<RemoteInfo[]>([]);
const loading = ref(false);
const saving = ref(false);

const formName = ref("");
const formUrl = ref("");
const editing = ref<string | null>(null);

async function reload() {
  const project = store.activeProject;
  if (!project) return;
  loading.value = true;
  try {
    remotes.value = await api.listRemotes(project.path);
  } catch (e) {
    message.error(String(e));
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.show,
  (open) => {
    if (!open) return;
    formName.value = "";
    formUrl.value = "";
    editing.value = null;
    void reload();
  },
);

function startEdit(r: RemoteInfo) {
  editing.value = r.name;
  formName.value = r.name;
  formUrl.value = r.pushUrl || r.fetchUrl;
}

function cancelEdit() {
  editing.value = null;
  formName.value = "";
  formUrl.value = "";
}

async function saveRemote() {
  const project = store.activeProject;
  if (!project) return;
  const name = formName.value.trim();
  const url = formUrl.value.trim();
  if (!name || !url) {
    message.warning("名称与 URL 不能为空");
    return;
  }
  saving.value = true;
  try {
    if (editing.value) {
      if (editing.value !== name) {
        message.warning("重命名请删除后重新添加；此处仅修改 URL");
      }
      await api.remoteSetUrl(project.path, editing.value, url);
      message.success(`已更新 ${editing.value}`);
    } else {
      await api.remoteAdd(project.path, name, url);
      message.success(`已添加 ${name}`);
    }
    cancelEdit();
    await reload();
    emit("changed");
  } catch (e) {
    message.error(String(e));
  } finally {
    saving.value = false;
  }
}

function removeRemote(r: RemoteInfo) {
  dialog.warning({
    title: "删除远程仓库",
    content: `确定删除「${r.name}」？不会删除远程仓库本身，仅从本地配置移除。`,
    positiveText: "删除",
    negativeText: "取消",
    onPositiveClick: async () => {
      const project = store.activeProject;
      if (!project) return;
      try {
        await api.remoteRemove(project.path, r.name);
        message.success(`已删除 ${r.name}`);
        await reload();
        emit("changed");
      } catch (e) {
        message.error(String(e));
      }
    },
  });
}

async function addAndFetch() {
  await saveRemote();
  const project = store.activeProject;
  if (!project || editing.value) return;
  try {
    await api.fetch(project.path);
    message.success("获取完成");
    await store.refreshActiveProject();
    store.bumpRefsRevision();
  } catch (e) {
    message.error(String(e));
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="管理远程仓库"
    style="width: 560px"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <div class="list">
      <div v-if="loading" class="empty">加载中…</div>
      <div v-else-if="!remotes.length" class="empty">尚未配置 remote</div>
      <div v-for="r in remotes" :key="r.name" class="row">
        <div class="info">
          <span class="name">{{ r.name }}</span>
          <span class="url" :title="r.fetchUrl">{{ r.fetchUrl }}</span>
          <span v-if="r.pushUrl" class="url push" :title="r.pushUrl">push: {{ r.pushUrl }}</span>
        </div>
        <div class="ops">
          <NButton size="tiny" quaternary @click="startEdit(r)">编辑</NButton>
          <NButton size="tiny" quaternary type="error" @click="removeRemote(r)">删除</NButton>
        </div>
      </div>
    </div>

    <NForm class="form" label-placement="left" label-width="72" size="small">
      <NFormItem :label="editing ? '名称' : '新名称'">
        <NInput
          v-model:value="formName"
          :disabled="!!editing"
          placeholder="origin"
        />
      </NFormItem>
      <NFormItem label="URL">
        <NInput
          v-model:value="formUrl"
          placeholder="git@github.com:org/repo.git"
          @keyup.enter="saveRemote"
        />
      </NFormItem>
    </NForm>

    <template #footer>
      <div class="footer">
        <NButton v-if="editing" @click="cancelEdit">取消编辑</NButton>
        <div class="spacer" />
        <NButton :loading="saving" @click="saveRemote">
          {{ editing ? "保存 URL" : "添加" }}
        </NButton>
        <NButton v-if="!editing" type="primary" :loading="saving" @click="addAndFetch">
          添加并获取
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.list {
  max-height: 240px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
  margin-bottom: 14px;
}

.row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border);
}

.row:last-child {
  border-bottom: none;
}

.info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.name {
  font-family: var(--mono);
  font-size: 13px;
  font-weight: 600;
}

.url {
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.url.push {
  color: var(--text-faint);
}

.ops {
  display: flex;
  gap: 2px;
  flex-shrink: 0;
}

.empty {
  padding: 20px;
  text-align: center;
  color: var(--text-faint);
  font-size: 13px;
}

.form {
  margin-top: 4px;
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
