export interface ProjectGitSummary {
  error?: string | null;
  checkedAt?: number | null;
  dirty: boolean;
  stagedCount: number;
  unstagedCount: number;
  conflicted: boolean;
  ahead: number;
  behind: number;
  /** e.g. origin/main */
  upstream: string | null;
  /** e.g. origin */
  remoteShort: string | null;
  /** `none` | `rebase` | `merge` | `cherry-pick` */
  op?: string;
  /** HEAD 提交 hash；空仓库为 null。切换分支、提交、reset 都会改变它。 */
  head?: string | null;
}

/** 切换分支前的工作区风险评估。 */
export interface CheckoutRisk {
  dirty: boolean;
  /** 会被目标分支覆盖、有丢失风险的路径。 */
  overwriteFiles: string[];
  /** 目标本地分支已在另一 worktree 检出时的路径。 */
  occupiedPath?: string | null;
}

export interface ProjectRef {
  id: string;
  name: string;
  path: string;
  isWorktree: boolean;
  repoKey: string;
  branch: string | null;
  summary: ProjectGitSummary;
  /** 规范化远程 URL，跨 clone / worktree 对齐同一远程。 */
  remoteKey?: string | null;
  /** 远程短名，如 org/repo。 */
  remoteLabel?: string | null;
}

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
}

export interface WorkspaceScan {
  id: string;
  name: string;
  rootPath: string;
  kind: "workspace" | "single-project" | string;
  isGitRoot: boolean;
  projects: ProjectRef[];
  workspaceFiles: FileEntry[];
}

export interface ChangeFile {
  path: string;
  status: string;
  staged: boolean;
  /** True when the entry is a directory (e.g. ignored `config/`). */
  isDir?: boolean;
  /** Unmerged / conflict path from porcelain. */
  conflicted?: boolean;
  /** Rename/copy source path when status is R/C. */
  oldPath?: string;
}

export interface ChangesPayload {
  files: ChangeFile[];
  ignored?: ChangeFile[];
  branch: string | null;
}

/** ChangeBrowser 数据源。
 * 仅覆盖：工作区、冲突、单 commit、range。
 * 文件/选区历史在 Files 内嵌浏览，不作为 ChangeSource。
 */
export type ChangeSource =
  | { kind: "workingTree" }
  | { kind: "commit"; hash: string; parentIndex?: number }
  | { kind: "range"; base: string; head: string }
  | {
      kind: "conflict";
      op: "rebase" | "merge" | "cherry-pick";
      stepLabel?: string;
      onto?: string;
      headName?: string;
      currentHash?: string;
      currentSubject?: string;
      /** `none` | `conflict` | `edit` | `message` | `paused` */
      stopReason?: string;
    };

/** 由 source 推导，驱动头栏按钮与快捷键是否可用。 */
export interface ChangeCapabilities {
  canStage: boolean;
  canDiscard: boolean;
  canCommit: boolean;
  canMarkResolved: boolean;
  canContinueOp: boolean;
  canAbortOp: boolean;
  canSkipOp: boolean;
  /** Reword / squash message stop — continue needs a message. */
  canEditOpMessage: boolean;
  canToggleDiffMode: boolean;
  canOpenEditor: boolean;
  canCopyPath: boolean;
  fileNav: boolean;
  hunkNav: boolean;
}

export type ChangeFileSection =
  | "conflicts"
  | "resolved"
  | "staged"
  | "unstaged"
  | "untracked"
  | "ignored"
  | "changed";

/** 统一文件条目（workingTree / commit / range / conflict）。 */
export interface ChangeFileEntry {
  path: string;
  status: string;
  oldPath?: string;
  section?: ChangeFileSection;
  staged?: boolean;
  isDir?: boolean;
  conflicted?: boolean;
}

export interface ChangeSessionMeta {
  title: string;
  subtitle?: string;
  commitCount?: number;
  conflictCount?: number;
}

export type ChangeBrowserMode = "embedded" | "focus";

export interface ChangeSession {
  source: ChangeSource;
  meta: ChangeSessionMeta;
  files: ChangeFileEntry[];
  /** 每次重新加载工作区/变更列表时递增，驱动 diff 等派生数据刷新。 */
  revision: number;
  selectedPath: string | null;
  /** workingTree 下区分同路径 staged/unstaged。 */
  selectedStaged: boolean | null;
  pathFilter: string;
  /** 忽略空白的 diff。 */
  ignoreWhitespace: boolean;
  /** Range 侧栏 commits（旧→新）。 */
  rangeCommits: CommitItem[];
  /** 相邻 commit 播放队列。 */
  commitQueue: CommitItem[];
  commitQueueIndex: number;
  /** 从 range 下钻到 commit 前的快照，用于返回。 */
  returnToRange: {
    base: string;
    head: string;
    title: string;
    files: ChangeFileEntry[];
    meta: ChangeSessionMeta;
    rangeCommits: CommitItem[];
  } | null;
}

