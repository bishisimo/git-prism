import type { ChangeSource } from "../types";

export type GitConflictSide = "ours" | "theirs";

export interface ConflictPaneSide {
  /** Git index stage side this column shows. */
  gitSide: GitConflictSide;
  /** Column header. */
  label: string;
  /** Short name for buttons. */
  shortLabel: string;
  adoptLabel: string;
}

/**
 * 三栏合并布局标签。
 * 约定（对齐 JetBrains 变基合并）：左=当前，中=结果，右=另一侧。
 * 共同祖先仅在合并结果冲突块内按需展示局部（|||||||），不占用整列。
 */
export interface ConflictMergeLayout {
  left: ConflictPaneSide;
  right: ConflictPaneSide;
  resultLabel: string;
  context: string;
  legend: string;
  /** rebase | merge | cherry-pick */
  op: string;
}

type ConflictSource = Extract<ChangeSource, { kind: "conflict" }>;

function shortRef(name: string | undefined | null, fallback: string): string {
  if (!name) return fallback;
  const s = name.trim();
  if (!s) return fallback;
  return s.length > 28 ? `${s.slice(0, 12)}…${s.slice(-8)}` : s;
}

function commitLabel(hash?: string, subject?: string): string {
  if (hash && subject) {
    const sub = subject.length > 32 ? `${subject.slice(0, 30)}…` : subject;
    return `${hash} ${sub}`;
  }
  if (hash) return hash;
  if (subject) return subject;
  return "提交";
}

/**
 * 构建冲突三栏布局。
 *
 * Rebase：左=正在应用的当前分支提交(theirs)，右=Onto 基线(ours)。
 * Merge / Cherry-pick：左=当前分支(ours)，右=传入侧(theirs)。
 */
export function conflictMergeLayout(
  source: ConflictSource | null | undefined,
  currentBranch?: string | null,
): ConflictMergeLayout {
  const branch = shortRef(currentBranch, "当前分支");

  if (!source) {
    return {
      left: {
        gitSide: "theirs",
        label: "当前",
        shortLabel: "当前",
        adoptLabel: "全部采用当前",
      },
      right: {
        gitSide: "ours",
        label: "基线",
        shortLabel: "基线",
        adoptLabel: "全部采用基线",
      },
      resultLabel: "合并结果",
      context: "冲突",
      legend: "左：当前 · 中：合并结果 · 右：基线",
      op: "conflict",
    };
  }

  if (source.op === "rebase") {
    const onto = shortRef(source.onto, "onto");
    const head = shortRef(source.headName, branch);
    const applying = commitLabel(source.currentHash, source.currentSubject);
    return {
      left: {
        gitSide: "theirs",
        label: `当前 · ${applying}`,
        shortLabel: "当前",
        adoptLabel: "全部采用当前（正在应用）",
      },
      right: {
        gitSide: "ours",
        label: `基线 · ${onto}`,
        shortLabel: "基线",
        adoptLabel: `全部采用基线（${onto}）`,
      },
      resultLabel: "合并结果",
      context: `变基 ${head} → ${onto}${source.currentHash ? ` · ${applying}` : ""}`,
      legend:
        "左=正在重放的当前分支提交 · 中=合并结果（可编辑/按块采用） · 右=变基目标基线（Onto）",
      op: "rebase",
    };
  }

  if (source.op === "cherry-pick") {
    const picking = commitLabel(source.currentHash, source.currentSubject);
    return {
      left: {
        gitSide: "ours",
        label: `当前 · ${branch}`,
        shortLabel: "当前",
        adoptLabel: `全部采用当前（${branch}）`,
      },
      right: {
        gitSide: "theirs",
        label: `拣入 · ${picking}`,
        shortLabel: "拣入",
        adoptLabel: "全部采用拣入提交",
      },
      resultLabel: "合并结果",
      context: `cherry-pick → ${branch} · ${picking}`,
      legend: "左=当前分支 · 中=合并结果 · 右=被拣入的提交",
      op: "cherry-pick",
    };
  }

  return {
    left: {
      gitSide: "ours",
      label: `当前 · ${branch}`,
      shortLabel: "当前",
      adoptLabel: `全部采用当前（${branch}）`,
    },
    right: {
      gitSide: "theirs",
      label: "传入更改",
      shortLabel: "传入",
      adoptLabel: "全部采用传入更改",
    },
    resultLabel: "合并结果",
    context: `merge · ${branch}`,
    legend: "左=当前分支 · 中=合并结果 · 右=被合并进来的更改",
    op: "merge",
  };
}

