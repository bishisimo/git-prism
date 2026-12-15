<script setup lang="ts">
/**
 * 提交贡献统计：汇总卡 + 改动趋势图（每期增删柱 + 累计曲线联动）+ 贡献者图。
 * 明细全部通过图表悬停 / 缩放表达，不再单独列表。
 * 口径（排除 merge、作者时区、.mailmap 归并）见后端 commit_stats.rs。
 */
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { NButton, NCheckbox, NSpin } from "naive-ui";
import { use } from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { BarChart, LineChart } from "echarts/charts";
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent,
} from "echarts/components";
import VChart from "vue-echarts";
import { useNotify } from "../../composables/useNotify";
import { useAppStore } from "../../stores/app";
import { api } from "../../api/tauri";
import { openCommitSession } from "../../utils/changeSession";
import {
  buildBuckets,
  formatCount,
  localToday,
  type Granularity,
} from "../../utils/commitStats";
import {
  buildContributorOption,
  buildTrendOption,
  VISIBLE_CONTRIBUTORS,
  type ChartPalette,
  type TrendColumn,
} from "../../utils/statsChartOptions";
import { appliedAppearance, resolvedTheme } from "../../theme/appearance";
import type { CommitItem, CommitStatsPayload } from "../../types";

use([
  CanvasRenderer,
  BarChart,
  LineChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
]);

type Dimension = Granularity | "commit";

const RANGES: { label: string; days: number | null }[] = [
  { label: "7 天", days: 7 },
  { label: "30 天", days: 30 },
  { label: "90 天", days: 90 },
  { label: "1 年", days: 365 },
  { label: "全部", days: null },
];

const DIMENSIONS: { id: Dimension; label: string }[] = [
  { id: "day", label: "按日" },
  { id: "week", label: "按周" },
  { id: "month", label: "按月" },
  { id: "commit", label: "按提交" },
];

/** 默认选项。切换项目时回到这里，避免在大仓库上沿用「全部」。 */
const DEFAULT_DAYS = 7;
const DEFAULT_DIMENSION: Dimension = "day";
const DEFAULT_EXCLUDE_GENERATED = true;
/** HEAD 变化后等待多久再刷新，用于合并连续的分支切换。 */
const HEAD_REFRESH_DEBOUNCE_MS = 300;
/** 与后端 commit_stats::CANCELLED_MSG 保持一致。 */
const CANCELLED_MSG = "统计已被新的请求取代";

const store = useAppStore();
const message = useNotify();

const days = ref<number | null>(DEFAULT_DAYS);
const dimension = ref<Dimension>(DEFAULT_DIMENSION);
const excludeGenerated = ref(DEFAULT_EXCLUDE_GENERATED);
const loading = ref(false);
const stats = ref<CommitStatsPayload | null>(null);
/** 丢弃过期请求的返回（快速切换范围或项目时）。 */
let requestSeq = 0;

/** 从 CSS 变量读取图表配色；依赖主题与配色方案，切换后重新计算。 */
const palette = computed<ChartPalette>(() => {
  void resolvedTheme.value;
  void appliedAppearance.value;
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    add: v("--ok", "#1a7f37"),
    del: v("--danger", "#cf222e"),
    net: v("--info", "#0969da"),
    text: v("--text", "#20252b"),
    textDim: v("--text-dim", "#525c68"),
    textFaint: v("--text-faint", "#626e7b"),
    border: v("--border", "#d1d7de"),
    grid: v("--border-subtle", "#e5e9ed"),
    tooltipBg: v("--bg-elevated", "#ffffff"),
    accent: v("--accent", "#087f5b"),
    font: v("--sans", "sans-serif"),
    mono: v("--mono", "monospace"),
  };
});

/** 时间维度：从旧到新补零分桶；提交维度：最近 N 个提交，从旧到新。 */
const columns = computed<TrendColumn[]>(() => {
  const s = stats.value;
  if (!s) return [];
  if (dimension.value === "commit") {
    return [...s.recentCommits].reverse().map((c) => ({
      key: c.hash,
      label: c.shortHash,
      commits: 1,
      additions: c.additions,
      deletions: c.deletions,
      commit: c,
    }));
  }
  return buildBuckets(s.daily, days.value, localToday(), dimension.value);
});

