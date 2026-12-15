<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import {
  NButton,
  NForm,
  NFormItem,
  NIcon,
  NInput,
  NInputNumber,
  NModal,
  NSelect,
  NSwitch,
  NTabs,
  NTabPane,
  NTooltip,
} from "naive-ui";
import { useNotify } from "../../composables/useNotify";
import { Checkmark, InformationCircleOutline } from "@vicons/ionicons5";
import { open } from "@tauri-apps/plugin-dialog";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import type { AppSettings, BranchWatch } from "../../types";
import { applyAppearance } from "../../theme/appearance";
import GitConfigPane from "./GitConfigPane.vue";
import { splitRemoteBranch } from "../../utils/branchWatch";
import { expandUserPath } from "../../utils/userPath";

const store = useAppStore();
const message = useNotify();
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
    defaultWorkspaceParent: "~/workspaces",
    lastWorkspaceParent: "",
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
    appearance: {
      theme: "system",
      colorScheme: "sky",
      uiFont: "source-sans",
      fontSize: 13,
    },
    favoriteBranches: {},
    compareBranches: {},
    watchedBaselines: [],
    watchTips: {},
    watchEvents: [],
    workspaceMeta: {},
    pinnedWorkspaces: [],
  };
  const raw = JSON.parse(JSON.stringify(s)) as Partial<AppSettings>;
  return {
    ...base,
    ...raw,
    git: { ...base.git, ...(raw.git ?? {}) },
    ai: { ...base.ai, ...(raw.ai ?? {}) },
    appearance: { ...base.appearance, ...(raw.appearance ?? {}) },
    favoriteBranches: { ...(raw.favoriteBranches ?? {}) },
    compareBranches: { ...(raw.compareBranches ?? {}) },
    watchedBaselines: [...(raw.watchedBaselines ?? [])],
    watchTips: { ...(raw.watchTips ?? {}) },
    watchEvents: [...(raw.watchEvents ?? [])],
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

/** 设置页内即时预览外观；关闭未保存时由 close() 还原。 */
watch(
  () => ({
    theme: draft.appearance.theme,
    colorScheme: draft.appearance.colorScheme,
    uiFont: draft.appearance.uiFont,
    fontSize: draft.appearance.fontSize,
  }),
  (appearance) => {
    if (!store.showSettings) return;
    applyAppearance(appearance);
  },
);

const themeOptions = [
  { label: "浅色", value: "light" },
  { label: "深色", value: "dark" },
  { label: "跟随系统", value: "system" },
];

const colorSchemes = [
  {
    value: "sky",
    name: "天青月白",
    description: "清透青蓝，安静耐看",
    colors: ["#eaf1f2", "#f8faf9", "#356b78", "#92b9bf", "#263b42"],
  },
  {
    value: "vermilion",
    name: "朱砂宣纸",
    description: "暖白底色，朱砂点睛",
    colors: ["#f0ebe1", "#fff9ef", "#a34739", "#c6a064", "#3f332f"],
  },
  {
    value: "bamboo",
    name: "竹绿米白",
    description: "柔和竹绿，清新自然",
    colors: ["#edf0e5", "#fafbf4", "#486c4e", "#a5b47e", "#303b32"],
  },
] as const;

const uiFontOptions = [
  { label: "Source Sans 3", value: "source-sans" },
  { label: "JetBrains Mono", value: "jetbrains-mono" },
  { label: "系统默认", value: "system" },
];

const fontSizeOptions = [
  { label: "12", value: 12 },
  { label: "13", value: 13 },
  { label: "14", value: 14 },
  { label: "15", value: 15 },
  { label: "16", value: 16 },
];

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

/** 最近列表由后端维护，移除立即生效，不等「保存」。 */
async function removeRecent(path: string) {
  try {
    await store.forgetRecentWorkspace(path);
    draft.recentWorkspaces = [...store.settings.recentWorkspaces];
  } catch (e) {
    message.error(String(e));
  }
}

async function pickDefaultWorkspaceParent() {
  const selected = await open({
    directory: true,
    multiple: false,
    title: "选择默认 Workspace 父目录",
    defaultPath:
      (await expandUserPath(draft.defaultWorkspaceParent || "~/workspaces").catch(() => undefined)) ||
      undefined,
  });
  if (!selected || Array.isArray(selected)) return;
  draft.defaultWorkspaceParent = selected;
}

function resetDefaultWorkspaceParent() {
  draft.defaultWorkspaceParent = "~/workspaces";
}

/** 按远程分组的已订阅项。 */
const watchGroups = computed(() => {
  const order: string[] = [];
  const map = new Map<
    string,
    { remoteKey: string; label: string; remoteName: string; branches: BranchWatch[] }
  >();
  for (const w of draft.watchedBaselines) {
    let g = map.get(w.remoteKey);
    if (!g) {
      g = {
        remoteKey: w.remoteKey,
        label: w.label || w.remoteKey,
        remoteName: w.remoteName || "origin",
        branches: [],
      };
      map.set(w.remoteKey, g);
      order.push(w.remoteKey);
    }
    g.branches.push(w);
  }
  for (const g of map.values()) {
    g.branches.sort((a, b) => a.branch.localeCompare(b.branch));
  }
  return order.map((k) => map.get(k)!);
});

/** 已打开 workspace 中可订阅的远程（按 remoteKey 去重）。 */
const availableRemotes = computed(() => {
  const map = new Map<
    string,
    { remoteKey: string; label: string; remoteName: string; path: string; name: string }
  >();
  for (const p of store.allOpenProjects()) {
    if (!p.remoteKey || !p.path) continue;
    if (map.has(p.remoteKey)) continue;
    map.set(p.remoteKey, {
      remoteKey: p.remoteKey,
      label: p.remoteLabel || p.remoteKey,
      remoteName: p.summary.remoteShort || "origin",
      path: p.path,
      name: p.name,
    });
  }
  return [...map.values()];
});

const addWatchShow = ref(false);
/** 仅添加分支时锁定远程；null 表示「添加项目」可选远程。 */
const addWatchLockedKey = ref<string | null>(null);
const addRemoteKey = ref<string | null>(null);
const addBranches = ref<string[]>([]);
const addBranchOptions = ref<{ label: string; value: string }[]>([]);
const addBranchesLoading = ref(false);
const addSubmitting = ref(false);

const addRemoteOptions = computed(() => {
  const locked = addWatchLockedKey.value;
  const remotes = availableRemotes.value;
  if (locked) {
    const hit = remotes.find((r) => r.remoteKey === locked);
    if (hit) {
      return [{ label: `${hit.label}（${hit.name}）`, value: hit.remoteKey }];
    }
    const g = watchGroups.value.find((x) => x.remoteKey === locked);
    return [
      {
        label: g?.label ?? locked,
        value: locked,
      },
    ];
  }
  // 添加项目：仍可列出已有远程（便于补分支），未打开的仅显示已订阅组
  const opts = remotes.map((r) => ({
    label: `${r.label} · ${r.name}`,
    value: r.remoteKey,
  }));
  for (const g of watchGroups.value) {
    if (!opts.some((o) => o.value === g.remoteKey)) {
      opts.push({ label: `${g.label}（未打开本地项目）`, value: g.remoteKey });
    }
  }
  return opts;
});

const addModalTitle = computed(() =>
  addWatchLockedKey.value ? "添加订阅分支" : "添加远程项目并订阅分支",
);

function resolveProbePath(remoteKey: string): string | null {
  const open = availableRemotes.value.find((r) => r.remoteKey === remoteKey);
  if (open) return open.path;
  const projects = store.findProjectsByRemoteKey(remoteKey);
  return projects[0]?.path ?? null;
}

function resolveRemoteMeta(remoteKey: string): {
  label: string;
  remoteName: string;
  path: string | null;
} {
  const open = availableRemotes.value.find((r) => r.remoteKey === remoteKey);
  if (open) {
    return { label: open.label, remoteName: open.remoteName, path: open.path };
  }
  const g = watchGroups.value.find((x) => x.remoteKey === remoteKey);
  return {
    label: g?.label ?? remoteKey,
    remoteName: g?.remoteName ?? "origin",
    path: resolveProbePath(remoteKey),
  };
}

async function loadAddBranchOptions(remoteKey: string) {
  addBranchOptions.value = [];
  addBranches.value = [];
  const meta = resolveRemoteMeta(remoteKey);
  if (!meta.path) {
    message.warning("该远程未打开本地项目，无法列出分支；请先打开对应仓库");
    return;
  }
  addBranchesLoading.value = true;
  try {
    const list = await api.listBranches(meta.path);
    const remote = meta.remoteName;
    const subscribed = new Set(
      draft.watchedBaselines
        .filter((w) => w.remoteKey === remoteKey)
        .map((w) => w.branch),
    );
    const opts: { label: string; value: string }[] = [];
    const seen = new Set<string>();
    for (const b of list) {
      if (!b.isRemote) continue;
      const parts = splitRemoteBranch(b.name);
      if (!parts || parts.remote !== remote) continue;
      if (seen.has(parts.branch) || subscribed.has(parts.branch)) continue;
      seen.add(parts.branch);
      opts.push({ label: `${parts.remote}/${parts.branch}`, value: parts.branch });
    }
    opts.sort((a, b) => a.value.localeCompare(b.value));
    addBranchOptions.value = opts;
    if (!opts.length) {
      message.info("没有可订阅的远程分支（可能都已订阅）");
    }
  } catch (e) {
    message.error(String(e));
  } finally {
    addBranchesLoading.value = false;
  }
}

function openAddProject() {
  if (!availableRemotes.value.length && !watchGroups.value.length) {
    message.warning("请先打开至少一个带远程的 Git 项目");
    return;
  }
  addWatchLockedKey.value = null;
  addRemoteKey.value = null;
  addBranches.value = [];
  addBranchOptions.value = [];
  addWatchShow.value = true;
}

function openAddBranches(remoteKey: string) {
  addWatchLockedKey.value = remoteKey;
  addRemoteKey.value = remoteKey;
  addBranches.value = [];
  addWatchShow.value = true;
  void loadAddBranchOptions(remoteKey);
}

watch(addRemoteKey, (key, prev) => {
  if (!addWatchShow.value || !key || key === prev) return;
  if (addWatchLockedKey.value && key !== addWatchLockedKey.value) return;
  void loadAddBranchOptions(key);
});

function closeAddWatch() {
  addWatchShow.value = false;
  addWatchLockedKey.value = null;
  addRemoteKey.value = null;
  addBranches.value = [];
  addBranchOptions.value = [];
}

async function confirmAddWatch() {
  const remoteKey = addRemoteKey.value;
  if (!remoteKey) {
    message.warning("请选择远程项目");
    return;
  }
  if (!addBranches.value.length) {
    message.warning("请至少选择一个分支");
    return;
  }
  addSubmitting.value = true;
  try {
    const meta = resolveRemoteMeta(remoteKey);
    const now = Date.now();
    let added = 0;
    for (const branch of addBranches.value) {
      if (
        draft.watchedBaselines.some((w) => w.remoteKey === remoteKey && w.branch === branch)
      ) {
        continue;
      }
      draft.watchedBaselines.push({
        remoteKey,
        remoteName: meta.remoteName,
        branch,
        label: meta.label,
        createdAt: now,
      });
      added += 1;
    }
    if (!added) {
      message.info("所选分支均已订阅");
    } else {
      message.success(`已加入 ${added} 个分支（保存后生效）`);
    }
    closeAddWatch();
  } finally {
    addSubmitting.value = false;
  }
}

function removeWatch(remoteKey: string, branch: string) {
  draft.watchedBaselines = draft.watchedBaselines.filter(
    (w) => !(w.remoteKey === remoteKey && w.branch === branch),
  );
  const tipKey = `${remoteKey}::${branch}`;
  if (draft.watchTips[tipKey] != null) {
    const tips = { ...draft.watchTips };
    delete tips[tipKey];
    draft.watchTips = tips;
  }
}

function removeWatchProject(remoteKey: string) {
  const branches = draft.watchedBaselines
    .filter((w) => w.remoteKey === remoteKey)
    .map((w) => w.branch);
  draft.watchedBaselines = draft.watchedBaselines.filter((w) => w.remoteKey !== remoteKey);
  const tips = { ...draft.watchTips };
  for (const branch of branches) {
    delete tips[`${remoteKey}::${branch}`];
  }
  draft.watchTips = tips;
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
    draft.appearance.fontSize = Number(draft.appearance.fontSize) as AppSettings["appearance"]["fontSize"];
    store.settings = cloneSettings(draft);
    await store.persistSettings();
    applyAppearance(store.settings.appearance);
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
    applyAppearance(store.settings.appearance);
    const msg = await api.testAiConnection();
    message.success(`连接成功：${msg.slice(0, 80)}`);
  } catch (e) {
    message.error(String(e));
  } finally {
    testing.value = false;
  }
}