export type ConflictSegment =
  | { kind: "plain"; text: string }
  | {
      kind: "conflict";
      /** Content under <<<<<<< (git ours / stage 2). */
      ours: string;
      /** Content under >>>>>>> (git theirs / stage 3). */
      theirs: string;
      base?: string;
    };

/** 将带冲突标记的工作区文本解析为 plain / conflict 段。 */
export function parseConflictSegments(text: string): ConflictSegment[] {
  const lines = text.split("\n");
  const segments: ConflictSegment[] = [];
  let plain: string[] = [];
  let i = 0;

  const flushPlain = () => {
    if (plain.length) {
      segments.push({ kind: "plain", text: plain.join("\n") });
      plain = [];
    }
  };

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.startsWith("<<<<<<<")) {
      plain.push(line);
      i += 1;
      continue;
    }
    flushPlain();
    i += 1;
    const oursLines: string[] = [];
    const baseLines: string[] = [];
    const theirsLines: string[] = [];
    let mode: "ours" | "base" | "theirs" = "ours";
    while (i < lines.length) {
      const l = lines[i]!;
      if (l.startsWith("|||||||")) {
        mode = "base";
        i += 1;
        continue;
      }
      if (l.startsWith("=======")) {
        mode = "theirs";
        i += 1;
        continue;
      }
      if (l.startsWith(">>>>>>>")) {
        i += 1;
        break;
      }
      if (mode === "ours") oursLines.push(l);
      else if (mode === "base") baseLines.push(l);
      else theirsLines.push(l);
      i += 1;
    }
    segments.push({
      kind: "conflict",
      ours: oursLines.join("\n"),
      theirs: theirsLines.join("\n"),
      base: baseLines.length ? baseLines.join("\n") : undefined,
    });
  }
  flushPlain();
  return segments;
}

export function countConflictHunks(text: string): number {
  return parseConflictSegments(text).filter((s) => s.kind === "conflict").length;
}

/** 将第 `index` 个冲突块替换为 `replacement`（不含标记）。 */
export function resolveConflictAt(
  text: string,
  index: number,
  replacement: string,
): string {
  const segments = parseConflictSegments(text);
  let conflictIdx = 0;
  const out: string[] = [];
  for (const seg of segments) {
    if (seg.kind === "plain") {
      out.push(seg.text);
      continue;
    }
    if (conflictIdx === index) {
      if (replacement.length) out.push(replacement);
    } else {
      const parts = ["<<<<<<<", seg.ours, "=======", seg.theirs, ">>>>>>>"];
      if (seg.base !== undefined) {
        parts.splice(2, 0, "|||||||", seg.base);
      }
      out.push(parts.join("\n"));
    }
    conflictIdx += 1;
  }
  return out.join("\n");
}

/** 一次性用某一 Git 侧解决全部冲突块。 */
export function resolveAllConflicts(
  text: string,
  gitSide: GitConflictSide,
): string {
  const segments = parseConflictSegments(text);
  const out: string[] = [];
  for (const seg of segments) {
    if (seg.kind === "plain") {
      out.push(seg.text);
      continue;
    }
    const body = gitSide === "ours" ? seg.ours : seg.theirs;
    if (body.length) out.push(body);
  }
  return out.join("\n");
}

/** 冲突块同时保留两侧（当前在前或基线在前，由 leftGitSide 决定展示顺序语义）。 */
export function resolveConflictBoth(
  text: string,
  index: number,
  first: GitConflictSide,
): string {
  const segments = parseConflictSegments(text);
  let conflictIdx = 0;
  const out: string[] = [];
  for (const seg of segments) {
    if (seg.kind === "plain") {
      out.push(seg.text);
      continue;
    }
    if (conflictIdx === index) {
      const a = first === "ours" ? seg.ours : seg.theirs;
      const b = first === "ours" ? seg.theirs : seg.ours;
      const parts = [a, b].filter((p) => p.length > 0);
      if (parts.length) out.push(parts.join("\n"));
    } else {
      const parts = ["<<<<<<<", seg.ours, "=======", seg.theirs, ">>>>>>>"];
      if (seg.base !== undefined) {
        parts.splice(2, 0, "|||||||", seg.base);
      }
      out.push(parts.join("\n"));
    }
    conflictIdx += 1;
  }
  return out.join("\n");
}

/** 会话内合并结果出处（不落盘）。 */
export type ResolveProvenance = "left" | "right" | "both" | "ai" | "manual";

