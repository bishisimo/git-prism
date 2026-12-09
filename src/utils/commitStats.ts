import type { DailyStat } from "../types";

/** 时间维度的分桶方式；「按提交」维度不经过分桶，单独处理。 */
export type Granularity = "day" | "week" | "month";

export interface StatBucket {
  key: string;
  label: string;
  commits: number;
  additions: number;
  deletions: number;
}

const DAY = 86_400_000;

function parseYmd(s: string): number {
  const [y, m, d] = s.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function formatYmd(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** 以周一为一周起点。 */
function weekStart(ms: number): number {
  const dow = new Date(ms).getUTCDay();
  return ms - ((dow + 6) % 7) * DAY;
}

/** 本地日历日期（YYYY-MM-DD）。 */
export function localToday(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/**
 * 把「仅含有提交日期」的数据补零为连续区间，并按日 / 周（周一起）/ 月分桶。
 *
 * - `days` 为空表示全部历史：起点取最早一次提交。
 * - 作者日期可能落在 `--since` 范围之外（rebase / 时区），此时区间向外扩展以免丢数据。
 */
export function buildBuckets(
  daily: DailyStat[],
  days: number | null,
  today: string,
  granularity: Granularity,
): StatBucket[] {
  const byDate = new Map(daily.map((d) => [d.date, d]));
  const dates = daily.map((d) => d.date).sort();
  const first = dates[0];
  const last = dates[dates.length - 1];

  let start = days ? parseYmd(today) - (days - 1) * DAY : first ? parseYmd(first) : parseYmd(today);
  let end = parseYmd(today);
  if (first && parseYmd(first) < start) start = parseYmd(first);
  if (last && parseYmd(last) > end) end = parseYmd(last);

  const buckets = new Map<string, StatBucket>();
  for (let t = start; t <= end; t += DAY) {
    const ymd = formatYmd(t);
    let key = ymd;
    let label = ymd;
    if (granularity === "week") {
      key = formatYmd(weekStart(t));
      label = `${key} 周`;
    } else if (granularity === "month") {
      key = ymd.slice(0, 7);
      label = key;
    }
    let b = buckets.get(key);
    if (!b) {
      b = { key, label, commits: 0, additions: 0, deletions: 0 };
      buckets.set(key, b);
    }
    const d = byDate.get(ymd);
    if (d) {
      b.commits += d.commits;
      b.additions += d.additions;
      b.deletions += d.deletions;
    }
  }
  return [...buckets.values()];
}

export interface CumulativePoint {
  label: string;
  additions: number;
  deletions: number;
  /** 净增长 = 累计新增 − 累计删除，可能为负。 */
  net: number;
}

/** 按顺序（从旧到新）累加，得到所选范围内的爬升曲线；起点为 0。 */
export function cumulative(
  items: { label: string; additions: number; deletions: number }[],
): CumulativePoint[] {
  let add = 0;
  let del = 0;
  return items.map((it) => {
    add += it.additions;
    del += it.deletions;
    return { label: it.label, additions: add, deletions: del, net: add - del };
  });
}

/** 1234 → 1.2k；小于 1000 原样输出。负数保留符号。 */
export function formatCount(n: number): string {
  if (n < 0) return `-${formatCount(-n)}`;
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`.replace(".0k", "k");
  return `${(n / 1_000_000).toFixed(1)}M`.replace(".0M", "M");
}