export interface RepoOpState {
  /** `none` | `rebase` | `merge` | `cherry-pick` */
  op: string;
  stepLabel: string | null;
  conflictedFiles: string[];
  onto?: string | null;
  headName?: string | null;
  currentHash?: string | null;
  currentSubject?: string | null;
  /** `none` | `conflict` | `edit` | `message` | `paused` */
  stopReason?: string | null;
}

export interface RebaseTodoItem {
  hash: string;
  subject: string;
  files: string[];
  current: boolean;
}

export interface RebaseConflictScan {
  commits: RebaseTodoItem[];
}

/** 冲突概览弹层（变基/合并暂停，非报错）。 */
export interface ConflictOverviewState {
  projectPath: string;
  op: "rebase" | "merge" | "cherry-pick";
  stepLabel?: string;
  onto?: string;
  headName?: string;
  currentHash?: string;
  currentSubject?: string;
  conflictedFiles: string[];
  /** 按提交分组的冲突文件；当前停住的标 current。 */
  commits?: RebaseTodoItem[];
}

export interface RebaseResult {
  /** `ok` | `conflict` */
  status: string;
  message: string;
  conflict: boolean;
}

export interface ConflictStages {
  base: string | null;
  ours: string | null;
  theirs: string | null;
}

export interface RangeFilesPayload {
  files: ChangeFileEntry[];
  commitCount: number;
}

export interface AddGitignoreResult {
  pattern: string;
  alreadyExisted: boolean;
}

export interface BranchInfo {
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
  upstream: string | null;
  /** 相对 upstream 待推送提交数；无 upstream 时为 0。 */
  ahead: number;
  /** 相对 upstream 待拉取提交数；无 upstream 时为 0。 */
  behind: number;
  /** 该本地分支被哪棵 worktree 检出。 */
  checkedOutPath?: string | null;
}

/** `git worktree list` 中的一棵工作树。 */
export interface WorktreeInfo {
  path: string;
  head: string;
  branch?: string | null;
  isMain: boolean;
  isCurrent: boolean;
  locked: boolean;
  lockReason?: string | null;
  prunable: boolean;
}

export interface RemoteInfo {
  name: string;
  fetchUrl: string;
  pushUrl: string | null;
}

export interface PushOptions {
  remote?: string | null;
  refspec?: string | null;
  setUpstream?: boolean;
  tags?: boolean;
  forceWithLease?: boolean;
  force?: boolean;
}

export interface CommitItem {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  relativeTime: string;
  /** Full parent hashes; empty for root commits. */
  parents: string[];
}

/** 提交统计：某天的汇总（作者时区，仅含有提交的日期）。 */
export interface DailyStat {
  /** YYYY-MM-DD */
  date: string;
  commits: number;
  additions: number;
  deletions: number;
}

export interface ContributorStat {
  name: string;
  email: string;
  commits: number;
  additions: number;
  deletions: number;
}

export interface CommitStat {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string;
  additions: number;
  deletions: number;
}

export interface CommitStatsPayload {
  totalCommits: number;
  additions: number;
  deletions: number;
  daily: DailyStat[];
  contributors: ContributorStat[];
  /** 逐提交明细，从新到旧，仅最近一部分（上限见后端 RECENT_COMMITS）。 */
  recentCommits: CommitStat[];
  /** 提交数触达统计上限，结果只覆盖最近一部分。 */
  truncated: boolean;
}

/** 一条 git reflog 记录。 */
export interface ReflogEntry {
  hash: string;
  shortHash: string;
  /** e.g. HEAD@{3} */
  selector: string;
  index: number;
  /** e.g. commit: … / reset: moving to … */
  action: string;
  relativeTime: string;
  subject: string;
}

/** 当前查看分支相对某条对比分支的位置。 */
export interface CompareRefInfo {
  name: string;
  tip: string;
  ahead: number;
  behind: number;
  /** 两分支最近共同祖先；无法解析时缺省。 */
  mergeBase?: string | null;
  /** 仅在当前分支上的提交（相对本对比分支，有上限）。 */
  aheadHashes?: string[];
  /** 仅在对比分支上的提交（相对当前分支，有上限）。 */
  behindHashes?: string[];
}

export interface BranchComparePayload {
  headTip: string;
  refs: CompareRefInfo[];
}

export interface CherryPickResult {
  /** `ok` | `noop` | `conflict` */
  status: string;
  message: string;
  applied: number;
  skipped: number;
  conflict: boolean;
}

export interface TreeNode {
  name: string;
  path: string;
  isDir: boolean;
  gitStatus: string | null;
  children?: TreeNode[] | null;
}

