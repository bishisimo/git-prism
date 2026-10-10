<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { NButton, NForm, NFormItem, NInput, NModal } from "naive-ui";
import { useNotify } from "../../composables/useNotify";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";

const props = defineProps<{ show: boolean }>();
const emit = defineEmits<{ "update:show": [boolean] }>();

const store = useAppStore();
const message = useNotify();
const name = ref("");
const submitting = ref(false);

const projectCount = computed(() => store.activeWorkspace?.projects.length ?? 0);
const defaultName = computed(() => store.activeWorkspace?.name ?? "");

watch(
  () => props.show,
  (open) => {
    if (!open) return;
    name.value = defaultName.value ? `${defaultName.value} 蓝图` : "";
    submitting.value = false;
  },
);

function close() {
  emit("update:show", false);
}

async function submit() {
  if (!name.value.trim()) {
    message.warning("请填写蓝图名称");
    return;
  }
  const ws = store.activeWorkspace;
  if (!ws?.projects.length) {
    message.warning("当前 Workspace 没有可保存的项目");
    return;
  }
  submitting.value = true;
  try {
    const bp = await api.saveWorkspaceBlueprint(
      name.value.trim(),
      ws.projects.map((p) => ({
        name: p.name,
        path: p.path,
        repoKey: p.repoKey,
        branch: p.branch,
      })),
    );
    message.success(`已保存蓝图「${bp.name}」（${bp.members.length} 个项目）`);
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
    title="保存为蓝图"
    style="width: min(440px, 92vw)"
    :mask-closable="!submitting"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <p class="hint">
      将当前 Workspace 的 {{ projectCount }} 个项目记为模板。源分支会优先取各仓默认分支（如
      main），而不是当前开发分支；可在「管理蓝图」里按仓调整。
    </p>
    <NForm label-placement="top">
      <NFormItem label="蓝图名称" required>
        <NInput
          v-model:value="name"
          placeholder="例如 platform-stack"
          :disabled="submitting"
          @keydown.enter.prevent="submit"
        />
      </NFormItem>
    </NForm>
    <template #footer>
      <div class="footer">
        <NButton :disabled="submitting" @click="close">取消</NButton>
        <NButton
          type="primary"
          :loading="submitting"
          :disabled="!projectCount"
          @click="submit"
        >
          保存
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.hint {
  margin: 0 0 14px;
  font-size: 13px;
  color: var(--text-dim);
  line-height: 1.5;
}

.footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
