<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import {
  NButton,
  NDrawer,
  NDrawerContent,
  NIcon,
  NInput,
  NPopconfirm,
  NSelect,
  NSpin,
  NTooltip,
} from "naive-ui";
import { ChevronForwardOutline, InformationCircleOutline } from "@vicons/ionicons5";
import { api } from "../../api/tauri";
import { useNotify } from "../../composables/useNotify";
import { useAppStore } from "../../stores/app";
import type {
  GitConfigEntry,
  GitConfigSnapshot,
  GitEffectiveIdentity,
  GitIncludeRule,
  GitLocalIdentity,
} from "../../types";

const store = useAppStore();
const message = useNotify();

const loading = ref(false);
const loadError = ref("");
const snap = ref<GitConfigSnapshot | null>(null);
const entryName = ref("");
const entryEmail = ref("");
const entryDirty = ref(false);
const savingEntry = ref(false);

const drawerOpen = ref(false);
const drawerKind = ref<"include" | "key">("include");
const savingRule = ref(false);
const removingRule = ref(false);

type IncludeKind = "gitdir" | "gitdir/i";

const form = reactive({
  mode: "create" as "create" | "edit",
  originalCondition: "",
  kind: "gitdir" as IncludeKind,
  pattern: "",
  filePath: "",
  name: "",
  email: "",
  nested: false,
});

const keyForm = reactive({
  mode: "create" as "create" | "edit",
  originalKey: "",
  key: "",
  value: "",
});

const kindOptions = [
  { label: "区分大小写", value: "gitdir" },
  { label: "忽略大小写", value: "gitdir/i" },
];

const drawerTitle = computed(() => {
  if (drawerKind.value === "key") {
    return keyForm.mode === "create" ? "添加配置" : "编辑配置";
  }
  return form.mode === "create" ? "添加条件配置" : "编辑条件配置";
});

const entryGroups = computed(() => {
  const groups: { group: string; items: GitConfigEntry[] }[] = [];
  for (const entry of snap.value?.entries ?? []) {
    const dot = entry.key.lastIndexOf(".");
    const group = dot > 0 ? entry.key.slice(0, dot) : entry.key;
    const found = groups.find((item) => item.group === group);
    if (found) found.items.push(entry);
    else groups.push({ group, items: [entry] });
  }
  return groups;
});

watch([entryName, entryEmail], () => {
  if (!snap.value || loading.value) return;
  entryDirty.value = entryName.value !== snap.value.name || entryEmail.value !== snap.value.email;
});

watch(
  () => store.showSettings && store.settingsSection === "git-config",
  (active) => {
    if (active) void load();
  },
  { immediate: true },
);

watch(
  () => store.activeProject?.path ?? "",
  () => {
    if (store.showSettings && store.settingsSection === "git-config") {
      void load({ keepEntry: true });
    }
  },
);

function ruleIdentity(rule: GitIncludeRule): string {
  if (rule.name && rule.email) return `${rule.name} · ${rule.email}`;
  return rule.name || rule.email || "未设置姓名和邮箱";
}

function originText(effective: GitEffectiveIdentity): string {
  if (effective.nameOrigin && effective.nameOrigin === effective.emailOrigin) {
    return effective.nameOrigin;
  }
  const parts: string[] = [];
  if (effective.nameOrigin) parts.push(`姓名 ${effective.nameOrigin}`);
  if (effective.emailOrigin) parts.push(`邮箱 ${effective.emailOrigin}`);
  return parts.join("，");
}

function localText(local: GitLocalIdentity): string {
  return [local.name, local.email].filter((v): v is string => !!v).join(" · ");
}

function rulePattern(rule: GitIncludeRule): string {
  return splitCondition(rule.condition).pattern || rule.condition;
}

function ruleKindLabel(rule: GitIncludeRule): string {
  return splitCondition(rule.condition).kind === "gitdir/i" ? "忽略大小写" : "区分大小写";
}

function splitCondition(condition: string): { kind: IncludeKind; pattern: string } {
  const lower = condition.toLowerCase();
  if (lower.startsWith("gitdir/i:")) {
    return { kind: "gitdir/i", pattern: condition.slice("gitdir/i:".length) };
  }
  if (lower.startsWith("gitdir:")) {
    return { kind: "gitdir", pattern: condition.slice("gitdir:".length) };
  }
  return { kind: "gitdir", pattern: condition };
}