function close() {
  applyAppearance(store.settings.appearance);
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

        <NTabPane name="appearance" tab="外观">
          <div class="pane pane-wide appearance-pane">
            <section class="appearance-section">
              <div class="appearance-heading">
                <div>
                  <h2>外观配色</h2>
                  <p>选择后立即预览，保存后应用到整个工作区</p>
                </div>
                <div class="theme-segment" role="group" aria-label="显示主题">
                  <button
                    v-for="option in themeOptions"
                    :key="option.value"
                    type="button"
                    :aria-pressed="draft.appearance.theme === option.value"
                    :class="{ selected: draft.appearance.theme === option.value }"
                    @click="draft.appearance.theme = option.value as AppSettings['appearance']['theme']"
                  >{{ option.label }}</button>
                </div>
              </div>

              <div class="scheme-grid">
                <button
                  v-for="scheme in colorSchemes"
                  :key="scheme.value"
                  type="button"
                  class="scheme-card"
                  :class="{ selected: draft.appearance.colorScheme === scheme.value }"
                  :aria-pressed="draft.appearance.colorScheme === scheme.value"
                  @click="draft.appearance.colorScheme = scheme.value"
                >
                  <span class="scheme-check" aria-hidden="true">
                    <NIcon v-if="draft.appearance.colorScheme === scheme.value" :component="Checkmark" :size="14" />
                  </span>
                  <span class="scheme-preview" :style="{ '--preview-accent': scheme.colors[2], '--preview-bg': scheme.colors[0], '--preview-panel': scheme.colors[1], '--preview-text': scheme.colors[4], '--preview-soft': scheme.colors[3] }">
                    <span class="preview-sidebar" />
                    <span class="preview-window">
                      <span class="preview-line" />
                      <span class="preview-line short" />
                      <span class="preview-block" />
                    </span>
                  </span>
                  <span class="scheme-copy">
                    <span class="scheme-name">{{ scheme.name }}</span>
                    <span class="scheme-description">{{ scheme.description }}</span>
                  </span>
                  <span class="scheme-swatches" aria-hidden="true">
                    <i v-for="color in scheme.colors" :key="color" :style="{ background: color }" />
                  </span>
                </button>
              </div>
            </section>

            <section class="appearance-section typography-section">
              <div class="appearance-heading">
                <div>
                  <h2>界面文字</h2>
                  <p>调整工作区的字体与阅读尺寸</p>
                </div>
              </div>
              <NForm label-placement="top" class="appearance-form">
                <NFormItem label="UI 字体">
                  <NSelect v-model:value="draft.appearance.uiFont" :options="uiFontOptions" />
                </NFormItem>
                <NFormItem label="界面字号">
                  <NSelect v-model:value="draft.appearance.fontSize" :options="fontSizeOptions" />
                </NFormItem>
              </NForm>
            </section>
            <p class="hint appearance-hint">未保存的调整会即时预览；点「返回」将还原，点「保存」后保留。</p>
          </div>
        </NTabPane>

        <NTabPane name="workspace" tab="Workspace">
          <div class="pane pane-wide">
            <div class="section-head">
              <h2>新建默认目录</h2>
              <p>新建 Workspace 时预填的父目录；支持 <code>~</code>。若目录不存在，创建时会自动建立。</p>
            </div>
            <NForm label-placement="left" label-width="140" class="ws-default-form">
              <NFormItem label="默认父目录">
                <div class="path-edit">
                  <NInput
                    v-model:value="draft.defaultWorkspaceParent"
                    placeholder="~/workspaces"
                  />
                  <NButton @click="pickDefaultWorkspaceParent">选择…</NButton>
                  <NButton quaternary @click="resetDefaultWorkspaceParent">恢复默认</NButton>
                </div>
              </NFormItem>
            </NForm>

            <div class="section-head">
              <h2>最近打开</h2>
              <p>最多保留 100 条。点击卡片打开 Workspace；移除仅从列表删除，不影响磁盘文件。</p>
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

        <NTabPane name="watches" tab="基线订阅">
          <div class="pane pane-wide">
            <div class="section-head">
              <h2>远程基线订阅</h2>
              <p>
                先添加远程项目，再从该远程的分支列表中选择要关注的基线；
                tip 变化会出现在顶栏铃铛。订阅与 Workspace / worktree 无关，按远程对齐。
              </p>
            </div>
            <div class="watch-toolbar">
              <NButton size="small" type="primary" secondary @click="openAddProject">
                添加远程项目…
              </NButton>
            </div>
            <div v-if="watchGroups.length" class="watch-groups">
              <section
                v-for="g in watchGroups"
                :key="g.remoteKey"
                class="watch-group"
              >
                <header class="watch-group-head">
                  <div class="watch-group-title">
                    <span class="watch-label">{{ g.label }}</span>
                    <span class="watch-key" :title="g.remoteKey">{{ g.remoteKey }}</span>
                  </div>
                  <div class="watch-group-actions">
                    <NButton size="tiny" @click="openAddBranches(g.remoteKey)">
                      添加分支…
                    </NButton>
                    <NButton
                      size="tiny"
                      quaternary
                      type="error"
                      @click="removeWatchProject(g.remoteKey)"
                    >
                      移除项目
                    </NButton>
                  </div>
                </header>
                <ul class="watch-branch-list">
                  <li v-for="w in g.branches" :key="w.branch" class="watch-branch-row">
                    <span class="watch-branch">{{ w.remoteName }}/{{ w.branch }}</span>
                    <NButton
                      size="tiny"
                      quaternary
                      type="error"
                      @click="removeWatch(w.remoteKey, w.branch)"
                    >
                      取消
                    </NButton>
                  </li>
                </ul>
              </section>
            </div>
            <div v-else class="recent-empty">
              暂无订阅。点击「添加远程项目」，选择已打开的仓库后再勾选要关注的分支。
            </div>

            <NModal
              v-model:show="addWatchShow"
              preset="card"
              :title="addModalTitle"
              style="width: 440px"
              :mask-closable="false"
              @after-leave="closeAddWatch"
            >
              <NForm label-placement="top">
                <NFormItem label="远程项目" required>
                  <NSelect
                    v-model:value="addRemoteKey"
                    :options="addRemoteOptions"
                    :disabled="!!addWatchLockedKey"
                    filterable
                    placeholder="选择已打开仓库对应的远程"
                  />
                </NFormItem>
                <NFormItem label="订阅分支" required>
                  <NSelect
                    v-model:value="addBranches"
                    multiple
                    filterable
                    :options="addBranchOptions"
                    :loading="addBranchesLoading"
                    :disabled="!addRemoteKey || addBranchesLoading"
                    placeholder="从远程分支中多选"
                    :max-tag-count="4"
                  />
                </NFormItem>
              </NForm>
              <template #footer>
                <div class="modal-foot">
                  <NButton @click="closeAddWatch">取消</NButton>
                  <NButton
                    type="primary"
                    :loading="addSubmitting"
                    :disabled="!addRemoteKey || !addBranches.length"
                    @click="confirmAddWatch"
                  >
                    添加
                  </NButton>
                </div>
              </template>
            </NModal>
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
              <NFormItem label="推送默认策略">
                <NSelect v-model:value="draft.git.pushDefault" :options="pushDefaultOptions" />
              </NFormItem>
              <NFormItem label="默认同时推送标签">
                <NSwitch v-model:value="draft.git.pushTagsByDefault" />
              </NFormItem>
              <NFormItem label="推送前先获取">
                <NSwitch v-model:value="draft.git.fetchBeforePush" />
              </NFormItem>
              <NFormItem label="允许安全强制推送">
                <NSwitch v-model:value="draft.git.allowForceWithLease" />
              </NFormItem>
              <NFormItem label="允许强制推送（危险）">
                <NSwitch v-model:value="draft.git.allowForce" />
              </NFormItem>
              <p class="hint">
                仓库的远程 / 上游在「分支 → 管理远程仓库」中配置，写入本地 git config。
                以上仅为应用级默认策略。
              </p>
            </NForm>
          </div>
        </NTabPane>

        <NTabPane name="git-config" tab="Git Config">
          <GitConfigPane />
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
                          开启后可在变基/合并冲突时请求说明、摘要与 hunk 建议/草案。仅上传冲突摘录，不会自动继续或静默改文件。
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
  background: var(--bg-window);
}

