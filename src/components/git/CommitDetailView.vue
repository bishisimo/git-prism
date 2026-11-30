<script setup lang="ts">
import { computed } from "vue";
import CommitFileStatsTree from "./CommitFileStatsTree.vue";
import { extractCommitFileStats, buildCommitFileTree } from "../../utils/commitFileStats";

const props = defineProps<{
  /** `git show --numstat -z --shortstat --format=fuller` 原文（不含 patch） */
  text: string;
}>();

type StatSeg =
  | { kind: "path"; text: string }
  | { kind: "pipe"; text: string }
  | { kind: "count"; text: string }
  | { kind: "add"; text: string }
  | { kind: "del"; text: string }
  | { kind: "plain"; text: string };

type ChangeSummary = {
  files: number;
  insertions: number;
  deletions: number;
};

type AuthorInfo = {
  name: string;
  date: string | null;
};

type ParsedDetail = {
  commit: string | null;
  merge: string[];
  author: AuthorInfo | null;
  committer: AuthorInfo | null;
  summary: ChangeSummary | null;
  message: string[];
  files: StatSeg[][];
  leftovers: string[];
};

const META_RE = /^(Merge|Author|AuthorDate|Commit|CommitDate):\s*(.*)$/;
const COMMIT_LINE_RE = /^commit\s+([0-9a-f]{7,})\b/i;
const STAT_RE = /^(.+?)\s+\|\s+(\d+)\s*([+\-]*)\s*$/;
const BIN_STAT_RE = /^(.+?)\s+\|\s+(Bin\b.*)$/;
const SUMMARY_RE =
  /^\s*(\d+)\s+files?\s+changed(?:,\s*(\d+)\s+insertions?\(\+\))?(?:,\s*(\d+)\s+deletions?\(-\))?/;

function colorStatBar(bar: string): StatSeg[] {
  const segs: StatSeg[] = [];
  let i = 0;
  while (i < bar.length) {
    const ch = bar[i];
    let j = i + 1;
    while (j < bar.length && bar[j] === ch) j += 1;
    const chunk = bar.slice(i, j);
    if (ch === "+") segs.push({ kind: "add", text: chunk });
    else if (ch === "-") segs.push({ kind: "del", text: chunk });
    else segs.push({ kind: "plain", text: chunk });
    i = j;
  }
  return segs;
}

function parseSummary(line: string): ChangeSummary | null {
  const m = SUMMARY_RE.exec(line);
  if (!m) return null;
  return {
    files: Number(m[1] || 0),
    insertions: Number(m[2] || 0),
    deletions: Number(m[3] || 0),
  };
}

function parseStatLine(line: string): StatSeg[] | null {
  const m = STAT_RE.exec(line);
  if (m) {
    const path = m[1];
    const count = m[2];
    const bar = m[3] ?? "";
    const segs: StatSeg[] = [
      { kind: "path", text: path },
      { kind: "pipe", text: " | " },
      { kind: "count", text: count },
    ];
    if (bar) {
      segs.push({ kind: "plain", text: " " });
      segs.push(...colorStatBar(bar));
    }
    return segs;
  }
  const bin = BIN_STAT_RE.exec(line);
  if (!bin) return null;
  return [
    { kind: "path", text: bin[1] },
    { kind: "pipe", text: " | " },
    { kind: "plain", text: bin[2] },
  ];
}

