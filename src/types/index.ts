export interface ProjectGitSummary {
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
}

export interface ProjectRef {
  id: string;
  name: string;
  path: string;
  isWorktree: boolean;
  repoKey: string;
  branch: string | null;
  summary: ProjectGitSummary;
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
}

export interface ChangesPayload {
  files: ChangeFile[];
  ignored?: ChangeFile[];
  branch: string | null;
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
}

export interface GitSettings {
  pushDefault: string;
  pushTagsByDefault: boolean;
  allowForceWithLease: boolean;
  allowForce: boolean;
  fetchBeforePush: boolean;
}

export interface AppSettings {
  restoreSession: boolean;
  scanDepth: number;
  diffMode: string;
  externalEditor: string;
  recentWorkspaces: string[];
  openWorkspaces: string[];
  git: GitSettings;
  ai: AiSettings;
  /** repoKey → 收藏的分支全名（本地或远程） */
  favoriteBranches: Record<string, string[]>;
  /** repoKey → Branches 视图对比分支名 */
  compareBranches: Record<string, string[]>;
}

export type MainView = "changes" | "branches" | "files" | "reflog" | "overview" | "file-preview";

export interface OpenWorkspace extends WorkspaceScan {
  selectedProjectId: string | null;
  mainView: MainView;
  previewPath: string | null;
  previewTitle: string | null;
  previewContent: string | null;
}