/** 不以 / 结尾且不含 * 时补上 /，让 Git 匹配该目录及其子目录。 */
function ensureDirPattern(pattern: string): string {
  const p = pattern.trim();
  if (!p || p.includes("*") || p.endsWith("/")) return p;
  return `${p}/`;
}

async function load(opts?: { keepEntry?: boolean }) {
  loading.value = true;
  loadError.value = "";
  try {
    const next = await api.gitConfigSnapshot(store.activeProject?.path ?? null);
    const keep = !!opts?.keepEntry && entryDirty.value;
    snap.value = next;
    if (!keep) {
      entryName.value = next.name;
      entryEmail.value = next.email;
      entryDirty.value = false;
    }
    if (drawerOpen.value && form.mode === "edit") {
      const rule = next.includes.find((item) => item.condition === form.originalCondition);
      if (rule) form.nested = rule.nestedIncludesIgnored;
    }
  } catch (e) {
    loadError.value = String(e);
  } finally {
    loading.value = false;
  }
}

async function saveEntry() {
  savingEntry.value = true;
  try {
    await api.gitConfigSetEntry(entryName.value, entryEmail.value);
    entryDirty.value = false;
    await load();
    message.success("已写入 ~/.gitconfig");
  } catch (e) {
    message.error(String(e));
  } finally {
    savingEntry.value = false;
  }
}

function keyLeaf(key: string): string {
  const dot = key.lastIndexOf(".");
  return dot > 0 ? key.slice(dot + 1) : key;
}

function openCreate() {
  drawerKind.value = "include";
  form.mode = "create";
  form.originalCondition = "";
  form.kind = "gitdir";
  form.pattern = "";
  form.filePath = "";
  form.name = snap.value?.name ?? "";
  form.email = snap.value?.email ?? "";
  form.nested = false;
  drawerOpen.value = true;
}

function openEdit(rule: GitIncludeRule) {
  drawerKind.value = "include";
  const split = splitCondition(rule.condition);
  form.mode = "edit";
  form.originalCondition = rule.condition;
  form.kind = split.kind;
  form.pattern = split.pattern;
  form.filePath = rule.configPath;
  form.name = rule.name;
  form.email = rule.email;
  form.nested = rule.nestedIncludesIgnored;
  drawerOpen.value = true;
}

async function saveRule() {
  const pattern = form.pattern.trim();
  const filePath = form.filePath.trim();
  if (!pattern) {
    message.error("请填写匹配目录");
    return;
  }
  if (!filePath) {
    message.error("请填写配置文件路径");
    return;
  }
  savingRule.value = true;
  try {
    const normalized = ensureDirPattern(pattern);
    const condition = `${form.kind}:${normalized}`;
    await api.gitConfigUpsertInclude({
      condition,
      filePath,
      name: form.name,
      email: form.email,
      previousCondition: form.mode === "edit" ? form.originalCondition : null,
    });
    form.pattern = normalized;
    form.filePath = filePath;
    form.originalCondition = condition;
    form.mode = "edit";
    await load({ keepEntry: true });
    message.success("已写入条件配置");
  } catch (e) {
    message.error(String(e));
  } finally {
    savingRule.value = false;
  }
}

function openCreateKey() {
  drawerKind.value = "key";
  keyForm.mode = "create";
  keyForm.originalKey = "";
  keyForm.key = "";
  keyForm.value = "";
  drawerOpen.value = true;
}

function openEditKey(entry: GitConfigEntry) {
  drawerKind.value = "key";
  keyForm.mode = "edit";
  keyForm.originalKey = entry.key;
  keyForm.key = entry.key;
  keyForm.value = entry.value;
  drawerOpen.value = true;
}

async function saveKey() {
  const key = keyForm.key.trim();
  if (!key) {
    message.error("请填写配置键");
    return;
  }
  savingRule.value = true;
  try {
    await api.gitConfigSetKey({
      key,
      value: keyForm.value.trim(),
      previousKey: keyForm.mode === "edit" ? keyForm.originalKey : null,
    });
    await load({ keepEntry: true });
    const found = snap.value?.entries.find((item) => item.key.toLowerCase() === key.toLowerCase());
    keyForm.mode = "edit";
    keyForm.originalKey = found?.key ?? key;
    keyForm.key = found?.key ?? key;
    keyForm.value = found?.value ?? keyForm.value.trim();
    message.success("已写入配置");
  } catch (e) {
    message.error(String(e));
  } finally {
    savingRule.value = false;
  }
}