/** 冲突块稳定 id（会话内；采用后 resolved 复用，供锚点 / 左右对照）。 */
export function newConflictBlockId(): string {
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 中栏渲染分段：未解决冲突 / 已采用（带出处与可撤销原文）/ 普通上下文。 */
export type MidPart =
  | { kind: "plain"; text: string }
  | {
      kind: "conflict";
      id: string;
      conflictIndex: number;
      ours: string;
      theirs: string;
      base?: string;
    }
  | {
      kind: "resolved";
      id: string;
      text: string;
      source: ResolveProvenance;
      /** 撤销 / 改用另一侧所需的原冲突三方。 */
      ours: string;
      theirs: string;
      base?: string;
    };

export type AnnotatedLine = {
  text: string;
  /** 所属冲突块稳定 id；非冲突行为 null。 */
  blockId: string | null;
  /** open=未采用；accepted=已采用仍对照；null=无关行。 */
  state: "open" | "accepted" | null;
  /** 未解决冲突的导航序号；已采用或无关行为 null。 */
  conflictIndex: number | null;
  /** 该块在本侧的首行，供 scrollIntoView。 */
  blockStart?: boolean;
};

function findLineSubsequence(
  haystack: string[],
  needle: string[],
  from: number,
): number {
  if (!needle.length) return -1;
  const max = haystack.length - needle.length;
  for (let i = from; i <= max; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
}

/**
 * 按中栏分段在某一侧全文中标注冲突行。
 * 未解决与已采用块均保留 blockId，采用后左右仍可对照。
 */
export function annotateSideLines(
  sideText: string,
  parts: MidPart[],
  gitSide: GitConflictSide,
): AnnotatedLine[] {
  const lines = sideText.length ? sideText.split("\n") : [""];
  const blockIds: (string | null)[] = lines.map(() => null);
  const states: (AnnotatedLine["state"])[] = lines.map(() => null);
  const conflictIndexes: (number | null)[] = lines.map(() => null);
  const starts = new Set<number>();
  let searchFrom = 0;

  for (const part of parts) {
    if (part.kind !== "conflict" && part.kind !== "resolved") continue;
    const hunk = gitSide === "ours" ? part.ours : part.theirs;
    const hunkLines = hunk.length ? hunk.split("\n") : [];
    if (hunkLines.length === 0) continue;
    const idx = findLineSubsequence(lines, hunkLines, searchFrom);
    if (idx < 0) continue;
    starts.add(idx);
    const state: "open" | "accepted" =
      part.kind === "conflict" ? "open" : "accepted";
    const cidx = part.kind === "conflict" ? part.conflictIndex : null;
    for (let i = 0; i < hunkLines.length; i++) {
      blockIds[idx + i] = part.id;
      states[idx + i] = state;
      conflictIndexes[idx + i] = cidx;
    }
    searchFrom = idx + hunkLines.length;
  }

  return lines.map((text, i) => ({
    text,
    blockId: blockIds[i] ?? null,
    state: states[i] ?? null,
    conflictIndex: conflictIndexes[i] ?? null,
    blockStart: starts.has(i) || undefined,
  }));
}

export function segmentsToMidParts(segments: ConflictSegment[]): MidPart[] {
  let conflictIndex = 0;
  return segments.map((seg) => {
    if (seg.kind === "plain") return { kind: "plain" as const, text: seg.text };
    const idx = conflictIndex;
    conflictIndex += 1;
    return {
      kind: "conflict" as const,
      id: newConflictBlockId(),
      conflictIndex: idx,
      ours: seg.ours,
      theirs: seg.theirs,
      base: seg.base,
    };
  });
}

/** 将中栏分段序列化回带冲突标记的工作区文本。 */
export function midPartsToText(parts: MidPart[]): string {
  const out: string[] = [];
  for (const p of parts) {
    if (p.kind === "plain" || p.kind === "resolved") {
      if (p.text.length) out.push(p.text);
      continue;
    }
    const marker = ["<<<<<<<", p.ours, "=======", p.theirs, ">>>>>>>"];
    if (p.base !== undefined) {
      marker.splice(2, 0, "|||||||", p.base);
    }
    out.push(marker.join("\n"));
  }
  return out.join("\n");
}

export function renumberConflictParts(parts: MidPart[]): MidPart[] {
  let i = 0;
  return parts.map((p) => {
    if (p.kind !== "conflict") return p;
    return { ...p, conflictIndex: i++ };
  });
}

export function countConflictParts(parts: MidPart[]): number {
  return parts.reduce((n, p) => (p.kind === "conflict" ? n + 1 : n), 0);
}

export function conflictLineCount(text: string): number {
  if (!text) return 0;
  return text.split("\n").length;
}
