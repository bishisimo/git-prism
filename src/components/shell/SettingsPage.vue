<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import {
  NButton,
  NForm,
  NFormItem,
  NIcon,
  NInput,
  NInputNumber,
  NSelect,
  NSwitch,
  NTabs,
  NTabPane,
  NTooltip,
  useMessage,
} from "naive-ui";
import { InformationCircleOutline } from "@vicons/ionicons5";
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
      timeoutSecs: 60,
      assistConflicts: true,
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
  { label: "统一视图", value: "unified" },
  { label: "左右视图", value: "side-by-side" },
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

function removeRecent(path: string) {
  draft.recentWorkspaces = draft.recentWorkspaces.filter((p) => p !== path);
}

async function openRecent(path: string) {
  await store.openWorkspacePath(path);
  if (store.activeWorkspace?.rootPath === path) {
    store.closeSettings();
  }
}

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
              <NFormItem label="默认 Diff 视图">
                <NSelect v-model:value="draft.diffMode" :options="diffModeOptions" />
              </NFormItem>
            </NForm>
          </div>
        </NTabPane>

        <NTabPane name="workspace" tab="Workspace">
          <div class="pane pane-wide">
            <div class="section-head">
              <h2>最近打开</h2>
              <p>点击卡片打开 Workspace；移除仅从列表删除，不影响磁盘文件。</p>
            </div>
            <div v-if="draft.recentWorkspaces.length" class="recent-grid">
              <div v-for="p in draft.recentWorkspaces" :key="p" class="recent-card">
                <button type="button" class="recent-main" :title="p" @click="openRecent(p)">
                  <span class="recent-ico" aria-hidden="true" />
                  <span class="recent-text">
                    <span class="recent-name">{{ pathName(p) }}</span>
                    <span class="recent-path">{{ pathParent(p) || p }}</span>
                  </span>
                </button>
                <button
                  type="button"
                  class="recent-remove"
                  title="从列表移除"
                  @click="removeRecent(p)"
                >
                  ×
                </button>
              </div>
            </div>
            <div v-else class="recent-empty">暂无最近打开的 Workspace</div>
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
          <div class="pane pane-wide">
            <div class="ai-split">
              <section class="ai-col">
                <div class="section-head">
                  <h2>连接</h2>
                  <p>Provider、密钥与模型</p>
                </div>
                <NForm label-placement="top" class="ai-form">
                  <NFormItem>
                    <template #label>
                      <span class="label-with-tip">
                        Provider
                        <NTooltip placement="right" :style="{ maxWidth: '280px' }">
                          <template #trigger>
                            <button type="button" class="tip-btn" aria-label="Provider 说明">
                              <NIcon :component="InformationCircleOutline" :size="15" />
                            </button>
                          </template>
                          生成时会将 staged diff 摘要发送到所选 AI 服务。Anthropic 走 Messages
                          API；OpenAI 兼容走 chat/completions。Ollama 可保持数据不离开本机。
                        </NTooltip>
                      </span>
                    </template>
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
                  <NFormItem label="请求超时（秒）">
                    <NInputNumber
                      v-model:value="draft.ai.timeoutSecs"
                      :min="5"
                      :max="600"
                      :step="5"
                      class="num-field"
                    />
                  </NFormItem>
                  <div class="ai-actions">
                    <NButton :loading="testing" @click="testAi">测试连接</NButton>
                  </div>
                </NForm>
              </section>

              <section class="ai-col">
                <div class="section-head">
                  <h2>生成</h2>
                  <p>格式、语言与上下文控制</p>
                </div>
                <NForm label-placement="top" class="ai-form">
                  <NFormItem label="Message 格式">
                    <NSelect v-model:value="draft.ai.format" :options="formatOptions" />
                  </NFormItem>
                  <NFormItem v-if="draft.ai.format === 'custom'" label="自定义模板">
                    <NInput
                      v-model:value="draft.ai.customTemplate"
                      type="textarea"
                      :rows="5"
                      placeholder="{type}({scope}): {subject}"
                    />
                  </NFormItem>
                  <div class="ai-row">
                    <NFormItem label="生成语言" class="ai-half">
                      <NSelect v-model:value="draft.ai.language" :options="languageOptions" />
                    </NFormItem>
                    <NFormItem label="简洁度" class="ai-half">
                      <NSelect v-model:value="draft.ai.verbosity" :options="verbosityOptions" />
                    </NFormItem>
                  </div>
                  <NFormItem>
                    <template #label>
                      <span class="label-with-tip">
                        Diff 截断字符
                        <NTooltip placement="top" :style="{ maxWidth: '280px' }">
                          <template #trigger>
                            <button type="button" class="tip-btn" aria-label="Diff 截断说明">
                              <NIcon :component="InformationCircleOutline" :size="15" />
                            </button>
                          </template>
                          Diff 过长时只截取前部发给模型；截断越小越省 token，但可能漏掉后半段改动。
                        </NTooltip>
                      </span>
                    </template>
                    <NInputNumber
                      v-model:value="draft.ai.maxDiffChars"
                      :min="2000"
                      :step="1000"
                      class="num-field"
                    />
                  </NFormItem>
                  <NFormItem>
                    <template #label>
                      <span class="label-with-tip">
                        AI 辅助冲突
                        <NTooltip placement="top" :style="{ maxWidth: '300px' }">
                          <template #trigger>
                            <button type="button" class="tip-btn" aria-label="AI 辅助冲突说明">
                              <NIcon :component="InformationCircleOutline" :size="15" />
                            </button>
                          </template>
                          开启后可在变基/合并冲突时请求说明、摘要与 hunk 建议/草案。仅上传冲突摘录，不会自动 Continue 或静默改文件。
                        </NTooltip>
                      </span>
                    </template>
                    <NSwitch v-model:value="draft.ai.assistConflicts" />
                  </NFormItem>
                </NForm>
              </section>
            </div>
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
  max-width: 1080px;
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