async function removeKey() {
  if (!keyForm.originalKey) return;
  removingRule.value = true;
  try {
    await api.gitConfigUnsetKey(keyForm.originalKey);
    drawerOpen.value = false;
    await load({ keepEntry: true });
    message.success("已去掉这条配置");
  } catch (e) {
    message.error(String(e));
  } finally {
    removingRule.value = false;
  }
}

async function removeRule() {
  if (!form.originalCondition) return;
  removingRule.value = true;
  try {
    await api.gitConfigRemoveInclude(form.originalCondition);
    drawerOpen.value = false;
    await load({ keepEntry: true });
    message.success("已去掉这条引用");
  } catch (e) {
    message.error(String(e));
  } finally {
    removingRule.value = false;
  }
}
</script>

<template>
  <NSpin :show="loading && !snap" class="git-config-spin">
    <div class="git-config">
      <p v-if="loadError" class="banner warn">{{ loadError }}</p>

      <section v-if="snap?.effective || snap?.localOverride" class="now">
        <div v-if="snap?.effective" class="now-line">
          <span class="kicker">当前仓库</span>
          <strong>{{ snap.effective.name || "未设置姓名" }}</strong>
          <span class="now-email">{{ snap.effective.email }}</span>
          <span v-if="originText(snap.effective)" class="origin">{{ originText(snap.effective) }}</span>
        </div>
        <p v-if="snap?.localOverride" class="now-local">
          本地配置会盖过全局：{{ localText(snap.localOverride) }}
        </p>
      </section>

      <section class="module">
        <header class="module-head">
          <div>
            <p class="kicker">入口</p>
            <h2>~/.gitconfig</h2>
          </div>
        </header>
        <div class="pair">
          <label class="field">
            <span>姓名</span>
            <NInput v-model:value="entryName" placeholder="user.name" />
          </label>
          <label class="field">
            <span>邮箱</span>
            <NInput v-model:value="entryEmail" placeholder="user.email" />
          </label>
        </div>
        <footer class="module-foot">
          <NButton type="primary" :loading="savingEntry" :disabled="!snap" @click="saveEntry">
            写入 ~/.gitconfig
          </NButton>
          <span v-if="entryDirty" class="foot-note">尚未写入</span>
          <span v-else-if="snap && !snap.entryExists" class="foot-note">文件还不存在，写入时会创建</span>
        </footer>
      </section>

      <section class="module">
        <header class="module-head module-head-row">
          <div>
            <p class="kicker">条件</p>
            <h2>
              <span class="title-with-tip">
                按目录引用
                <NTooltip placement="top" :style="{ maxWidth: '280px' }">
                  <template #trigger>
                    <button type="button" class="tip-btn" aria-label="目录匹配说明">
                      <NIcon :component="InformationCircleOutline" :size="15" />
                    </button>
                  </template>
                  匹配的是仓库的 git 目录。链接的 worktree 用主仓库里的 .git/worktrees/名称。
                </NTooltip>
              </span>
              <span v-if="snap" class="count">{{ snap.includes.length }}</span>
            </h2>
          </div>
          <NButton :disabled="!snap" @click="openCreate">添加</NButton>
        </header>

        <div v-if="snap && !snap.includes.length" class="empty">还没有按目录引用的配置。</div>
        <ul v-else-if="snap" class="rules">
          <li v-for="rule in snap.includes" :key="rule.condition + rule.configPath">
            <button type="button" class="rule" @click="openEdit(rule)">
              <span class="rule-main">
                <span class="rule-title">
                  <span class="rule-pattern">{{ rulePattern(rule) }}</span>
                  <span class="tag">{{ ruleKindLabel(rule) }}</span>
                  <span v-if="!rule.exists" class="tag warn">文件缺失</span>
                  <span v-if="rule.nestedIncludesIgnored" class="tag">含未展开的引用</span>
                </span>
                <span class="rule-path">{{ rule.configPath }}</span>
              </span>
              <span class="rule-ident">{{ ruleIdentity(rule) }}</span>
              <NIcon class="rule-chevron" :component="ChevronForwardOutline" :size="16" />
            </button>
          </li>
        </ul>

        <p v-if="snap && snap.unmanagedIncludeCount > 0" class="module-note">
          另有 {{ snap.unmanagedIncludeCount }} 条不是目录条件的引用，此页不编辑。
        </p>
      </section>

      <section class="module">
        <header class="module-head module-head-row">
          <div>
            <p class="kicker">文件</p>
            <h2>
              其他配置
              <span v-if="snap" class="count">{{ snap.entries.length }}</span>
            </h2>
          </div>
          <NButton :disabled="!snap" @click="openCreateKey">添加</NButton>
        </header>

        <div v-if="snap && !snap.entries.length" class="empty">还没有其他配置。</div>
        <div v-else-if="snap" class="entry-groups">
          <section v-for="group in entryGroups" :key="group.group" class="entry-group">
            <h3>{{ group.group }}</h3>
            <ul class="rules">
              <li v-for="entry in group.items" :key="entry.key">
                <button type="button" class="rule" @click="openEditKey(entry)">
                  <span class="rule-pattern">{{ keyLeaf(entry.key) }}</span>
                  <span class="rule-value">{{ entry.value }}</span>
                  <NIcon class="rule-chevron" :component="ChevronForwardOutline" :size="16" />
                </button>
              </li>
            </ul>
          </section>
        </div>
      </section>
    </div>
  </NSpin>

  <NDrawer v-model:show="drawerOpen" :width="440" placement="right" display-directive="show">
    <NDrawerContent closable :title="drawerTitle">
      <template v-if="drawerKind === 'include'">
      <section class="drawer-block">
        <h3>何时使用</h3>
        <div class="pair pair-match">
          <label class="field">
            <span>大小写</span>
            <NSelect v-model:value="form.kind" :options="kindOptions" />
          </label>
          <label class="field">
            <span class="field-label">
              匹配目录
              <NTooltip placement="top" :style="{ maxWidth: '260px' }">
                <template #trigger>
                  <button type="button" class="tip-btn" aria-label="匹配目录说明" @click.prevent>
                    <NIcon :component="InformationCircleOutline" :size="15" />
                  </button>
                </template>
                不以 / 结尾、也不含 * 时，保存会补上 /，表示该目录及其子目录。
              </NTooltip>
            </span>
            <NInput v-model:value="form.pattern" placeholder="~/src/work" />
          </label>
        </div>
      </section>

      <section class="drawer-block">
        <h3>这份文件</h3>
        <label class="field">
          <span>路径</span>
          <NInput v-model:value="form.filePath" placeholder="~/.gitconfig-work" />
        </label>
        <div class="pair">
          <label class="field">
            <span>姓名</span>
            <NInput v-model:value="form.name" placeholder="user.name" />
          </label>
          <label class="field">
            <span>邮箱</span>
            <NInput v-model:value="form.email" placeholder="user.email" />
          </label>
        </div>
        <p v-if="form.nested" class="banner warn">此文件里还有 include，这里不会展开或编辑它们。</p>
      </section>
      </template>

      <section v-else class="drawer-block">
        <label class="field">
          <span>键</span>
          <NInput v-model:value="keyForm.key" placeholder="init.defaultBranch" />
        </label>
        <label class="field">
          <span>值</span>
          <NInput v-model:value="keyForm.value" placeholder="main" />
        </label>
      </section>

      <template #footer>
        <div class="drawer-foot">
          <NPopconfirm
            v-if="drawerKind === 'include' ? form.mode === 'edit' : keyForm.mode === 'edit'"
            @positive-click="drawerKind === 'include' ? removeRule() : removeKey()"
          >
            <template #trigger>
              <NButton type="error" quaternary :loading="removingRule" :disabled="savingRule">
                {{ drawerKind === "include" ? "删除这条引用" : "删除这条配置" }}
              </NButton>
            </template>
            {{
              drawerKind === "include"
                ? "只从 ~/.gitconfig 去掉这条引用，不删除配置文件本身。"
                : "从 ~/.gitconfig 去掉这条配置。"
            }}
          </NPopconfirm>
          <span class="drawer-spacer" />
          <NButton
            type="primary"
            :loading="savingRule"
            :disabled="removingRule"
            @click="drawerKind === 'include' ? saveRule() : saveKey()"
          >
            保存
          </NButton>
        </div>
      </template>
    </NDrawerContent>
  </NDrawer>