.bar {
  height: 52px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 22px;
  background: var(--bg-panel);
  border-bottom: 1px solid var(--border);
  z-index: 1;
}

.bar-title {
  display: flex;
  align-items: center;
  gap: 10px;
}

.mark {
  width: 8px;
  height: 8px;
  background: var(--text-faint);
}

.bar h1 {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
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
  max-width: 1240px;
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
  background: var(--bg-active);
  color: var(--text);
}

.pane {
  max-width: 560px;
  padding: 4px 8px 12px 20px;
}

.pane-wide {
  max-width: 1040px;
}

.appearance-pane {
  padding-top: 10px;
}

.appearance-section {
  padding: 18px 20px 20px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg-panel);
}

.appearance-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  margin-bottom: 18px;
}

.appearance-heading h2 {
  margin: 0 0 4px;
  color: var(--text);
  font-size: 15px;
  font-weight: 650;
}

.appearance-heading p {
  margin: 0;
  color: var(--text-dim);
  font-size: 12px;
  line-height: 1.5;
}

.theme-segment {
  display: inline-flex;
  flex: 0 0 auto;
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-muted);
}

.theme-segment button {
  min-height: 28px;
  padding: 0 11px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--text-dim);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.theme-segment button:hover {
  color: var(--text);
}

.theme-segment button.selected {
  border-color: var(--border);
  background: var(--bg-panel);
  color: var(--accent);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.scheme-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.scheme-card {
  position: relative;
  display: flex;
  min-width: 0;
  flex-direction: column;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg-panel);
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease, box-shadow 120ms ease;
}

