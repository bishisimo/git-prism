/**
 * 统计页的 ECharts 配置构建（纯函数，便于单测）。
 * 颜色由调用方从 CSS 变量读取后传入，以跟随浅色 / 深色主题。
 */
import type { ContributorStat } from "../types";
import { cumulative, formatCount } from "./commitStats";

export interface ChartPalette {
  add: string;
  del: string;
  net: string;
  text: string;
  textDim: string;
  textFaint: string;
  border: string;
  grid: string;
  tooltipBg: string;
  accent: string;
  font: string;
  mono: string;
}

/** 一个时间区间或一个提交。 */
export interface TrendColumn {
  key: string;
  label: string;
  commits: number;
  additions: number;
  deletions: number;
  /** 仅按提交维度存在。 */
  commit?: {
    hash: string;
    shortHash: string;
    subject: string;
    author: string;
    date: string;
  };
}

/** 一屏默认显示的柱数；更多时开启缩放并定位到最新一端。 */
export const VISIBLE_COLUMNS = 90;
/** 贡献者图一屏显示的人数。 */
export const VISIBLE_CONTRIBUTORS = 12;

/** tooltip 用 HTML 渲染，提交说明与作者名来自仓库，必须转义。 */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function dot(color: string): string {
  return `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px;background:${color}"></span>`;
}

function row(color: string, name: string, value: string): string {
  return `<div style="display:flex;justify-content:space-between;gap:16px"><span>${dot(color)}${name}</span><b style="font-variant-numeric:tabular-nums">${value}</b></div>`;
}

/** 缩放窗口：柱数超过 VISIBLE_COLUMNS 时只显示最新一段。 */
export function zoomStartPercent(count: number): number {
  if (count <= VISIBLE_COLUMNS) return 0;
  return Math.max(0, 100 - (VISIBLE_COLUMNS / count) * 100);
}

/**
 * 改动趋势：上半区为每个区间（或提交）的新增 / 删除柱（删除向下），
 * 下半区为所选范围内的累计新增 / 累计删除 / 净增长曲线；两区共享横轴、缩放与悬停。
 */
export function buildTrendOption(columns: TrendColumn[], p: ChartPalette) {
  const labels = columns.map((c) => (c.commit ? c.commit.shortHash : c.label));
  const cum = cumulative(columns);
  const zoomed = columns.length > VISIBLE_COLUMNS;
  const start = zoomStartPercent(columns.length);
  const axisLabel = { color: p.textFaint, fontSize: 11, fontFamily: p.mono };
  const splitLine = { lineStyle: { color: p.grid } };

  const tooltipFormatter = (params: unknown) => {
    const list = params as { dataIndex: number }[];
    const i = list[0]?.dataIndex ?? 0;
    const c = columns[i];
    const s = cum[i];
    if (!c || !s) return "";
    const head = c.commit
      ? `<div style="font-family:${p.mono};color:${p.textDim}">${escapeHtml(c.commit.shortHash)} · ${escapeHtml(c.commit.date)} · ${escapeHtml(c.commit.author)}</div>` +
        `<div style="max-width:360px;white-space:normal;margin:2px 0 6px;font-weight:600">${escapeHtml(c.commit.subject)}</div>`
      : `<div style="font-weight:600;margin-bottom:6px">${escapeHtml(c.label)} · ${c.commits} 次提交</div>`;
    return (
      head +
      row(p.add, "新增", `+${c.additions.toLocaleString()}`) +
      row(p.del, "删除", `−${c.deletions.toLocaleString()}`) +
      `<div style="border-top:1px solid ${p.border};margin:6px 0"></div>` +
      row(p.add, "累计新增", s.additions.toLocaleString()) +
      row(p.del, "累计删除", s.deletions.toLocaleString()) +
      row(p.net, "净增长", s.net.toLocaleString()) +
      (c.commit ? `<div style="margin-top:6px;color:${p.textFaint}">点击查看提交</div>` : "")
    );
  };

  return {
    animation: false,
    textStyle: { fontFamily: p.font },
    legend: {
      top: 0,
      right: 0,
      itemWidth: 12,
      itemHeight: 8,
      textStyle: { color: p.textDim, fontSize: 12 },
      data: ["新增", "删除", "累计新增", "累计删除", "净增长"],
    },
    axisPointer: { link: [{ xAxisIndex: "all" }] },
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      backgroundColor: p.tooltipBg,
      borderColor: p.border,
      textStyle: { color: p.text, fontSize: 12 },
      confine: true,
      formatter: tooltipFormatter,
    },
    grid: [
      { left: 56, right: 16, top: 32, height: "44%" },
      { left: 56, right: 16, top: "60%", bottom: zoomed ? 52 : 28 },
    ],
    xAxis: [
      {
        type: "category",
        gridIndex: 0,
        data: labels,
        axisLabel: { show: false },
        axisTick: { show: false },
        axisLine: { lineStyle: { color: p.border } },
      },
      {
        type: "category",
        gridIndex: 1,
        data: labels,
        boundaryGap: false,
        axisLabel: { ...axisLabel, hideOverlap: true },
        axisLine: { lineStyle: { color: p.border } },
      },
    ],
    yAxis: [
      {
        type: "value",
        gridIndex: 0,
        name: "每期行数",
        nameTextStyle: { color: p.textFaint, fontSize: 11, align: "left" },
        axisLabel: { ...axisLabel, formatter: (v: number) => formatCount(Math.abs(v)) },
        splitLine,
      },
      {
        type: "value",
        gridIndex: 1,
        name: "累计行数",
        nameTextStyle: { color: p.textFaint, fontSize: 11, align: "left" },
        axisLabel: { ...axisLabel, formatter: (v: number) => formatCount(v) },
        splitLine,
      },
    ],
    dataZoom: zoomed
      ? [
          { type: "inside", xAxisIndex: [0, 1], start, end: 100 },
          {
            type: "slider",
            xAxisIndex: [0, 1],
            start,
            end: 100,
            height: 18,
            bottom: 8,
            borderColor: p.border,
            textStyle: { color: p.textFaint, fontSize: 11 },
            fillerColor: `${p.accent}22`,
            handleStyle: { color: p.accent },
          },
        ]
      : [],
    series: [
      {
        name: "新增",
        type: "bar",
        stack: "delta",
        xAxisIndex: 0,
        yAxisIndex: 0,
        barMaxWidth: 18,
        itemStyle: { color: p.add },
        data: columns.map((c) => c.additions),
      },
      {
        name: "删除",
        type: "bar",
        stack: "delta",
        xAxisIndex: 0,
        yAxisIndex: 0,
        barMaxWidth: 18,
        itemStyle: { color: p.del },
        data: columns.map((c) => -c.deletions),
      },
      {
        name: "累计新增",
        type: "line",
        xAxisIndex: 1,
        yAxisIndex: 1,
        showSymbol: false,
        lineStyle: { width: 2, color: p.add },
        itemStyle: { color: p.add },
        areaStyle: { color: p.add, opacity: 0.08 },
        data: cum.map((x) => x.additions),
      },
      {
        name: "累计删除",
        type: "line",
        xAxisIndex: 1,
        yAxisIndex: 1,
        showSymbol: false,
        lineStyle: { width: 2, color: p.del },
        itemStyle: { color: p.del },
        data: cum.map((x) => x.deletions),
      },
      {
        name: "净增长",
        type: "line",
        xAxisIndex: 1,
        yAxisIndex: 1,
        showSymbol: false,
        lineStyle: { width: 2, type: "dashed", color: p.net },
        itemStyle: { color: p.net },
        data: cum.map((x) => x.net),
      },
    ],
  };
}

