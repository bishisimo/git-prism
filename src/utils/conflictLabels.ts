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