.scheme-card:hover {
  border-color: var(--border-strong);
  background: var(--bg-window);
}

.scheme-card.selected {
  border: 2px solid var(--accent);
  padding: 9px;
  background: color-mix(in srgb, var(--accent-soft) 20%, var(--bg-panel));
}

.scheme-card:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.scheme-check {
  position: absolute;
  z-index: 1;
  top: 16px;
  right: 16px;
  display: grid;
  width: 22px;
  height: 22px;
  place-items: center;
  border: 1px solid color-mix(in srgb, var(--preview-accent) 35%, transparent);
  border-radius: 50%;
  background: var(--preview-panel);
  color: var(--preview-accent);
}

.scheme-preview {
  display: flex;
  gap: 8px;
  height: 92px;
  padding: 10px;
  border-radius: 5px;
  background: var(--preview-bg);
}

.preview-sidebar {
  width: 22px;
  flex: 0 0 22px;
  border-radius: 3px;
  background: var(--preview-accent);
}

.preview-window {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  justify-content: center;
  gap: 7px;
  padding: 10px;
  border: 1px solid color-mix(in srgb, var(--preview-accent) 25%, var(--preview-bg));
  border-radius: 4px;
  background: var(--preview-panel);
}

.preview-line {
  width: 88%;
  height: 6px;
  border-radius: 3px;
  background: var(--preview-text);
}