.pane-wide {
  max-width: 920px;
}

.section-head {
  margin-bottom: 14px;
}

.section-head h2 {
  margin: 0 0 4px;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -0.01em;
}

.section-head p {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-dim);
  line-height: 1.45;
}

.hint {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-dim);
  line-height: 1.55;
}

.hint.note {
  margin-top: 8px;
  padding: 10px 12px;
  border-radius: var(--radius);
  background: var(--warn-soft);
  color: var(--warn);
  border: 1px solid color-mix(in srgb, var(--warn) 18%, transparent);
}

.recent-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 10px;
}

.recent-card {
  position: relative;
  display: flex;
  align-items: stretch;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-panel);
  box-shadow: var(--shadow-soft);
  overflow: hidden;
  transition:
    border-color 0.12s ease,
    box-shadow 0.12s ease;
}

.recent-card:hover {
  border-color: color-mix(in srgb, var(--accent) 35%, var(--border));
  box-shadow:
    var(--shadow-soft),
    0 0 0 1px color-mix(in srgb, var(--accent) 12%, transparent);
}

.recent-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  border: none;
  background: transparent;
  text-align: left;
  padding: 12px 36px 12px 12px;
  cursor: pointer;
  color: inherit;
}

.recent-ico {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border-radius: 6px;
  background: linear-gradient(135deg, var(--accent) 0%, var(--accent-deep) 60%, #c47a12 140%);
  opacity: 0.9;
  margin-top: 1px;
}

.recent-text {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.recent-name {
  font-size: 13.5px;
  font-weight: 650;
  letter-spacing: -0.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recent-path {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recent-remove {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-faint);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

.recent-remove:hover {
  background: var(--bg-hover);
  color: var(--danger);
}

.recent-empty {
  padding: 28px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--text-faint);
  border: 1px dashed var(--border);
  border-radius: 8px;
  background: color-mix(in srgb, var(--bg-muted) 55%, transparent);
}

.ai-split {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 18px;
  align-items: stretch;
}

.ai-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  box-sizing: border-box;
  padding: 14px 16px 16px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-panel);
  box-shadow: var(--shadow-soft);
}

.ai-form {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.ai-form :deep(.n-form-item) {
  margin-bottom: 14px;
}

.ai-form :deep(.n-form-item-label) {
  font-size: 12.5px;
  color: var(--text-dim);
}

.ai-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
}

.ai-half {
  min-width: 0;
}

.ai-actions {
  margin-top: auto;
  padding-top: 8px;
}

.label-with-tip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.tip-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--text-faint);
  cursor: help;
  line-height: 1;
}

.tip-btn:hover {
  color: var(--accent);
}

.num-field {
  width: 100%;
  max-width: 200px;
}

@media (max-width: 900px) {
  .ai-split {
    grid-template-columns: 1fr;
  }
}
</style>
