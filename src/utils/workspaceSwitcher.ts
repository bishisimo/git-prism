import { fuzzyScore } from "./fuzzyPath";

export type SwitcherSection = "open" | "pinned" | "recent";

/** 工作区里的一个项目；已打开的工作区带 id，未打开的只有名字（来自元数据）。 */
export interface SwitcherProject {
  name: string;
  id: string | null;
}

export interface SwitcherEntry {
  /** 工作区根路径，作为唯一键。 */
  path: string;
  name: string;
  section: SwitcherSection;
  /** 已打开时对应的 workspace id。 */
  workspaceId: string | null;
  /** 项目数；未知（旧记录、从未成功扫描）为 null。 */
  projectCount: number | null;
  /** 有改动 / 冲突 / 进行中操作的项目数，仅已打开的工作区有。 */
  dirtyCount: number | null;
  lastOpenedAt: number | null;
  pinned: boolean;
  current: boolean;
  projects: SwitcherProject[];
}

export interface SwitcherOpenWorkspace {
  id: string;
  name: string;
  rootPath: string;
  projectCount: number;
  dirtyCount: number;
  projects: { id: string; name: string }[];
}

export interface SwitcherMeta {
  name: string;
  lastOpenedAt: number;
  projectCount: number;
  projectNames?: string[];
}

export interface BuildEntriesInput {
  open: SwitcherOpenWorkspace[];
  activeId: string | null;
  pinned: string[];
  recent: string[];
  meta: Record<string, SwitcherMeta | undefined>;
}

const SECTION_RANK: Record<SwitcherSection, number> = { open: 0, pinned: 1, recent: 2 };

export function basenameOf(path: string): string {
  const norm = path.replace(/[/\\]+$/, "");
  const i = Math.max(norm.lastIndexOf("/"), norm.lastIndexOf("\\"));
  return i >= 0 ? norm.slice(i + 1) || norm : norm;
}

/** 按「已打开 → 固定 → 最近」组装条目，同一路径只出现一次。 */
export function buildEntries(input: BuildEntriesInput): SwitcherEntry[] {
  const pinnedSet = new Set(input.pinned);
  const seen = new Set<string>();
  const out: SwitcherEntry[] = [];

  for (const w of input.open) {
    seen.add(w.rootPath);
    out.push({
      path: w.rootPath,
      name: w.name,
      section: "open",
      workspaceId: w.id,
      projectCount: w.projectCount,
      dirtyCount: w.dirtyCount,
      lastOpenedAt: input.meta[w.rootPath]?.lastOpenedAt ?? null,
      pinned: pinnedSet.has(w.rootPath),
      current: w.id === input.activeId,
      projects: w.projects.map((p) => ({ name: p.name, id: p.id })),
    });
  }

  const pushStored = (path: string, section: SwitcherSection) => {
    if (seen.has(path)) return;
    seen.add(path);
    const meta = input.meta[path];
    out.push({
      path,
      name: meta?.name || basenameOf(path),
      section,
      workspaceId: null,
      projectCount: meta?.projectCount ?? null,
      dirtyCount: null,
      lastOpenedAt: meta?.lastOpenedAt ?? null,
      pinned: pinnedSet.has(path),
      current: false,
      projects: (meta?.projectNames ?? []).map((name) => ({ name, id: null })),
    });
  };

  for (const p of input.pinned) pushStored(p, "pinned");
  for (const p of input.recent) pushStored(p, "recent");
  return out;
}

/**
 * 按名称与路径模糊筛选。名称命中优先于仅路径命中，
 * 同分时按分组（已打开 → 固定 → 最近）再按最近打开时间排序。
 */
