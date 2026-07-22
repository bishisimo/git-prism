<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import {
  NButton,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NSelect,
  NSwitch,
  NTabs,
  NTabPane,
  useMessage,
} from "naive-ui";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import type { AppSettings } from "../../types";

const store = useAppStore();
const message = useMessage();
const saving = ref(false);
const testing = ref(false);

/** Pinia/Vue reactive 是 Proxy，structuredClone 会抛错导致白屏 */
function cloneSettings(s: AppSettings): AppSettings {
  const base: AppSettings = {
    restoreSession: true,
    scanDepth: 1,
    diffMode: "unified",
    externalEditor: "",
    recentWorkspaces: [],
    openWorkspaces: [],
    git: {
      pushDefault: "simple",
      pushTagsByDefault: false,
      allowForceWithLease: true,
      allowForce: false,
      fetchBeforePush: false,
    },
    ai: {
      provider: "openai_compatible",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "",
      model: "gpt-4.1-mini",
      format: "conventional",
      customTemplate: "{type}({scope}): {subject}\n\n{body}",
      language: "zh-CN",
      verbosity: "concise",
      maxDiffChars: 12000,
    },
    favoriteBranches: {},
    compareBranches: {},
  };
  const raw = JSON.parse(JSON.stringify(s)) as Partial<AppSettings>;
  return {
    ...base,
    ...raw,
    git: { ...base.git, ...(raw.git ?? {}) },
    ai: { ...base.ai, ...(raw.ai ?? {}) },
    favoriteBranches: { ...(raw.favoriteBranches ?? {}) },
    compareBranches: { ...(raw.compareBranches ?? {}) },
  };
}

const draft = reactive<AppSettings>(cloneSettings(store.settings));

watch(
  () => store.showSettings,
  (open) => {
    if (open) Object.assign(draft, cloneSettings(store.settings));
  },
  { immediate: true },
);

const providerOptions = [
  { label: "OpenAI 兼容 API", value: "openai_compatible" },
  { label: "Anthropic 兼容 API", value: "anthropic_compatible" },
  { label: "Ollama（本地）", value: "ollama" },
];

const providerDefaults: Record<string, { baseUrl: string; model: string; basePlaceholder: string }> = {
  openai_compatible: {
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4.1-mini",
    basePlaceholder: "https://api.openai.com/v1",
  },
  anthropic_compatible: {
    baseUrl: "https://api.anthropic.com/v1",
    model: "claude-sonnet-4-20250514",
    basePlaceholder: "https://api.anthropic.com/v1",
  },
  ollama: {
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "llama3.2",
    basePlaceholder: "http://127.0.0.1:11434/v1",
  },
};

const knownDefaultUrls = new Set(
  Object.values(providerDefaults).map((d) => d.baseUrl),
);

watch(
  () => draft.ai.provider,
  (provider, prev) => {
    if (!prev || provider === prev) return;
    const next = providerDefaults[provider];
    if (!next) return;
    // 仍是上一 Provider 的默认值时，切换时带上新默认，避免手动改过的自定义网关被覆盖
    if (!draft.ai.baseUrl || knownDefaultUrls.has(draft.ai.baseUrl)) {
      draft.ai.baseUrl = next.baseUrl;
    }
    const prevDefaults = providerDefaults[prev];
    if (!draft.ai.model || (prevDefaults && draft.ai.model === prevDefaults.model)) {
      draft.ai.model = next.model;
    }
  },
);

const baseUrlPlaceholder = computed(
  () => providerDefaults[draft.ai.provider]?.basePlaceholder ?? "https://api.openai.com/v1",
);

const formatOptions = [
  { label: "Conventional Commits", value: "conventional" },
  { label: "自由格式", value: "free" },
  { label: "自定义模板", value: "custom" },
];

const languageOptions = [
  { label: "简体中文", value: "zh-CN" },
  { label: "English", value: "en" },
];

const verbosityOptions = [
  { label: "简洁", value: "concise" },
  { label: "标准", value: "standard" },
  { label: "详细", value: "detailed" },
];