const trendOption = computed(() => buildTrendOption(columns.value, palette.value));

const contributorOption = computed(() =>
  buildContributorOption(stats.value?.contributors ?? [], palette.value),
);

/** 每行约 28px，超过一屏的人数用图内滚动条浏览。 */
const contributorHeight = computed(() => {
  const n = Math.min(VISIBLE_CONTRIBUTORS, stats.value?.contributors.length ?? 0);
  return `${Math.max(1, n) * 28 + 44}px`;
});

const commitCapped = computed(() => {
  const s = stats.value;
  return !!s && s.totalCommits > s.recentCommits.length;
});

const trendHint = computed(() => {
  const s = stats.value;
  if (!s) return "";
  if (dimension.value === "commit") {
    const head = commitCapped.value ? `最近 ${s.recentCommits.length} 个提交` : "全部提交";
    return `${head} · 点击柱子查看提交`;
  }
  return "累计从所选范围起点算起";
});

async function reload() {
  const project = store.activeProject;
  if (!project) return;
  const seq = ++requestSeq;
  loading.value = true;
  try {
    const result = await api.commitStats(project.path, {
      days: days.value,
      excludeGenerated: excludeGenerated.value,
    });
    if (seq !== requestSeq) return;
    stats.value = result;
  } catch (e) {
    // 被同项目的新请求取代：后端已杀掉 git 进程，这里静默丢弃。
    if (seq !== requestSeq || String(e).includes(CANCELLED_MSG)) return;
    message.error(String(e));
    stats.value = null;
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

async function onTrendClick(e: { dataIndex?: number }) {
  const c = e.dataIndex === undefined ? undefined : columns.value[e.dataIndex]?.commit;
  if (!c) return;
  const item: CommitItem = {
    hash: c.hash,
    shortHash: c.shortHash,
    subject: c.subject,
    author: c.author,
    relativeTime: c.date,
    parents: [],
  };
  try {
    await openCommitSession(store, item, { mode: "focus" });
  } catch (err) {
    message.error(String(err));
  }
}

let headTimer: ReturnType<typeof setTimeout> | null = null;

function cancelHeadRefresh() {
  if (headTimer !== null) {
    clearTimeout(headTimer);
    headTimer = null;
  }
}

// 切换项目时先同步重置选项，再由下面的 watch 统一发起一次请求。
watch(
  () => store.activeProject?.path,
  () => {
    cancelHeadRefresh();
    days.value = DEFAULT_DAYS;
    dimension.value = DEFAULT_DIMENSION;
    excludeGenerated.value = DEFAULT_EXCLUDE_GENERATED;
    stats.value = null;
  },
  { flush: "sync" },
);

watch(
  () => [store.activeProject?.path, days.value, excludeGenerated.value] as const,
  () => {
    cancelHeadRefresh();
    void reload();
  },
  { immediate: true },
);

// 同一项目内 HEAD 变化（切换分支、新提交、reset）时防抖刷新，连续切换只算最后一次。
// 保留旧数据直到新结果返回；共享历史命中后端缓存，只计算新分支独有的提交。
watch(
  () => [store.activeProject?.path, store.activeProject?.summary?.head] as const,
  ([path, head], [prevPath, prevHead]) => {
    if (path !== prevPath || !head || head === prevHead) return;
    cancelHeadRefresh();
    headTimer = setTimeout(() => {
      headTimer = null;
      void reload();
    }, HEAD_REFRESH_DEBOUNCE_MS);
  },
);

onBeforeUnmount(cancelHeadRefresh);
</script>

<template>
  <div class="stats">
    <div class="toolbar">
      <div class="seg" role="radiogroup" aria-label="统计范围">
        <button
          v-for="r in RANGES"
          :key="r.label"
          type="button"
          class="seg-item"
          :class="{ active: days === r.days }"
          role="radio"
          :aria-checked="days === r.days"
          @click="days = r.days"
        >
          {{ r.label }}
        </button>
      </div>
      <div class="seg" role="radiogroup" aria-label="统计维度">
        <button
          v-for="d in DIMENSIONS"
          :key="d.id"
          type="button"
          class="seg-item"
          :class="{ active: dimension === d.id }"
          role="radio"
          :aria-checked="dimension === d.id"
          @click="dimension = d.id"
        >
          {{ d.label }}
        </button>
      </div>
      <NCheckbox v-model:checked="excludeGenerated" size="small">
        排除锁文件 / 生成文件
      </NCheckbox>
      <span class="spacer" />
      <NButton size="small" quaternary :loading="loading" @click="reload">刷新</NButton>
    </div>

    <NSpin :show="loading" class="body">
      <div class="scroll">
        <template v-if="stats">
          <p v-if="stats.truncated" class="notice">
            提交数过多，仅统计了最近的一部分。缩小时间范围可获得完整结果。
          </p>

          <div class="cards">
            <div class="card">
              <span class="card-label">提交</span>
              <span class="card-value">{{ stats.totalCommits }}</span>
            </div>
            <div class="card">
              <span class="card-label">新增行</span>
              <span class="card-value add">+{{ formatCount(stats.additions) }}</span>
            </div>
            <div class="card">
              <span class="card-label">删除行</span>
              <span class="card-value del">−{{ formatCount(stats.deletions) }}</span>
            </div>
            <div class="card">
              <span class="card-label">贡献者</span>
              <span class="card-value">{{ stats.contributors.length }}</span>
            </div>
          </div>

          <template v-if="stats.totalCommits > 0">
            <section class="section">
              <header class="section-head">
                <h3>改动趋势</h3>
                <span class="meta">{{ trendHint }}</span>
              </header>
              <div class="panel">
                <VChart
                  class="trend-chart"
                  :option="trendOption"
                  :update-options="{ notMerge: true }"
                  autoresize
                  @click="onTrendClick"
                />
              </div>
            </section>

            <section class="section">
              <header class="section-head">
                <h3>贡献者</h3>
                <span class="meta">按改动行数排序 · 悬停查看提交数与占比</span>
              </header>
              <div class="panel">
                <VChart
                  class="contributor-chart"
                  :style="{ height: contributorHeight }"
                  :option="contributorOption"
                  :update-options="{ notMerge: true }"
                  autoresize
                />
              </div>
            </section>
          </template>
          <div v-else class="empty">所选范围内没有提交</div>
        </template>
        <div v-else-if="!loading" class="empty">暂无统计数据</div>
      </div>
    </NSpin>
  </div>
</template>

<style scoped>
.stats {
  flex: 1;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-window);
}

.toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 12px 16px 0;
  flex-shrink: 0;
}