/** 贡献者：按改动行数降序的横向堆叠条（新增 + 删除），悬停显示提交数与占比。 */
export function buildContributorOption(people: ContributorStat[], p: ChartPalette) {
  const total = people.reduce((n, c) => n + c.additions + c.deletions, 0) || 1;
  const zoomed = people.length > VISIBLE_CONTRIBUTORS;
  const axisLabel = { color: p.textFaint, fontSize: 11, fontFamily: p.mono };

  const tooltipFormatter = (params: unknown) => {
    const list = params as { dataIndex: number }[];
    const c = people[list[0]?.dataIndex ?? 0];
    if (!c) return "";
    const lines = c.additions + c.deletions;
    return (
      `<div style="font-weight:600">${escapeHtml(c.name)}</div>` +
      `<div style="color:${p.textFaint};margin-bottom:6px">${escapeHtml(c.email)}</div>` +
      row(p.accent, "提交", `${c.commits} 次`) +
      row(p.add, "新增", `+${c.additions.toLocaleString()}`) +
      row(p.del, "删除", `−${c.deletions.toLocaleString()}`) +
      row(p.textDim, "改动占比", `${((lines / total) * 100).toFixed(1)}%`)
    );
  };

  return {
    animation: false,
    textStyle: { fontFamily: p.font },
    legend: {
      top: 0,
      right: 0,
      itemWidth: 12,
      itemHeight: 8,
      textStyle: { color: p.textDim, fontSize: 12 },
      data: ["新增", "删除"],
    },
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      backgroundColor: p.tooltipBg,
      borderColor: p.border,
      textStyle: { color: p.text, fontSize: 12 },
      confine: true,
      formatter: tooltipFormatter,
    },
    grid: { left: 8, right: zoomed ? 36 : 56, top: 28, bottom: 8, containLabel: true },
    xAxis: {
      type: "value",
      axisLabel: { ...axisLabel, formatter: (v: number) => formatCount(v) },
      splitLine: { lineStyle: { color: p.grid } },
    },
    yAxis: {
      type: "category",
      inverse: true,
      data: people.map((c) => c.name),
      axisLabel: {
        color: p.text,
        fontSize: 12,
        width: 140,
        overflow: "truncate",
        formatter: (name: string, i: number) => `${name}  {n|${people[i]?.commits ?? 0}次}`,
        rich: { n: { color: p.textFaint, fontSize: 11 } },
      },
      axisTick: { show: false },
      axisLine: { lineStyle: { color: p.border } },
    },
    dataZoom: zoomed
      ? [
          {
            type: "inside",
            yAxisIndex: 0,
            startValue: 0,
            endValue: VISIBLE_CONTRIBUTORS - 1,
            zoomOnMouseWheel: false,
            moveOnMouseWheel: true,
          },
          {
            type: "slider",
            yAxisIndex: 0,
            right: 4,
            width: 14,
            startValue: 0,
            endValue: VISIBLE_CONTRIBUTORS - 1,
            showDetail: false,
            brushSelect: false,
            borderColor: p.border,
            fillerColor: `${p.accent}22`,
            handleStyle: { color: p.accent },
          },
        ]
      : [],
    series: [
      {
        name: "新增",
        type: "bar",
        stack: "lines",
        barMaxWidth: 16,
        itemStyle: { color: p.add },
        data: people.map((c) => c.additions),
      },
      {
        name: "删除",
        type: "bar",
        stack: "lines",
        barMaxWidth: 16,
        itemStyle: { color: p.del },
        label: {
          show: true,
          position: "right",
          color: p.textFaint,
          fontSize: 11,
          fontFamily: p.mono,
          formatter: (x: { dataIndex: number }) => {
            const c = people[x.dataIndex];
            return c ? formatCount(c.additions + c.deletions) : "";
          },
        },
        data: people.map((c) => c.deletions),
      },
    ],
  };
}