</template>

<style scoped>
.git-config-spin {
  display: block;
  max-width: 760px;
}

.git-config {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 2px 4px 28px 20px;
}

.kicker {
  margin: 0 0 2px;
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent-deep);
}

.now {
  padding: 10px 14px;
  border-radius: var(--radius-lg);
  background: color-mix(in srgb, var(--accent-soft) 72%, var(--bg-panel));
  border: 1px solid color-mix(in srgb, var(--accent) 22%, transparent);
}

.now-line {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px 10px;
  min-width: 0;
}

.now-line .kicker {
  margin: 0;
}

.now-line strong {
  font-size: 14px;
  font-weight: 680;
}

.now-email,
.origin {
  font-size: 12.5px;
  color: var(--text-dim);
}

.origin {
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--text-faint);
}

.now-local {
  margin: 6px 0 0;
  font-size: 12.5px;
  color: var(--warn);
}

.module {
  padding: 16px 16px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-xl);
  background: var(--bg-panel);
  box-shadow: var(--shadow-soft);
}

.module-head {
  margin-bottom: 14px;
}

.module-head h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.title-with-tip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.module-head-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.count {
  margin-left: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
}

.pair {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
  gap: 12px;
}

.pair-match {
  grid-template-columns: 148px minmax(0, 1fr);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.field > span,
.field-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--text-dim);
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

