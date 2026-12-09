import { describe, expect, it } from "vitest";
import {
  buildContributorOption,
  buildTrendOption,
  escapeHtml,
  VISIBLE_COLUMNS,
  VISIBLE_CONTRIBUTORS,
  zoomStartPercent,
  type ChartPalette,
  type TrendColumn,
} from "./statsChartOptions";

const palette: ChartPalette = {
  add: "#0a0",
  del: "#a00",
  net: "#00a",
  text: "#111",
  textDim: "#333",
  textFaint: "#555",
  border: "#ccc",
  grid: "#eee",
  tooltipBg: "#fff",
  accent: "#087f5b",
  font: "sans-serif",
  mono: "monospace",
};

const col = (i: number, additions = 1, deletions = 0): TrendColumn => ({
  key: `k${i}`,
  label: `2026-01-${String(i + 1).padStart(2, "0")}`,
  commits: 1,
  additions,
  deletions,
});

type Series = { name: string; data: number[] };
type Formatter = (p: unknown) => string;

describe("buildTrendOption", () => {
  it("draws deletions downwards and cumulative lines on the second grid", () => {
    const opt = buildTrendOption([col(0, 10, 2), col(1, 5, 20)], palette);
    const byName = Object.fromEntries((opt.series as Series[]).map((s) => [s.name, s.data]));
    expect(byName["新增"]).toEqual([10, 5]);
    expect(byName["删除"]).toEqual([-2, -20]);
    expect(byName["累计新增"]).toEqual([10, 15]);
    expect(byName["累计删除"]).toEqual([2, 22]);
    expect(byName["净增长"]).toEqual([8, -7]);
    expect(opt.dataZoom).toEqual([]);
  });

  it("zooms to the newest columns when there are too many", () => {
    const columns = Array.from({ length: VISIBLE_COLUMNS * 4 }, (_, i) => col(i));
    const opt = buildTrendOption(columns, palette);
    expect(opt.dataZoom).toHaveLength(2);
    expect(zoomStartPercent(columns.length)).toBeCloseTo(75);
    expect(zoomStartPercent(10)).toBe(0);
  });

  it("escapes commit text in the tooltip", () => {
    const c: TrendColumn = {
      ...col(0, 3, 1),
      commit: {
        hash: "a".repeat(40),
        shortHash: "aaaaaaa",
        subject: '<img src=x onerror="alert(1)">',
        author: "Eve & <Co>",
        date: "2026-01-01",
      },
    };
    const opt = buildTrendOption([c], palette);
    const html = (opt.tooltip.formatter as Formatter)([{ dataIndex: 0 }]);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).toContain("Eve &amp; &lt;Co&gt;");
    expect(html).toContain("点击查看提交");
  });
});

describe("buildContributorOption", () => {
  const person = (i: number, additions: number, deletions: number) => ({
    name: `P${i}`,
    email: `p${i}@x.io`,
    commits: i + 1,
    additions,
    deletions,
  });

  it("stacks additions and deletions and reports share in the tooltip", () => {
    const opt = buildContributorOption([person(0, 75, 25), person(1, 100, 0)], palette);
    const [add, del] = opt.series as Series[];
    expect(add.data).toEqual([75, 100]);
    expect(del.data).toEqual([25, 0]);
    const html = (opt.tooltip.formatter as Formatter)([{ dataIndex: 0 }]);
    expect(html).toContain("50.0%");
    expect(html).toContain("p0@x.io");
    expect(opt.dataZoom).toEqual([]);
  });

  it("scrolls inside the chart when there are many contributors", () => {
    const people = Array.from({ length: VISIBLE_CONTRIBUTORS + 3 }, (_, i) => person(i, 1, 1));
    expect(buildContributorOption(people, palette).dataZoom).toHaveLength(2);
  });
});

describe("escapeHtml", () => {
  it("escapes all HTML-significant characters", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;",
    );
  });
});