/** 工作区文件指纹（mtime 毫秒 + size），用于条件写与外部变更检测。 */
export interface WorktreeFileFingerprint {
  mtimeMs: number;
  size: number;
}

/** `read_file` 结果：正文 + 指纹；truncated 表示已达大小上限。 */
export interface WorktreeFileRead {
  content: string;
  mtimeMs: number;
  size: number;
  truncated: boolean;
}

/** 一次正文搜索命中。 */
export interface GrepHit {
  path: string;
  line: number;
  text: string;
}

/** `git grep` 结果。 */
export interface GrepPayload {
  hits: GrepHit[];
  truncated: boolean;
  query: string;
}

export interface BlameCommitInfo {
  author: string;
  time: string;
  summary: string;
  shortCommit: string;
}

export interface BlameRange {
  start: number;
  end: number;
  commit: string;
}

/** Compact blame: commit metadata once + inclusive line ranges. */
export interface BlamePayload {
  commits: Record<string, BlameCommitInfo>;
  ranges: BlameRange[];
}

export interface AiSettings {
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  format: string;
  customTemplate: string;
  language: string;
  verbosity: string;
  maxDiffChars: number;
  /** AI 请求超时（秒），默认 60。 */
  timeoutSecs: number;
  /** 是否允许 AI 辅助冲突说明/建议。 */
  assistConflicts: boolean;
}

/** AI 冲突辅助的操作上下文。 */
export interface ConflictAiContext {
  op: string;
  direction: string;
  stepLabel?: string | null;
  currentCommit?: string | null;
  file: string;
}

export interface ConflictExplainResult {
  currentSide: string;
  baselineSide: string;
  focusPoints: string[];
}

export interface ConflictHunkSuggestion {
  /** `take_current` | `take_baseline` | `take_both` | `manual` */
  action: string;
  reason: string;
}

export interface GitSettings {
  pushDefault: string;
  pushTagsByDefault: boolean;
  allowForceWithLease: boolean;
  allowForce: boolean;
  fetchBeforePush: boolean;
}

/** `~/.gitconfig` 与它的目录 includeIf。不写入应用设置。 */
export interface GitConfigSnapshot {
  entryPath: string;
  entryExists: boolean;
  name: string;
  email: string;
  includes: GitIncludeRule[];
  /** 入口文件里除身份和 include 以外的键。 */
  entries: GitConfigEntry[];
  /** 入口里本页不编辑的 include / 非目录 includeIf 数量。 */
  unmanagedIncludeCount: number;
  effective: GitEffectiveIdentity | null;
  localOverride: GitLocalIdentity | null;
}

/** 入口文件中的一条普通配置。 */
export interface GitConfigEntry {
  key: string;
  value: string;
}

/** 入口文件中的一条 `gitdir` / `gitdir/i` 引用。 */
export interface GitIncludeRule {
  condition: string;
  configPath: string;
  resolvedPath: string;
  exists: boolean;
  name: string;
  email: string;
  /** 被引用文件自身还有 include，本页不展开。 */
  nestedIncludesIgnored: boolean;
}

/** 当前仓库经 Git 解析后的生效身份。 */
export interface GitEffectiveIdentity {
  name: string;
  email: string;
  nameOrigin: string;
  emailOrigin: string;
}

/** 仓库本地 config 中会盖过全局的身份。 */
export interface GitLocalIdentity {
  name: string | null;
  email: string | null;
}

export type ThemePreference = "light" | "dark" | "system";
export type ColorSchemePreference = "sky" | "vermilion" | "bamboo";
export type UiFontPreference = "source-sans" | "jetbrains-mono" | "system";
export type UiFontSize = 12 | 13 | 14 | 15 | 16;

/** 外观：主题 / 强调色 / UI 字体 / 字号。 */
export interface AppearanceSettings {
  theme: ThemePreference;
  colorScheme: ColorSchemePreference;
  uiFont: UiFontPreference;
  fontSize: UiFontSize;
}

export interface AppSettings {
  restoreSession: boolean;
  scanDepth: number;
  diffMode: string;
  externalEditor: string;
  recentWorkspaces: string[];
  openWorkspaces: string[];
  /** 新建 Workspace 的默认父目录（支持 ~） */
  defaultWorkspaceParent: string;
  /** 最近一次新建时使用的父目录，优先于默认值预填 */
  lastWorkspaceParent: string;
  git: GitSettings;
  ai: AiSettings;
  appearance: AppearanceSettings;
  /** repoKey → 收藏的分支全名（本地或远程） */
  favoriteBranches: Record<string, string[]>;
  /** repoKey → Branches 视图对比分支名 */
  compareBranches: Record<string, string[]>;
  /** 按远程仓库订阅的开发基线（与 workspace 无关） */
  watchedBaselines: BranchWatch[];
  /** `remoteKey::branch` → 上次探测 tip */
  watchTips: Record<string, string>;
  /** 基线 tip 变更通知 */
  watchEvents: WatchEvent[];
  /** rootPath → 最近一次打开时的元数据 */
  workspaceMeta: Record<string, WorkspaceMeta>;
  /** 固定在切换面板顶部的工作区 rootPath */
  pinnedWorkspaces: string[];
}