.preview-line.short {
  width: 52%;
  opacity: 0.7;
}

.preview-block {
  width: 100%;
  height: 19px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--preview-soft) 35%, var(--preview-panel));
}

.scheme-copy {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 3px;
  padding: 12px 1px 10px;
}

.scheme-name {
  color: var(--text);
  font-size: 14px;
  font-weight: 650;
}

.scheme-description {
  color: var(--text-dim);
  font-size: 11.5px;
  line-height: 1.4;
}

.scheme-swatches {
  display: flex;
  gap: 5px;
  margin-top: auto;
}

.scheme-swatches i {
  display: block;
  height: 8px;
  min-width: 0;
  flex: 1;
  border-radius: 2px;
}

.typography-section {
  margin-top: 12px;
}

.appearance-form {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.appearance-form :deep(.n-form-item) {
  margin-bottom: 0;
}

.appearance-form :deep(.n-form-item-label) {
  color: var(--text-dim);
  font-size: 12px;
}

.appearance-hint {
  margin: 10px 2px 0;
}

.section-head {
  margin-bottom: 14px;
}

.section-head h2 {
  margin: 0 0 4px;
  font-size: 14px;
  font-weight: 500;
  letter-spacing: -0.01em;
}

.section-head p {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-dim);
  line-height: 1.45;
}