.field :deep(.n-input),
.field :deep(.n-select) {
  width: 100%;
}

.module-foot {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
}

.foot-note {
  font-size: 12.5px;
  color: var(--text-faint);
}

.rules {
  list-style: none;
  margin: 0;
  padding: 0;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  overflow: hidden;
}

.rules li + li {
  border-top: 1px solid var(--border-subtle);
}

.rule {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 11px 12px;
  border: none;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.rule:hover {
  background: color-mix(in srgb, var(--bg-hover) 70%, transparent);
}

.rule-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.rule-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.rule-pattern,
.rule-path {
  font-family: var(--mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rule-pattern {
  font-size: 13px;
  font-weight: 620;
  color: var(--text);
}

.rule-path {
  font-size: 11.5px;
  color: var(--text-faint);
}

.rule-ident,
.rule-value {
  min-width: 0;
  font-size: 12.5px;
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: right;
}

.rule-value {
  font-family: var(--mono);
  font-size: 12px;
}

.entry-groups {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.entry-group h3 {
  margin: 0 0 6px;
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 650;
  color: var(--text-dim);
}

.drawer-block .field + .field {
  margin-top: 12px;
}

.rule-chevron {
  color: var(--text-faint);
}

.tag {
  padding: 1px 6px;
  border-radius: var(--radius-pill);
  background: var(--bg-muted);
  color: var(--text-dim);
  font-size: 11px;
  font-family: var(--sans);
  font-weight: 550;
}

.tag.warn,
.banner.warn {
  background: var(--warn-soft);
  color: var(--warn);
}

.banner {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--radius);
  font-size: 12.5px;
  line-height: 1.45;
}

.module-note {
  margin: 12px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-faint);
}

.empty {
  padding: 22px 12px;
  text-align: center;
  font-size: 13px;
  color: var(--text-faint);
  border: 1px dashed var(--border);
  border-radius: var(--radius-lg);
  background: color-mix(in srgb, var(--bg-muted) 40%, transparent);
}

.drawer-block + .drawer-block {
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px solid var(--border-subtle);
}

.drawer-block h3 {
  margin: 0 0 12px;
  font-size: 12px;
  font-weight: 680;
  letter-spacing: 0.04em;
  color: var(--text-dim);
}

.drawer-block .field + .pair {
  margin-top: 12px;
}

.drawer-block .banner {
  margin-top: 12px;
}

.drawer-foot {
  display: flex;
  align-items: center;
  width: 100%;
  gap: 8px;
}

.drawer-spacer {
  flex: 1;
}

@media (max-width: 720px) {
  .pair,
  .pair-match,
  .rule {
    grid-template-columns: minmax(0, 1fr);
  }

  .rule-ident {
    text-align: left;
  }
}
</style>