/** 解析 fuller + --stat，拆成 Commit / Merge / Author 等卡片数据。 */
function parseShow(raw: string): ParsedDetail {
  const empty: ParsedDetail = {
    commit: null,
    merge: [],
    author: null,
    committer: null,
    summary: null,
    message: [],
    files: [],
    leftovers: [],
  };
  if (!raw.trim()) return empty;

  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  let i = 0;

  let commit: string | null = null;
  const merge: string[] = [];
  let authorName: string | null = null;
  let authorDate: string | null = null;
  let committerName: string | null = null;
  let committerDate: string | null = null;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) break;

    const commitMatch = COMMIT_LINE_RE.exec(line);
    if (commitMatch) {
      commit = commitMatch[1];
      i += 1;
      continue;
    }

    const m = META_RE.exec(line);
    if (!m) break;
    const label = m[1];
    const value = m[2].trim();
    if (label === "Merge") {
      merge.push(...value.split(/\s+/).filter(Boolean));
    } else if (label === "Author") authorName = value;
    else if (label === "AuthorDate") authorDate = value;
    else if (label === "Commit") committerName = value;
    else if (label === "CommitDate") committerDate = value;
    i += 1;
  }

  while (i < lines.length && !lines[i].trim()) i += 1;

  const message: string[] = [];
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j += 1;
      const next = lines[j] ?? "";
      const looksLikeStat =
        STAT_RE.test(next) ||
        BIN_STAT_RE.test(next) ||
        SUMMARY_RE.test(next) ||
        (next.startsWith(" ") && !next.startsWith("    "));
      if (looksLikeStat) break;
      message.push("");
      i += 1;
      continue;
    }
    if (line.startsWith("    ")) {
      message.push(line.slice(4));
      i += 1;
      continue;
    }
    break;
  }
  while (message.length && message[message.length - 1] === "") message.pop();

  while (i < lines.length && !lines[i].trim()) i += 1;

  let summary: ChangeSummary | null = null;
  const files: StatSeg[][] = [];
  const leftovers: string[] = [];
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const sum = parseSummary(line.trimStart());
    if (sum) {
      summary = sum;
      i += 1;
      continue;
    }
    const stat = parseStatLine(line);
    if (stat) {
      files.push(stat);
      i += 1;
      continue;
    }
    leftovers.push(line);
    i += 1;
  }

  return {
    commit,
    merge,
    author: authorName ? { name: authorName, date: authorDate } : null,
    committer: committerName
      ? { name: committerName, date: committerDate }
      : null,
    summary,
    message,
    files,
    leftovers,
  };
}

const extracted = computed(() => extractCommitFileStats(props.text));
const fileTree = computed(() => buildCommitFileTree(extracted.value.files));
const detail = computed(() => parseShow(extracted.value.text));

const shortHash = (h: string) => (h.length > 12 ? h.slice(0, 12) : h);

/** Committer 与 Author 相同时不重复展示。 */
const showCommitter = computed(() => {
  const d = detail.value;
  if (!d.committer) return false;
  if (!d.author) return true;
  return (
    d.committer.name !== d.author.name || d.committer.date !== d.author.date
  );
});
</script>

<template>
  <div v-if="!text.trim()" class="empty">无内容</div>
  <div v-else class="commit-detail">
    <!-- Commit -->
    <section v-if="detail.commit || detail.summary" class="card">
      <header class="card-head">Commit</header>
      <div class="card-body">
        <code v-if="detail.commit" class="hash-value">{{ detail.commit }}</code>
        <div v-if="detail.summary" class="summary-chips" :class="{ spaced: !!detail.commit }">
          <span class="chip">
            <strong>{{ detail.summary.files }}</strong>
            files changed
          </span>
          <span v-if="detail.summary.insertions > 0" class="chip chip-add">
            <strong>+{{ detail.summary.insertions }}</strong>
            insertions
          </span>
          <span v-if="detail.summary.deletions > 0" class="chip chip-del">
            <strong>−{{ detail.summary.deletions }}</strong>
            deletions
          </span>
        </div>
      </div>
    </section>

    <section v-if="fileTree.length" class="card">
      <header class="card-head">
        变更文件
        <span class="card-head-meta">{{ extracted.files.length }} 个文件 · 新增 / 删除</span>
      </header>
      <div class="file-tree-body">
        <CommitFileStatsTree :key="detail.commit ?? text" :nodes="fileTree" />
      </div>
    </section>

    <!-- Merge -->
    <section v-if="detail.merge.length" class="card">
      <header class="card-head">Merge</header>
      <div class="card-body merge-parents">
        <div v-for="(h, hi) in detail.merge" :key="hi" class="merge-row">
          <span class="merge-idx">parent {{ hi + 1 }}</span>
          <code class="hash-value subtle" :title="h">{{ shortHash(h) }}</code>
        </div>
      </div>
    </section>

    <!-- Author -->
    <section v-if="detail.author || showCommitter" class="card">
      <header class="card-head">Author</header>
      <div class="card-body person-grid">
        <template v-if="detail.author">
          <div class="person-row">
            <span class="person-label">Author</span>
            <span class="person-value">{{ detail.author.name }}</span>
          </div>
          <div v-if="detail.author.date" class="person-row">
            <span class="person-label">Date</span>
            <span class="person-value mono">{{ detail.author.date }}</span>
          </div>
        </template>
        <template v-if="showCommitter && detail.committer">
          <div class="person-row" :class="{ separated: !!detail.author }">
            <span class="person-label">Committer</span>
            <span class="person-value">{{ detail.committer.name }}</span>
          </div>
          <div v-if="detail.committer.date" class="person-row">
            <span class="person-label">Date</span>
            <span class="person-value mono">{{ detail.committer.date }}</span>
          </div>
        </template>
      </div>
    </section>

    <!-- 提交说明 -->
    <section v-if="detail.message.length" class="card">
      <header class="card-head">提交说明</header>
      <div class="card-body message">
        <p
          v-for="(line, li) in detail.message"
          :key="li"
          class="msg-line"
          :class="{ subject: li === 0, blank: line === '' }"
        >
          {{ line || "\u00a0" }}
        </p>
      </div>
    </section>

    <!-- 变更文件 -->
    <section v-if="detail.files.length" class="card">
      <header class="card-head">
        变更文件
        <span class="card-head-meta">{{ detail.files.length }}</span>
      </header>
      <div class="card-body file-list">
        <div v-for="(segs, fi) in detail.files" :key="fi" class="stat-line">
          <span
            v-for="(seg, si) in segs"
            :key="si"
            :class="['seg', seg.kind]"
          >{{ seg.text }}</span>
        </div>
      </div>
    </section>

    <pre v-for="(line, li) in detail.leftovers" :key="li" class="plain">{{ line }}</pre>
  </div>