.section-head p code {
  font-family: var(--mono);
  font-size: 12px;
}

.ws-default-form {
  margin-bottom: 28px;
}

.path-edit {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}

.path-edit .n-input {
  flex: 1;
  min-width: 0;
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
  border-radius: var(--radius);
  background: var(--bg-panel);
  overflow: hidden;
}

.recent-card:hover {
  border-color: var(--border-strong);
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
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  background: var(--text-faint);
  margin-top: 6px;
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

.watch-toolbar {
  margin-bottom: 12px;
}

.watch-groups {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.watch-group {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--bg-muted) 45%, transparent);
  overflow: hidden;
}

.watch-group-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
}

.watch-group-title {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.watch-group-actions {
  display: flex;
  flex-shrink: 0;
  gap: 4px;
}

.watch-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.watch-key {
  font-size: 11px;
  color: var(--text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.watch-branch-list {
  list-style: none;
  margin: 0;
  padding: 4px 0;
}

.watch-branch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
}

.watch-branch-row:hover {
  background: color-mix(in srgb, var(--bg-hover) 70%, transparent);
}

.watch-branch {
  font-size: 12px;
  font-family: var(--font-mono, ui-monospace, monospace);
  color: var(--accent);
}

.modal-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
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
  border-radius: var(--radius);
  background: var(--bg-panel);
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

@media (max-width: 780px) {
  .appearance-heading {
    flex-direction: column;
    gap: 12px;
  }

  .scheme-grid {
    grid-template-columns: 1fr;
  }

  .scheme-card {
    display: grid;
    grid-template-columns: minmax(110px, 0.75fr) minmax(0, 1fr);
    column-gap: 12px;
  }

  .scheme-preview {
    grid-row: span 2;
    height: auto;
    min-height: 94px;
  }

  .scheme-copy {
    padding: 4px 0 6px;
  }

  .scheme-swatches {
    align-self: end;
  }

  .scheme-check {
    top: 15px;
    left: 15px;
    right: auto;
  }
}

@media (max-width: 560px) {
  .content {
    padding: 12px 10px 20px;
  }

  .pane {
    padding: 2px 0 10px;
  }

  .appearance-section {
    padding: 14px 12px;
  }

  .theme-segment {
    width: 100%;
  }

  .theme-segment button {
    min-width: 0;
    flex: 1;
    padding: 0 5px;
  }

  .appearance-form {
    grid-template-columns: 1fr;
    gap: 0;
  }
}
</style>
