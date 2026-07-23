import { invoke } from "@tauri-apps/api/core";
import type {
  AppSettings,
  BlamePayload,
  BranchInfo,
  ChangesPayload,
  BranchComparePayload,
  CherryPickResult,
  CommitItem,
  ProjectGitSummary,
  ProjectRef,
  PushOptions,
  ReflogEntry,
  RemoteInfo,
  AddGitignoreResult,
  TreeNode,
  WorkspaceScan,
} from "../types";

export const api = {
  scanWorkspace: (rootPath: string, scanDepth?: number) =>
    invoke<WorkspaceScan>("scan_workspace", { rootPath, scanDepth }),

  refreshProject: (path: string) => invoke<ProjectRef>("refresh_project", { path }),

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

  projectSummary: (path: string) => invoke<ProjectGitSummary>("project_summary", { path }),

  getChanges: (path: string, includeIgnored = false) =>
    invoke<ChangesPayload>("get_changes", { path, includeIgnored }),

  addToGitignore: (path: string, relPath: string, isDir: boolean) =>
    invoke<AddGitignoreResult>("add_to_gitignore", { path, relPath, isDir }),

  getDiff: (path: string, file: string, staged: boolean) =>
    invoke<string>("get_diff", { path, file, staged }),

  stageFiles: (path: string, files: string[]) => invoke<void>("stage_files", { path, files }),

  unstageFiles: (path: string, files: string[]) => invoke<void>("unstage_files", { path, files }),

  discardFiles: (path: string, files: string[]) => invoke<void>("discard_files", { path, files }),

  commit: (path: string, message: string, amend: boolean) =>
    invoke<string>("commit", { path, message, amend }),

  recentCommitMessages: (path: string, limit?: number) =>
    invoke<string[]>("recent_commit_messages", { path, limit: limit ?? 20 }),

  listBranches: (path: string) => invoke<BranchInfo[]>("list_branches", { path }),

  checkoutBranch: (path: string, name: string) =>
    invoke<void>("checkout_branch", { path, name }),

  createBranch: (path: string, name: string, checkout: boolean, startPoint?: string | null) =>
    invoke<void>("create_branch", {
      path,
      name,
      checkout,
      startPoint: startPoint ?? null,
    }),

  renameBranch: (path: string, old: string, newName: string) =>
    invoke<void>("rename_branch", { path, old, new: newName }),

  fetch: (path: string) => invoke<string>("git_fetch", { path }),

  pull: (path: string) => invoke<string>("git_pull", { path }),

  push: (path: string, options?: PushOptions) =>
    invoke<string>("git_push", { path, options: options ?? null }),

  listRemotes: (path: string) => invoke<RemoteInfo[]>("list_remotes", { path }),

  remoteAdd: (path: string, name: string, url: string) =>
    invoke<void>("remote_add", { path, name, url }),

  remoteSetUrl: (path: string, name: string, url: string) =>
    invoke<void>("remote_set_url", { path, name, url }),

  remoteRemove: (path: string, name: string) =>
    invoke<void>("remote_remove", { path, name }),

  setUpstream: (path: string, branch: string, upstream: string) =>
    invoke<void>("set_upstream", { path, branch, upstream }),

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

  listCommits: (
    path: string,
    limit?: number,
    gitRef?: string | null,
    extraRefs?: string[] | null,
  ) =>
    invoke<CommitItem[]>("list_commits", {
      path,
      limit,
      gitRef: gitRef ?? null,
      extraRefs: extraRefs ?? null,
    }),

  compareRefs: (path: string, head: string, refs: string[]) =>
    invoke<BranchComparePayload>("compare_refs", { path, head, refs }),

  showCommit: (path: string, hash: string, includePatch = true) =>
    invoke<string>("show_commit", { path, hash, includePatch }),

  listTree: (path: string, rel?: string) =>
    invoke<TreeNode[]>("list_tree", { path, rel: rel ?? null }),

  readFile: (path: string, rel: string) => invoke<string>("read_file", { path, rel }),

  blameFile: (path: string, rel: string) => invoke<BlamePayload>("blame_file", { path, rel }),

  getSettings: () => invoke<AppSettings>("get_settings"),

  saveSettings: (settings: AppSettings) => invoke<void>("save_settings", { settings }),

  setOpenWorkspaces: (paths: string[]) =>
    invoke<AppSettings>("set_open_workspaces", { paths }),

  generateCommitMessage: (path: string) =>
    invoke<string>("generate_commit_message", { path }),

  testAiConnection: () => invoke<string>("test_ai_connection"),
};