export function filterEntries(entries: SwitcherEntry[], query: string): SwitcherEntry[] {
  const q = query.trim();
  if (!q) return entries;
  const scored: { entry: SwitcherEntry; score: number }[] = [];
  for (const entry of entries) {
    const nameScore = fuzzyScore(q, entry.name);
    const pathScore = fuzzyScore(q, entry.path);
    if (nameScore == null && pathScore == null) continue;
    const score = nameScore != null ? 1000 + nameScore : (pathScore as number);
    scored.push({ entry, score });
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      SECTION_RANK[a.entry.section] - SECTION_RANK[b.entry.section] ||
      (b.entry.lastOpenedAt ?? 0) - (a.entry.lastOpenedAt ?? 0),
  );
  return scored.map((s) => s.entry);
}

export interface ProjectHit {
  entry: SwitcherEntry;
  project: SwitcherProject;
}

/**
 * 按项目名模糊匹配所有工作区里的项目。项目名与所在工作区同名时跳过
 * （单仓工作区，工作区结果已覆盖）。排序同 filterEntries，最多返回 limit 条。
 */
export function matchProjects(entries: SwitcherEntry[], query: string, limit = 30): ProjectHit[] {
  const q = query.trim();
  if (!q) return [];
  const scored: { hit: ProjectHit; score: number }[] = [];
  for (const entry of entries) {
    const wsName = entry.name.toLowerCase();
    for (const project of entry.projects) {
      if (project.name.toLowerCase() === wsName) continue;
      const score = fuzzyScore(q, project.name);
      if (score == null) continue;
      scored.push({ hit: { entry, project }, score });
    }
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      SECTION_RANK[a.hit.entry.section] - SECTION_RANK[b.hit.entry.section] ||
      (b.hit.entry.lastOpenedAt ?? 0) - (a.hit.entry.lastOpenedAt ?? 0) ||
      a.hit.project.name.localeCompare(b.hit.project.name),
  );
  return scored.slice(0, limit).map((s) => s.hit);
}

/** 名称里被 query 子序列命中的字符下标（用于高亮），不匹配返回空数组。 */
export function matchIndices(query: string, text: string): number[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hay = text.toLowerCase();
  // 先找连续子串，找不到再退回贪心子序列
  const at = hay.indexOf(q);
  if (at >= 0) return Array.from({ length: q.length }, (_, i) => at + i);
  const out: number[] = [];
  let qi = 0;
  for (let hi = 0; hi < hay.length && qi < q.length; hi++) {
    if (hay[hi] === q[qi]) {
      out.push(hi);
      qi += 1;
    }
  }
  return qi === q.length ? out : [];
}

/** 把文本拆成高亮 / 非高亮片段。 */
export function highlightParts(text: string, indices: number[]): { text: string; hit: boolean }[] {
  if (!indices.length) return [{ text, hit: false }];
  const set = new Set(indices);
  const parts: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const hit = set.has(i);
    const last = parts[parts.length - 1];
    if (last && last.hit === hit) last.text += text[i];
    else parts.push({ text: text[i], hit });
  }
  return parts;
}

/** 父目录，家目录前缀缩写为 `~`。 */
export function displayParent(path: string, home: string | null): string {
  const norm = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const i = norm.lastIndexOf("/");
  const parent = i > 0 ? norm.slice(0, i) : i === 0 ? "/" : "";
  if (!home) return parent;
  const h = home.replace(/\\/g, "/").replace(/\/+$/, "");
  if (parent === h) return "~";
  if (parent.startsWith(`${h}/`)) return `~${parent.slice(h.length)}`;
  return parent;
}

/** 相对时间（中文）。 */
export function relativeTime(at: number | null, now: number): string {
  if (at == null || at <= 0) return "";
  const diff = Math.max(0, now - at);
  const min = 60_000;
  const hour = 60 * min;
  const day = 24 * hour;
  if (diff < min) return "刚刚";
  if (diff < hour) return `${Math.floor(diff / min)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 2 * day) return "昨天";
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
  if (diff < 30 * day) return `${Math.floor(diff / (7 * day))} 周前`;
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
