import { invoke } from "@tauri-apps/api/core";
import type {
  AppSettings,
  BlamePayload,
  Blueprint,
  BlueprintInstantiateMember,
  BlueprintInstantiateResult,
  BlueprintMemberPreview,
  BlueprintProjectInput,
  BranchInfo,
  ChangesPayload,
  BranchComparePayload,
  ChangeFileEntry,
  CheckoutRisk,
  CherryPickResult,
  CommitItem,
  ConflictAiContext,
  ConflictExplainResult,
  ConflictHunkSuggestion,
  ConflictStages,
  GitConfigSnapshot,
  GrepPayload,
  ProjectGitSummary,
  ProjectCommand,
  ProjectRef,
  PushOptions,
  RangeFilesPayload,
  RebaseConflictScan,
  RebaseResult,
  ReflogEntry,
  CommitStatsPayload,
  TaskLogChunk,
  TaskRunInfo,
  RemoteIdentity,
  RemoteInfo,
  RepoOpState,
  AddGitignoreResult,
  WatchRangeSummary,
  FileEntry,
  TreeNode,
  WorktreeFileFingerprint,
  WorktreeFileRead,
  WorktreeInfo,
  WorkspaceScan,
} from "../types";

export const api = {
  /** touch=false（启动恢复、重新扫描）不改变最近列表顺序与最后使用时间。 */
  scanWorkspace: (rootPath: string, scanDepth?: number, touch = true) =>
    invoke<WorkspaceScan>("scan_workspace", { rootPath, scanDepth, touch }),

  /** 在父目录下创建空 Workspace 根目录，返回绝对路径。 */
  createWorkspace: (parentDir: string, name: string) =>
    invoke<string>("create_workspace", { parentDir, name }),

  refreshProject: (path: string) => invoke<ProjectRef>("refresh_project", { path }),

  /** 列出 workspace 根下某相对路径的直接子项（无 git）；excludePaths 隐藏已挂载项目。 */
  listWorkspaceEntries: (
    rootPath: string,
    rel?: string | null,
    excludePaths?: string[],
  ) =>
    invoke<FileEntry[]>("list_workspace_entries", {
      rootPath,
      rel: rel ?? null,
      excludePaths: excludePaths ?? null,
    }),

  inspectRepo: (path: string) => invoke<ProjectRef>("inspect_repo", { path }),

  addWorktreeProject: (args: {
    workspaceRoot: string;
    sourcePath: string;
    folderName: string;
    branch?: string | null;
    branchIsRemote?: boolean;
    newBranch?: string | null;
    startPoint?: string | null;
  }) =>
    invoke<ProjectRef>("add_worktree_project", {
      workspaceRoot: args.workspaceRoot,
      sourcePath: args.sourcePath,
      folderName: args.folderName,
      branch: args.branch ?? null,
      branchIsRemote: args.branchIsRemote ?? false,
      newBranch: args.newBranch ?? null,
      startPoint: args.startPoint ?? null,
    }),

  linkProject: (path: string) => invoke<ProjectRef>("link_project", { path }),

  listWorktrees: (path: string) => invoke<WorktreeInfo[]>("list_worktrees", { path }),

  removeWorktree: (path: string, target: string, force = false) =>
    invoke<void>("remove_worktree", { path, target, force }),

  pruneWorktrees: (path: string) => invoke<string>("prune_worktrees", { path }),

  projectSummary: (path: string) => invoke<ProjectGitSummary>("project_summary", { path }),

  getChanges: (path: string, includeIgnored = false) =>
    invoke<ChangesPayload>("get_changes", { path, includeIgnored }),

  addToGitignore: (path: string, relPath: string, isDir: boolean) =>
    invoke<AddGitignoreResult>("add_to_gitignore", { path, relPath, isDir }),

  getDiff: (path: string, file: string, staged: boolean, ignoreWhitespace = false) =>
    invoke<string>("get_diff", { path, file, staged, ignoreWhitespace }),

  stageFiles: (path: string, files: string[]) => invoke<void>("stage_files", { path, files }),

  unstageFiles: (path: string, files: string[]) => invoke<void>("unstage_files", { path, files }),

  discardFiles: (path: string, files: string[]) => invoke<void>("discard_files", { path, files }),

  /** 从工作树删除文件或目录（已跟踪会 git rm）。 */
  deletePaths: (path: string, paths: string[]) =>
    invoke<void>("delete_paths", { path, paths }),

  headCommitMessage: (path: string, expectedHead: string, branch: string) =>
    invoke<string>("head_commit_message", { path, expectedHead, branch }),
  rewordHeadCommit: (path: string, expectedHead: string, branch: string, message: string) =>
    invoke<string>("reword_head_commit", { path, expectedHead, branch, message }),
  commit: (path: string, message: string, amend: boolean) =>
    invoke<string>("commit", { path, message, amend }),

  recentCommitMessages: (path: string, limit?: number) =>
    invoke<string[]>("recent_commit_messages", { path, limit: limit ?? 20 }),

  listBranches: (path: string) => invoke<BranchInfo[]>("list_branches", { path }),

  checkoutBranch: (path: string, name: string) =>
    invoke<void>("checkout_branch", { path, name }),

  /** 评估切换到目标分支是否会覆盖未提交改动。 */
  checkoutRisk: (path: string, name: string) =>
    invoke<CheckoutRisk>("checkout_risk", { path, name }),

  createBranch: (path: string, name: string, checkout: boolean, startPoint?: string | null) =>
    invoke<void>("create_branch", {
      path,
      name,
      checkout,
      startPoint: startPoint ?? null,
    }),

  renameBranch: (path: string, old: string, newName: string) =>
    invoke<void>("rename_branch", { path, old, new: newName }),

  deleteBranch: (path: string, name: string, force = false) =>
    invoke<void>("delete_branch", { path, name, force }),

  /** 删除远端真实分支，并同步清理对应的本地远程跟踪引用。 */
  deleteRemoteBranch: (path: string, remote: string, branch: string) =>
    invoke<void>("delete_remote_branch", { path, remote, branch }),

  fetch: (path: string) => invoke<string>("git_fetch", { path }),

  pull: (path: string) => invoke<string>("git_pull", { path }),

  push: (path: string, options?: PushOptions) =>
    invoke<string>("git_push", { path, options: options ?? null }),

  listRemotes: (path: string) => invoke<RemoteInfo[]>("list_remotes", { path }),

  resolveRemoteIdentity: (path: string) =>
    invoke<RemoteIdentity | null>("resolve_remote_identity", { path }),

  /** ls-remote 探测远程分支 tip；返回 branch → oid。 */
  probeBranchTips: (path: string, remote: string, branches: string[]) =>
    invoke<Record<string, string>>("probe_branch_tips", { path, remote, branches }),

  /** 拉取分支并汇总 tip 变更的作者与近期提交。 */
  summarizeWatchUpdate: (
    path: string,
    remote: string,
    branch: string,
    oldTip: string,
    newTip: string,
  ) =>
    invoke<WatchRangeSummary>("summarize_watch_update", {
      path,
      remote,
      branch,
      oldTip,
      newTip,
    }),

  normalizeRemoteKey: (url: string) => invoke<string>("normalize_remote_key", { url }),

  remoteAdd: (path: string, name: string, url: string) =>
    invoke<void>("remote_add", { path, name, url }),

  remoteSetUrl: (path: string, name: string, url: string) =>
    invoke<void>("remote_set_url", { path, name, url }),

  remoteRemove: (path: string, name: string) =>
    invoke<void>("remote_remove", { path, name }),

  setUpstream: (path: string, branch: string, upstream: string) =>
    invoke<void>("set_upstream", { path, branch, upstream }),

  /** 为指定本地分支配置跟踪远程（无需检出）。 */
  setBranchRemote: (
    path: string,
    branch: string,
    remote: string,
    mergeBranch?: string | null,
  ) =>
    invoke<void>("set_branch_remote", {
      path,
      branch,
      remote,
      mergeBranch: mergeBranch ?? null,
    }),

  /** Fast-forward local branch, or fetch a remote-tracking branch. */
  updateBranch: (path: string, name: string, isRemote: boolean, fromRef?: string | null) =>
    invoke<string>("update_branch", {
      path,
      name,
      isRemote,
      fromRef: fromRef ?? null,
    }),

  cherryPick: (path: string, hashes: string[]) =>
    invoke<CherryPickResult>("cherry_pick", { path, hashes }),

  startRebase: (path: string, upstream: string, onto?: string | null) =>
    invoke<RebaseResult>("start_rebase", {
      path,
      upstream,
      onto: onto ?? null,
    }),

  cherryPickAbort: (path: string) => invoke<string>("cherry_pick_abort", { path }),

  /** mode: soft | mixed | hard */
  resetTo: (path: string, commit: string, mode: "soft" | "mixed" | "hard") =>
    invoke<string>("reset_to", { path, commit, mode }),

  listReflog: (path: string, limit?: number, gitRef?: string | null) =>
    invoke<ReflogEntry[]>("list_reflog", {
      path,
      limit: limit ?? 100,
      gitRef: gitRef ?? null,
    }),

  /** days 为空表示全部历史；excludeGenerated 排除锁文件等生成文件。 */
  commitStats: (
    path: string,
    opts: { days: number | null; excludeGenerated: boolean; gitRef?: string | null },
  ) =>
    invoke<CommitStatsPayload>("commit_stats", {
      path,
      days: opts.days,
      gitRef: opts.gitRef ?? null,
      excludeGenerated: opts.excludeGenerated,
    }),

  listCommits: (
    path: string,
    limit?: number,
    gitRef?: string | null,
    extraRefs?: string[] | null,
    ensureHashes?: string[] | null,
    offset?: number,
  ) =>
    invoke<CommitItem[]>("list_commits", {
      path,
      limit,
      gitRef: gitRef ?? null,
      extraRefs: extraRefs ?? null,
      ensureHashes: ensureHashes ?? null,
      offset: offset ?? 0,
    }),

  compareRefs: (path: string, head: string, refs: string[]) =>
    invoke<BranchComparePayload>("compare_refs", { path, head, refs }),

  showCommit: (path: string, hash: string, includePatch = true) =>
    invoke<string>("show_commit", { path, hash, includePatch }),

  listCommitFiles: (path: string, hash: string, parentIndex?: number | null) =>
    invoke<ChangeFileEntry[]>("list_commit_files", {
      path,
      hash,
      parentIndex: parentIndex ?? null,
    }),

  getCommitFileDiff: (
    path: string,
    hash: string,
    file: string,
    parentIndex?: number | null,
    ignoreWhitespace = false,
  ) =>
    invoke<string>("get_commit_file_diff", {
      path,
      hash,
      file,
      parentIndex: parentIndex ?? null,
      ignoreWhitespace,
    }),

  listRangeFiles: (path: string, base: string, head: string) =>
    invoke<RangeFilesPayload>("list_range_files", { path, base, head }),

  listRangeCommits: (path: string, base: string, head: string) =>
    invoke<CommitItem[]>("list_range_commits", { path, base, head }),

  getRangeFileDiff: (
    path: string,
    base: string,
    head: string,
    file: string,
    ignoreWhitespace = false,
  ) =>
    invoke<string>("get_range_file_diff", {
      path,
      base,
      head,
      file,
      ignoreWhitespace,
    }),

  repoOpState: (path: string) => invoke<RepoOpState>("repo_op_state", { path }),

  scanOpConflicts: (path: string) =>
    invoke<RebaseConflictScan>("scan_op_conflicts", { path }),

  readConflictStages: (path: string, file: string) =>
    invoke<ConflictStages>("read_conflict_stages", { path, file }),

  markResolved: (path: string, files: string[]) =>
    invoke<void>("mark_resolved", { path, files }),

  continueOp: (path: string, message?: string | null) =>
    invoke<string>("continue_op", { path, message: message ?? null }),

  abortOp: (path: string) => invoke<string>("abort_op", { path }),

  skipRebase: (path: string) => invoke<string>("skip_rebase", { path }),

  checkoutConflictSide: (path: string, file: string, side: "ours" | "theirs") =>
    invoke<void>("checkout_conflict_side", { path, file, side }),

  stageHunk: (path: string, file: string, patch: string) =>
    invoke<void>("stage_hunk", { path, file, patch }),

  unstageHunk: (path: string, file: string, patch: string) =>
    invoke<void>("unstage_hunk", { path, file, patch }),

  listTree: (path: string, rel?: string) =>
    invoke<TreeNode[]>("list_tree", { path, rel: rel ?? null }),

  readFile: (path: string, rel: string) =>
    invoke<WorktreeFileRead>("read_file", { path, rel }),

  /** 仅探测工作区文件指纹，不读正文。 */
  statWorktreeFile: (path: string, rel: string) =>
    invoke<WorktreeFileFingerprint>("stat_worktree_file", { path, rel }),

  /**
   * 写入工作区文件；传入 expected 时按指纹条件写，冲突返回 FILE_STALE:…。
   * stage=true 时随后 git add（用于冲突解决）。
   */
  writeWorktreeFile: (
    path: string,
    rel: string,
    content: string,
    opts?: {
      stage?: boolean;
      expected?: WorktreeFileFingerprint | null;
    },
  ) =>
    invoke<WorktreeFileFingerprint>("write_worktree_file", {
      path,
      rel,
      content,
      stage: opts?.stage ?? false,
      expectedMtimeMs: opts?.expected?.mtimeMs ?? null,
      expectedSize: opts?.expected?.size ?? null,
    }),

  /** 已跟踪 + 未忽略未跟踪文件的相对路径列表。 */
  listProjectFiles: (path: string) => invoke<string[]>("list_project_files", { path }),

  /** 工作树正文搜索（git grep）。 */
  grepContent: (
    path: string,
    query: string,
    opts?: { caseSensitive?: boolean; useRegex?: boolean; maxHits?: number },
  ) =>
    invoke<GrepPayload>("grep_content", {
      path,
      query,
      caseSensitive: opts?.caseSensitive ?? null,
      useRegex: opts?.useRegex ?? null,
      maxHits: opts?.maxHits ?? null,
    }),

  blameFile: (path: string, rel: string) => invoke<BlamePayload>("blame_file", { path, rel }),

  /** 文件或行范围提交历史（整文件 `--follow`，选区 `-L`）。 */
  listFileHistory: (
    path: string,
    rel: string,
    opts?: { limit?: number; lineStart?: number; lineEnd?: number },
  ) =>
    invoke<CommitItem[]>("list_file_history", {
      path,
      rel,
      limit: opts?.limit ?? null,
      lineStart: opts?.lineStart ?? null,
      lineEnd: opts?.lineEnd ?? null,
    }),

  getSettings: () => invoke<AppSettings>("get_settings"),

  /** 返回合并后的设置：最近 / 已打开 / 固定 / 元数据等字段以后端磁盘为准。 */
  saveSettings: (settings: AppSettings) => invoke<AppSettings>("save_settings", { settings }),

  setOpenWorkspaces: (paths: string[]) =>
    invoke<AppSettings>("set_open_workspaces", { paths }),

  pinWorkspace: (path: string, pinned: boolean) =>
    invoke<AppSettings>("pin_workspace", { path, pinned }),

  forgetRecentWorkspace: (path: string) =>
    invoke<AppSettings>("forget_recent_workspace", { path }),

  recordWorkspaceUsed: (path: string, name: string, projectNames: string[]) =>
    invoke<AppSettings>("record_workspace_used", { path, name, projectNames }),

  /** 为缺元数据的最近工作区做轻量扫描（只找仓库名）；返回合并后的设置与失败路径。 */
  backfillWorkspaceMeta: (paths: string[]) =>
    invoke<{ settings: AppSettings; failed: string[] }>("backfill_workspace_meta", { paths }),

  /** 批量检查目录是否存在，结果与入参同序。 */
  checkPathsExist: (paths: string[]) => invoke<boolean[]>("check_paths_exist", { paths }),

  /** 读取 ~/.gitconfig 的身份与目录 includeIf。repoPath 用来询问当前仓库的生效身份。 */
  gitConfigSnapshot: (repoPath?: string | null) =>
    invoke<GitConfigSnapshot>("git_config_snapshot", { repoPath: repoPath ?? null }),

  /** 把姓名和邮箱写入 ~/.gitconfig 自身。 */
  gitConfigSetEntry: (name: string, email: string) =>
    invoke<void>("git_config_set_entry", { name, email }),

  /**
   * 写入或更新一条目录 includeIf，并写目标文件自己的姓名和邮箱。
   * previousCondition 是改条件前文件里的那条。
   */
  gitConfigUpsertInclude: (args: {
    condition: string;
    filePath: string;
    name: string;
    email: string;
    previousCondition?: string | null;
  }) =>
    invoke<void>("git_config_upsert_include", {
      condition: args.condition,
      filePath: args.filePath,
      name: args.name,
      email: args.email,
      previousCondition: args.previousCondition ?? null,
    }),

  /** 从 ~/.gitconfig 去掉一条 includeIf，不删除被引用的文件。 */
  gitConfigRemoveInclude: (condition: string) =>
    invoke<void>("git_config_remove_include", { condition }),

  /** 写入入口文件里的一条普通配置。previousKey 是改键名之前的那条。 */
  gitConfigSetKey: (args: { key: string; value: string; previousKey?: string | null }) =>
    invoke<void>("git_config_set_key", {
      key: args.key,
      value: args.value,
      previousKey: args.previousKey ?? null,
    }),

  /** 从 ~/.gitconfig 去掉一条普通配置。 */
  gitConfigUnsetKey: (key: string) => invoke<void>("git_config_unset_key", { key }),

  listBlueprints: () => invoke<Blueprint[]>("list_blueprints"),

  getBlueprint: (id: string) => invoke<Blueprint>("get_blueprint", { id }),

  upsertBlueprint: (blueprint: Blueprint) =>
    invoke<Blueprint>("upsert_blueprint", { blueprint }),

  deleteBlueprint: (id: string) => invoke<void>("delete_blueprint", { id }),

  listProjectCommands: (repoKey: string) =>
    invoke<ProjectCommand[]>("list_project_commands", { repoKey }),

  saveProjectCommands: (repoKey: string, commands: ProjectCommand[]) =>
    invoke<ProjectCommand[]>("save_project_commands", { repoKey, commands }),

  runProjectCommand: (repoKey: string, projectPath: string, commandId: string) =>
    invoke<TaskRunInfo>("run_project_command", { repoKey, projectPath, commandId }),

  stopTask: (runId: string) => invoke<void>("stop_task", { runId }),

  getTaskLog: (runId: string, sinceSeq?: number) =>
    invoke<TaskLogChunk>("get_task_log", { runId, sinceSeq: sinceSeq ?? null }),

  listTasks: () => invoke<TaskRunInfo[]>("list_tasks"),

  saveWorkspaceBlueprint: (name: string, projects: BlueprintProjectInput[]) =>
    invoke<Blueprint>("save_workspace_blueprint", { name, projects }),

  previewBlueprintInstantiate: (blueprintId: string, workspaceRoot: string) =>
    invoke<BlueprintMemberPreview[]>("preview_blueprint_instantiate", {
      blueprintId,
      workspaceRoot,
    }),

  instantiateBlueprint: (workspaceRoot: string, members: BlueprintInstantiateMember[]) =>
    invoke<BlueprintInstantiateResult>("instantiate_blueprint", {
      workspaceRoot,
      members,
    }),

  generateCommitMessage: (
    path: string,
    opts?: { language?: string | null; verbosity?: string | null },
  ) =>
    invoke<string>("generate_commit_message", {
      path,
      language: opts?.language ?? null,
      verbosity: opts?.verbosity ?? null,
    }),

  testAiConnection: () => invoke<string>("test_ai_connection"),

  explainConflict: (
    ctx: ConflictAiContext,
    currentLabel: string,
    baselineLabel: string,
    currentExcerpt: string,
    baselineExcerpt: string,
  ) =>
    invoke<ConflictExplainResult>("explain_conflict", {
      ctx,
      currentLabel,
      baselineLabel,
      currentExcerpt,
      baselineExcerpt,
    }),

  suggestConflictHunk: (
    ctx: ConflictAiContext,
    currentLabel: string,
    baselineLabel: string,
    currentHunk: string,
    baselineHunk: string,
  ) =>
    invoke<ConflictHunkSuggestion>("suggest_conflict_hunk", {
      ctx,
      currentLabel,
      baselineLabel,
      currentHunk,
      baselineHunk,
    }),

  draftConflictHunk: (
    ctx: ConflictAiContext,
    currentLabel: string,
    baselineLabel: string,
    currentHunk: string,
    baselineHunk: string,
  ) =>
    invoke<string>("draft_conflict_hunk", {
      ctx,
      currentLabel,
      baselineLabel,
      currentHunk,
      baselineHunk,
    }),
};