.spacer {
  flex: 1;
}

.seg {
  display: inline-flex;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-panel);
  overflow: hidden;
}

.seg-item {
  height: 26px;
  padding: 0 12px;
  border: none;
  border-right: 1px solid var(--border);
  background: transparent;
  color: var(--text-dim);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
}

.seg-item:last-child {
  border-right: none;
}

.seg-item:hover {
  background: var(--bg-hover);
  color: var(--text);
}

.seg-item.active {
  background: var(--accent-soft);
  color: var(--accent-deep);
  font-weight: 600;
}

.body {
  flex: 1;
  min-height: 0;
  margin-top: 8px;
}

.body :deep(.n-spin-container),
.body :deep(.n-spin-content) {
  height: 100%;
}

.scroll {
  height: 100%;
  overflow: auto;
  padding: 4px 16px 20px;
}

.notice {
  margin: 4px 0 10px;
  padding: 8px 12px;
  border-radius: var(--radius);
  background: var(--warn-soft);
  color: var(--warn);
  font-size: 12.5px;
}

.cards {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  margin-top: 4px;
}

.card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-panel);
}

.card-label {
  font-size: 12px;
  color: var(--text-faint);
}

.card-value {
  font-size: 22px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--text);
}

.add {
  color: var(--ok);
}

.del {
  color: var(--danger);
}

.section {
  margin-top: 18px;
}

.section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 8px;
}

.section-head h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 650;
  color: var(--text);
}

.meta {
  font-size: 12px;
  color: var(--text-faint);
}

.panel {
  padding: 10px 10px 6px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-editor);
}

.trend-chart {
  width: 100%;
  height: 420px;
}

.contributor-chart {
  width: 100%;
}

.empty {
  padding: 40px;
  text-align: center;
  color: var(--text-faint);
  font-size: 13px;
}

@media (max-width: 900px) {
  .cards {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