/** 工作区最近一次扫描时的轻量快照。 */
export interface WorkspaceMeta {
  name: string;
  /** 毫秒时间戳 */
  lastOpenedAt: number;
  projectCount: number;
  projectNames: string[];
}

/** 会话期内的操作失败（不落盘）。 */
export interface OpError {
  id: string;
  at: number;
  title: string;
  message: string;
  detail?: string;
  projectPath?: string;
  projectName?: string;
  read: boolean;
}

export interface RecordOpErrorInput {
  title?: string;
  message: string;
  detail?: string;
  projectPath?: string;
  projectName?: string;
}

/** 订阅某远程的基线分支（main / develop 等）。 */
export interface BranchWatch {
  remoteKey: string;
  remoteName: string;
  branch: string;
  label: string;
  createdAt: number;
}

/** 基线变更区间内的单条提交摘要。 */
export interface WatchCommitSummary {
  hash: string;
  author: string;
  subject: string;
}

/** tip 变更区间摘要。 */
export interface WatchRangeSummary {
  commitCount: number;
  authors: string[];
  commits: WatchCommitSummary[];
}

/** 基线远程 tip 变更事件。 */
export interface WatchEvent {
  id: string;
  remoteKey: string;
  label: string;
  branch: string;
  oldTip: string;
  newTip: string;
  detectedAt: number;
  read: boolean;
  /** old..new 提交数 */
  commitCount?: number;
  /** 区间内提交作者（去重） */
  authors?: string[];
  /** 近期提交摘要 */
  commits?: WatchCommitSummary[];
}

export interface RemoteIdentity {
  remoteKey: string;
  remoteName: string;
  label: string;
  fetchUrl: string;
}

export type MainView =
  | "project-overview"
  | "changes"
  | "branches"
  | "files"
  | "commands"
  | "reflog"
  | "stats"
  | "overview"
  | "file-preview"
  | "blueprints";

export interface OpenWorkspace extends WorkspaceScan {
  selectedProjectId: string | null;
  mainView: MainView;
  previewPath: string | null;
  previewTitle: string | null;
  previewContent: string | null;
}

/** 可复用的多仓 Workspace 模板。 */
export interface Blueprint {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  members: BlueprintMember[];
}

export interface BlueprintMember {
  id: string;
  name: string;
  repoKey: string;
  sourcePath: string;
  defaultFolderName: string;
  /** 保留字段；创建流程固定用源分支作起点并跟踪，不再暴露策略选项。 */
  branchPolicy: string;
  defaultBranch: string | null;
  createNewBranch: boolean;
}

export interface BlueprintProjectInput {
  name: string;
  path: string;
  repoKey: string;
  branch: string | null;
}

export interface BlueprintMemberPreview {
  memberId: string;
  name: string;
  folderName: string;
  sourcePath: string;
  sourceOk: boolean;
  sourceError: string | null;
  folderExists: boolean;
  suggestedBranch: string | null;
  branchPolicy: string;
}

export interface BlueprintInstantiateMember {
  sourcePath: string;
  folderName: string;
  branch?: string | null;
  branchIsRemote?: boolean;
  newBranch?: string | null;
  startPoint?: string | null;
  skip?: boolean;
}

export interface BlueprintInstantiateResult {
  workspaceRoot: string;
  created: ProjectRef[];
  errors: { folderName: string; message: string }[];
}

/** 项目自定义命令（repo 级配置，同仓库所有 worktree 共享）。 */
export interface ProjectCommand {
  id: string;
  name: string;
  command: string;
  /** 相对 worktree 根目录；缺省为根目录。 */
  cwd?: string | null;
  confirm: boolean;
}

export type TaskStatus = "running" | "success" | "failed" | "stopped";

export interface TaskRunInfo {
  runId: string;
  projectPath: string;
  commandId: string;
  commandName: string;
  command: string;
  cwd: string;
  status: TaskStatus;
  exitCode?: number;
  error?: string;
  startedAt: number;
  finishedAt?: number;
}

export interface TaskLogLine {
  seq: number;
  stream: "out" | "err" | "sys";
  text: string;
}

export interface TaskLogChunk {
  run: TaskRunInfo;
  lines: TaskLogLine[];
  firstSeq: number;
}

export interface TaskOutputEvent {
  runId: string;
  lines: TaskLogLine[];
}