const diffModeOptions = [
  { label: "Unified", value: "unified" },
  { label: "Side-by-side", value: "side-by-side" },
];

const pushDefaultOptions = [
  { label: "simple（推荐）", value: "simple" },
  { label: "current", value: "current" },
  { label: "upstream", value: "upstream" },
];

const activeTab = computed({
  get: () => store.settingsSection,
  set: (v: string) => {
    store.settingsSection = v;
  },
});

async function save() {
  saving.value = true;
  try {
    store.settings = cloneSettings(draft);
    await store.persistSettings();
    message.success("设置已保存");
  } catch (e) {
    message.error(String(e));
  } finally {
    saving.value = false;
  }
}

async function testAi() {
  testing.value = true;
  try {
    store.settings = cloneSettings(draft);
    await store.persistSettings();
    const msg = await api.testAiConnection();
    message.success(`连接成功：${msg.slice(0, 80)}`);
  } catch (e) {
    message.error(String(e));
  } finally {
    testing.value = false;
  }
}

function close() {
  store.closeSettings();
}
</script>

<template>
  <div class="settings">
    <header class="bar">
      <div class="bar-title">
        <span class="mark" aria-hidden="true" />
        <h1>设置</h1>
      </div>
      <div class="bar-actions">
        <NButton @click="close">返回</NButton>
        <NButton type="primary" :loading="saving" @click="save">保存</NButton>
      </div>
    </header>

    <div class="content">
      <NTabs v-model:value="activeTab" type="line" placement="left" animated class="settings-tabs">
        <NTabPane name="general" tab="常规">
          <div class="pane">
            <NForm label-placement="left" label-width="140">
              <NFormItem label="启动恢复会话">
                <NSwitch v-model:value="draft.restoreSession" />
              </NFormItem>
              <NFormItem label="扫描深度">
                <NInputNumber v-model:value="draft.scanDepth" :min="1" :max="4" />
              </NFormItem>
              <NFormItem label="默认 Diff 模式">
                <NSelect v-model:value="draft.diffMode" :options="diffModeOptions" />
              </NFormItem>
            </NForm>
          </div>
        </NTabPane>

        <NTabPane name="workspace" tab="Workspace">
          <div class="pane">
            <NForm label-placement="left" label-width="140">
              <NFormItem label="最近打开">
                <div class="recent-list">
                  <div v-for="p in draft.recentWorkspaces" :key="p" class="recent-item">{{ p }}</div>
                  <div v-if="!draft.recentWorkspaces.length" class="hint">暂无</div>
                </div>
              </NFormItem>
            </NForm>
          </div>
        </NTabPane>

        <NTabPane name="git" tab="Git">
          <div class="pane">
            <NForm label-placement="left" label-width="160">
              <NFormItem label="外部编辑器命令">
                <NInput
                  v-model:value="draft.externalEditor"
                  placeholder="例如 code 或 cursor（可选）"
                />
              </NFormItem>
              <NFormItem label="Push 默认策略">
                <NSelect v-model:value="draft.git.pushDefault" :options="pushDefaultOptions" />
              </NFormItem>
              <NFormItem label="默认同时推送 tags">
                <NSwitch v-model:value="draft.git.pushTagsByDefault" />
              </NFormItem>
              <NFormItem label="Push 前先 Fetch">
                <NSwitch v-model:value="draft.git.fetchBeforePush" />
              </NFormItem>
              <NFormItem label="允许 force-with-lease">
                <NSwitch v-model:value="draft.git.allowForceWithLease" />
              </NFormItem>
              <NFormItem label="允许 force（危险）">
                <NSwitch v-model:value="draft.git.allowForce" />
              </NFormItem>
              <p class="hint">
                仓库的 remote / upstream 在 Branches → 管理 Remotes 中配置，写入本地 git config。
                以上仅为应用级默认策略。
              </p>
            </NForm>
          </div>
        </NTabPane>

        <NTabPane name="ai" tab="AI Commit">
          <div class="pane">
            <NForm label-placement="left" label-width="140">
              <NFormItem label="Provider">
                <NSelect v-model:value="draft.ai.provider" :options="providerOptions" />
              </NFormItem>
              <NFormItem label="Base URL">
                <NInput v-model:value="draft.ai.baseUrl" :placeholder="baseUrlPlaceholder" />
              </NFormItem>
              <NFormItem label="API Key">
                <NInput
                  v-model:value="draft.ai.apiKey"
                  type="password"
                  show-password-on="click"
                  placeholder="本地存储，不会上传到本应用服务器"
                />
              </NFormItem>
              <NFormItem label="模型">
                <NInput v-model:value="draft.ai.model" />
              </NFormItem>
              <NFormItem label="Message 格式">
                <NSelect v-model:value="draft.ai.format" :options="formatOptions" />
              </NFormItem>
              <NFormItem v-if="draft.ai.format === 'custom'" label="自定义模板">
                <NInput
                  v-model:value="draft.ai.customTemplate"
                  type="textarea"
                  :rows="4"
                />
              </NFormItem>
              <NFormItem label="生成语言">
                <NSelect v-model:value="draft.ai.language" :options="languageOptions" />
              </NFormItem>
              <NFormItem label="简洁度">
                <NSelect v-model:value="draft.ai.verbosity" :options="verbosityOptions" />
              </NFormItem>
              <NFormItem label="Diff 截断字符">
                <NInputNumber v-model:value="draft.ai.maxDiffChars" :min="2000" :step="1000" />
              </NFormItem>
              <NFormItem label=" ">
                <NButton :loading="testing" @click="testAi">测试连接</NButton>
              </NFormItem>
              <p class="hint note">
                生成时会将 staged diff 摘要发送到所选 AI 服务。Anthropic 走 Messages API；OpenAI 兼容走
                chat/completions。Ollama 可保持数据不离开本机。
              </p>
            </NForm>
          </div>
        </NTabPane>
      </NTabs>
    </div>
  </div>