</template>

<style scoped>
.commit-detail {
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-size: 13px;
  line-height: 1.55;
  color: var(--text);
}

.card {
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-panel);
  overflow: hidden;
}

.card-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  font-family: var(--sans);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-faint);
  background: var(--bg-muted);
  border-bottom: 1px solid var(--border);
}

.card-head-meta {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0;
  text-transform: none;
  color: var(--text-dim);
}

.card-body {
  padding: 12px;
}

.hash-value {
  display: block;
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 600;
  color: var(--accent-deep);
  word-break: break-all;
  line-height: 1.45;
}

.hash-value.subtle {
  font-weight: 500;
  color: var(--text);
}

.merge-parents {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.merge-row {
  display: grid;
  grid-template-columns: 72px minmax(0, 1fr);
  column-gap: 10px;
  align-items: baseline;
}

.merge-idx {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-faint);
  font-family: var(--sans);
}

.person-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.person-row {
  display: grid;
  grid-template-columns: 88px minmax(0, 1fr);
  column-gap: 12px;
  align-items: baseline;
}

.person-row.separated {
  margin-top: 4px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}

.person-label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--text-faint);
  font-family: var(--sans);
}

.person-value {
  font-family: var(--sans);
  font-size: 13px;
  color: var(--text);
  word-break: break-word;
}

.person-value.mono {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--text-dim);
}

.summary-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.summary-chips.spaced {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}

.chip {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  padding: 4px 8px;
  border-radius: 4px;
  background: var(--bg-muted);
  border: 1px solid var(--border);
  font-family: var(--sans);
  font-size: 12px;
  color: var(--text-dim);
}

.chip strong {
  font-family: var(--mono);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--text);
}

.chip-add strong {
  color: var(--ok);
}

.chip-del strong {
  color: var(--danger);
}

.msg-line {
  margin: 0;
  font-family: var(--sans);
  font-size: 13px;
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
}

.msg-line.subject {
  font-size: 15px;
  font-weight: 600;
  line-height: 1.4;
  margin-bottom: 2px;
}

.msg-line.blank {
  height: 0.65em;
}

.file-tree-body {
  padding: 6px 4px;
  overflow-x: auto;
}

.file-list {
  padding: 8px 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.card-body.file-list {
  padding: 8px 12px 10px;
}

.stat-line {
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-all;
  padding: 2px 0;
}

.seg.path {
  color: var(--text);
}

.seg.pipe,
.seg.count,
.seg.plain {
  color: var(--text-dim);
}

.seg.add {
  color: var(--ok);
}

.seg.del {
  color: var(--danger);
}

.plain {
  margin: 0;
  font-family: var(--mono);
  font-size: 12px;
  white-space: pre-wrap;
  color: var(--text-dim);
}

.empty {
  padding: 12px 0;
  color: var(--text-faint);
  font-size: 13px;
}
</style>
