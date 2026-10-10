<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { NButton, NInput, NModal } from "naive-ui";
import { useNotify } from "../../composables/useNotify";
import { open } from "@tauri-apps/plugin-dialog";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import { expandUserPath, preferredWorkspaceParent } from "../../utils/userPath";

const props = withDefaults(
  defineProps<{
    show: boolean;
    /** `open`：创建后打开 Workspace；`pathOnly`：只建目录并 emit created。 */
    mode?: "open" | "pathOnly";
  }>(),
  { mode: "open" },
);

const emit = defineEmits<{
  "update:show": [boolean];
  created: [rootPath: string];
}>();

const store = useAppStore();
const message = useNotify();

const parentDir = ref("");
const name = ref("");
const submitting = ref(false);

const nameError = computed(() => {
  const n = name.value.trim();
  if (!n) return "";
  if (n === "." || n === "..") return "非法文件夹名";
  if (/[/\\]/.test(n) || n.includes("..") || n.includes("\0")) {
    return "不能包含路径分隔符或 ..";
  }
  if (n.startsWith(".")) return "不能以 . 开头";
  return "";
});

const previewPath = computed(() => {
  const parent = parentDir.value.replace(/[/\\]+$/, "");
  const n = name.value.trim();
  if (!parent || !n) return "";
  const sep = parent.includes("\\") && !parent.includes("/") ? "\\" : "/";
  return `${parent}${sep}${n}`;
});

const canSubmit = computed(
  () => !!parentDir.value.trim() && !!name.value.trim() && !nameError.value && !submitting.value,
);

watch(
  () => props.show,
  (openShow) => {
    if (!openShow) return;
    parentDir.value = preferredWorkspaceParent(store.settings);
    name.value = "";
    submitting.value = false;
  },
);

function close() {
  emit("update:show", false);
}

async function pickParent() {
  const selected = await open({
    directory: true,
    multiple: false,
    title: "选择 Workspace 父目录",
    defaultPath:
      (await expandUserPath(parentDir.value || preferredWorkspaceParent(store.settings)).catch(
        () => undefined,
      )) || undefined,
  });
  if (!selected || Array.isArray(selected)) return;
  parentDir.value = selected;
}

async function submit() {
  if (!canSubmit.value) return;
  submitting.value = true;
  try {
    if (props.mode === "pathOnly") {
      const root = await api.createWorkspace(parentDir.value.trim(), name.value.trim());
      await store.loadSettings();
      message.success("已创建 Workspace 目录");
      emit("created", root);
      close();
      return;
    }
    await store.createAndOpenWorkspace(parentDir.value.trim(), name.value.trim());
    message.success("已创建并打开 Workspace");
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
    title="新建 Workspace"
    style="width: min(520px, 94vw)"
    :mask-closable="!submitting"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <div class="form">
      <div class="field">
        <label>父目录</label>
        <div class="path-row">
          <code class="path" :title="parentDir || undefined">{{ parentDir || "—" }}</code>
          <NButton size="tiny" :disabled="submitting" @click="pickParent">选择…</NButton>
        </div>
      </div>

      <div class="field">
        <label>名称</label>
        <NInput
          v-model:value="name"
          placeholder="例如 feat-login"
          :disabled="submitting"
          :status="nameError ? 'error' : undefined"
          @keydown.enter="submit"
        />
        <p v-if="nameError" class="err">{{ nameError }}</p>
        <p v-else class="hint">将在父目录下创建空文件夹作为 Workspace 根（不初始化 Git）。</p>
      </div>

      <div v-if="previewPath" class="preview">
        <span class="preview-label">路径</span>
        <code>{{ previewPath }}</code>
      </div>
    </div>

    <template #footer>
      <div class="footer">
        <div class="spacer" />
        <NButton :disabled="submitting" @click="close">取消</NButton>
        <NButton type="primary" :loading="submitting" :disabled="!canSubmit" @click="submit">
          {{ mode === "pathOnly" ? "创建目录" : "创建并打开" }}
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.form {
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

.err {
  margin: 0;
  font-size: 12px;
  color: var(--danger);
}

.preview {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-muted);
}

.preview-label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-faint);
}

.preview code {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--text-dim);
  word-break: break-all;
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