</template>

<style scoped>
.settings {
  height: 100%;
  display: flex;
  flex-direction: column;
  background:
    radial-gradient(900px 400px at 0% 0%, #d9ebea 0%, transparent 55%),
    var(--bg-window);
}

.bar {
  height: 52px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 22px;
  background: var(--bg-panel);
  border-bottom: 1px solid var(--border);
  box-shadow: var(--shadow-soft);
  z-index: 1;
}

.bar-title {
  display: flex;
  align-items: center;
  gap: 10px;
}

.mark {
  width: 10px;
  height: 10px;
  border-radius: 2px;
  background: linear-gradient(135deg, var(--accent) 0%, var(--accent-deep) 60%, #c47a12 130%);
}

.bar h1 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.01em;
}

.bar-actions {
  display: flex;
  gap: 8px;
}

.content {
  flex: 1;
  min-height: 0;
  padding: 18px 22px 28px;
  overflow: auto;
}

.settings-tabs {
  max-width: 920px;
  min-height: 100%;
}

.settings-tabs :deep(.n-tabs-nav) {
  padding-right: 8px;
}

.settings-tabs :deep(.n-tabs-tab) {
  padding: 8px 14px !important;
  border-radius: var(--radius);
}

.settings-tabs :deep(.n-tabs-tab--active) {
  background: var(--accent-soft);
}

.pane {
  max-width: 560px;
  padding: 4px 8px 12px 20px;
}

.hint {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-dim);
  line-height: 1.55;
}

.hint.note {
  margin-top: 4px;
  padding: 10px 12px;
  border-radius: var(--radius);
  background: var(--warn-soft);
  color: var(--warn);
  border: 1px solid color-mix(in srgb, var(--warn) 18%, transparent);
}

.recent-list {
  width: 100%;
  padding: 6px 0;
}

.recent-item {
  font-family: var(--mono);
  font-size: 12px;
  padding: 6px 8px;
  color: var(--text-dim);
  border-radius: var(--radius);
}

.recent-item:hover {
  background: var(--bg-hover);
}
</style>
