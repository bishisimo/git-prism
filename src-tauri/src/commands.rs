use crate::ai;
use crate::blueprints;
use crate::commit_stats::{self, CommitStatsPayload};
use crate::git_config::{self, GitConfigSnapshot};
use crate::git_ops;
use crate::models::{
    AddGitignoreResult, AppSettings, BlamePayload, Blueprint, BlueprintInstantiateMember,
    BlueprintInstantiateResult, BlueprintMemberPreview, BlueprintProjectInput, BranchComparePayload,
    BranchInfo, ChangeFileEntry, ChangesPayload, CherryPickResult, CommitItem, ConflictExplainResult,
    ConflictHunkSuggestion, ConflictStages, FileEntry, GrepPayload, ProjectGitSummary,
    ProjectRef, PushOptions, RangeFilesPayload, RebaseConflictScan, RebaseResult, ReflogEntry,
    RemoteIdentity,
    RemoteInfo, RepoOpState, TreeNode, WatchRangeSummary, WorktreeFileFingerprint,
    WorktreeFileRead, WorktreeInfo, WorkspaceScan,
};
use crate::settings;
use crate::workspace;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

// Focus refreshes run Git subprocesses and filesystem reads. Keep this blocking
// work off both the window event loop and the async runtime worker threads.
async fn run_refresh_query<T: Send + 'static>(
    query: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(query)
        .await
        .map_err(|error| format!("Refresh query task failed: {error}"))?
}

fn path_buf(path: &str) -> PathBuf {
    PathBuf::from(path)
}

#[tauri::command]
/// `touch` 为 false（启动恢复、重新扫描）时不改变最近列表顺序和最后使用时间。
pub fn scan_workspace(
    root_path: String,
    scan_depth: Option<u32>,
    touch: Option<bool>,
) -> Result<WorkspaceScan, String> {
    let depth = scan_depth.unwrap_or_else(|| {
        settings::load_settings()
            .map(|s| s.scan_depth)
            .unwrap_or(1)
    });
    let scan = workspace::scan_workspace(&path_buf(&root_path), depth).map_err(String::from)?;
    let _ = settings::remember_workspace(&scan, touch.unwrap_or(true));
    Ok(scan)
}

/// 在父目录下创建空 Workspace 根目录，并记住父目录供下次新建使用。
#[tauri::command]
pub fn create_workspace(parent_dir: String, name: String) -> Result<String, String> {
    let root = workspace::create_workspace(&path_buf(&parent_dir), &name).map_err(String::from)?;
    let parent = root
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| {
            workspace::expand_user_path(&parent_dir)
                .to_string_lossy()
                .to_string()
        });
    let _ = settings::remember_workspace_parent(&parent);
    Ok(root.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn refresh_project(path: String) -> Result<ProjectRef, String> {
    run_refresh_query(move || workspace::refresh_project(&path_buf(&path)).map_err(String::from))
    .await
}

/// 列出 workspace 根下某相对路径的直接子项（无 git）；`exclude_paths` 用于隐藏已挂载项目目录。
#[tauri::command]
pub async fn list_workspace_entries(
    root_path: String,
    rel: Option<String>,
    exclude_paths: Option<Vec<String>>,
) -> Result<Vec<FileEntry>, String> {
    run_refresh_query(move || {
        let exclude: HashSet<PathBuf> = exclude_paths
            .unwrap_or_default()
            .into_iter()
            .map(PathBuf::from)
            .collect();
        workspace::list_workspace_entries(
            &path_buf(&root_path),
            rel.as_deref().unwrap_or(""),
            &exclude,
        )
        .map_err(String::from)
    })
    .await
}

#[tauri::command]
pub fn inspect_repo(path: String) -> Result<ProjectRef, String> {
    workspace::inspect_repo(&path_buf(&path)).map_err(String::from)
}

#[tauri::command]
pub fn add_worktree_project(
    workspace_root: String,
    source_path: String,
    folder_name: String,
    branch: Option<String>,
    branch_is_remote: Option<bool>,
    new_branch: Option<String>,
    start_point: Option<String>,
) -> Result<ProjectRef, String> {
    workspace::add_worktree_project(
        &path_buf(&workspace_root),
        &path_buf(&source_path),
        &folder_name,
        branch.as_deref(),
        branch_is_remote.unwrap_or(false),
        new_branch.as_deref(),
        start_point.as_deref(),
    )
    .map_err(String::from)
}

#[tauri::command]
pub fn link_project(path: String) -> Result<ProjectRef, String> {
    workspace::link_project(&path_buf(&path)).map_err(String::from)
}

#[tauri::command]
pub fn list_worktrees(path: String) -> Result<Vec<WorktreeInfo>, String> {
    git_ops::list_worktrees(&path_buf(&path)).map_err(String::from)
}

#[tauri::command]
pub fn remove_worktree(path: String, target: String, force: Option<bool>) -> Result<(), String> {
    git_ops::remove_worktree(&path_buf(&path), &target, force.unwrap_or(false)).map_err(String::from)
}

#[tauri::command]
pub fn prune_worktrees(path: String) -> Result<String, String> {
    git_ops::prune_worktrees(&path_buf(&path)).map_err(String::from)
}

#[tauri::command]
pub async fn project_summary(path: String) -> Result<ProjectGitSummary, String> {
    run_refresh_query(move || workspace::summarize_git(&path_buf(&path)).map_err(String::from)).await
}

#[tauri::command]
pub async fn get_changes(path: String, include_ignored: Option<bool>) -> Result<ChangesPayload, String> {
    run_refresh_query(move || {
        git_ops::get_changes(&path_buf(&path), include_ignored.unwrap_or(false)).map_err(String::from)
    })
    .await
}

#[tauri::command]
pub fn add_to_gitignore(
    path: String,
    rel_path: String,
    is_dir: bool,
) -> Result<AddGitignoreResult, String> {
    git_ops::add_to_gitignore(&path_buf(&path), &rel_path, is_dir).map_err(String::from)
}

#[tauri::command]
pub async fn get_diff(
    path: String,
    file: String,
    staged: bool,
    ignore_whitespace: Option<bool>,
) -> Result<String, String> {
    run_refresh_query(move || {
        git_ops::get_diff(
            &path_buf(&path),
            &file,
            staged,
            ignore_whitespace.unwrap_or(false),
        )
        .map_err(String::from)
    })
    .await
}

#[tauri::command]
pub fn stage_files(path: String, files: Vec<String>) -> Result<(), String> {
    git_ops::stage_files(&path_buf(&path), &files).map_err(String::from)
}

#[tauri::command]
pub fn unstage_files(path: String, files: Vec<String>) -> Result<(), String> {
    git_ops::unstage_files(&path_buf(&path), &files).map_err(String::from)
}

#[tauri::command]
pub fn discard_files(path: String, files: Vec<String>) -> Result<(), String> {
    git_ops::discard_files(&path_buf(&path), &files).map_err(String::from)
}

#[tauri::command]
pub fn delete_paths(path: String, paths: Vec<String>) -> Result<(), String> {
    git_ops::delete_paths(&path_buf(&path), &paths).map_err(String::from)
}

#[tauri::command]
pub async fn commit(path: String, message: String, amend: bool) -> Result<String, String> {
    tokio::task::spawn_blocking(move || git_ops::commit(&path_buf(&path), &message, amend))
        .await
        .map_err(|e| format!("commit 任务失败：{e}"))?
        .map_err(String::from)
}

#[tauri::command]
pub async fn head_commit_message(path: String, expected_head: String, branch: String) -> Result<String, String> {
    run_refresh_query(move || git_ops::head_commit_message(&path_buf(&path), &expected_head, &branch).map_err(String::from)).await
}

#[tauri::command]
pub async fn reword_head_commit(path: String, expected_head: String, branch: String, message: String) -> Result<String, String> {
    run_refresh_query(move || git_ops::reword_head_commit(&path_buf(&path), &expected_head, &branch, &message).map_err(String::from)).await
}

#[tauri::command]
pub fn recent_commit_messages(path: String, limit: Option<usize>) -> Result<Vec<String>, String> {
    git_ops::recent_commit_messages(&path_buf(&path), limit.unwrap_or(20)).map_err(String::from)
}

#[tauri::command]
pub async fn list_branches(path: String) -> Result<Vec<BranchInfo>, String> {
    run_refresh_query(move || git_ops::list_branches(&path_buf(&path)).map_err(String::from))
    .await
}

#[tauri::command]
pub fn checkout_branch(path: String, name: String) -> Result<(), String> {
    git_ops::checkout_branch(&path_buf(&path), &name).map_err(String::from)
}

/// 评估切换分支是否会覆盖未提交改动。
#[tauri::command]
pub fn checkout_risk(
    path: String,
    name: String,
) -> Result<crate::models::CheckoutRisk, String> {
    git_ops::checkout_risk(&path_buf(&path), &name).map_err(String::from)
}

#[tauri::command]
pub fn create_branch(
    path: String,
    name: String,
    checkout: bool,
    start_point: Option<String>,
) -> Result<(), String> {
    git_ops::create_branch(
        &path_buf(&path),
        &name,
        checkout,
        start_point.as_deref(),
    )
    .map_err(String::from)
}

#[tauri::command]
pub fn rename_branch(path: String, old: String, new: String) -> Result<(), String> {
    git_ops::rename_branch(&path_buf(&path), &old, &new).map_err(String::from)
}

#[tauri::command]
pub fn delete_branch(path: String, name: String, force: bool) -> Result<(), String> {
    git_ops::delete_branch(&path_buf(&path), &name, force).map_err(String::from)
}

#[tauri::command]
pub async fn delete_remote_branch(
    path: String,
    remote: String,
    branch: String,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        git_ops::delete_remote_branch(&path_buf(&path), &remote, &branch)
    })
    .await
    .map_err(|e| format!("删除远程分支任务失败：{e}"))?
    .map_err(String::from)
}

#[tauri::command]
pub async fn git_fetch(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || git_ops::fetch(&path_buf(&path)))
        .await
        .map_err(|e| format!("fetch 任务失败：{e}"))?
        .map_err(String::from)
}

#[tauri::command]
pub async fn git_pull(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || git_ops::pull(&path_buf(&path)))
        .await
        .map_err(|e| format!("pull 任务失败：{e}"))?
        .map_err(String::from)
}

#[tauri::command]
pub async fn git_push(path: String, options: Option<PushOptions>) -> Result<String, String> {
    let opts = options.unwrap_or_default();
    tokio::task::spawn_blocking(move || git_ops::push(&path_buf(&path), &opts))
        .await
        .map_err(|e| format!("push 任务失败：{e}"))?
        .map_err(String::from)
}

#[tauri::command]
pub fn list_remotes(path: String) -> Result<Vec<RemoteInfo>, String> {
    git_ops::list_remotes(&path_buf(&path)).map_err(String::from)
}

/// 解析仓库主远程身份（remoteKey / label），供基线订阅对齐。
#[tauri::command]
pub fn resolve_remote_identity(path: String) -> Result<Option<RemoteIdentity>, String> {
    git_ops::resolve_remote_identity(&path_buf(&path)).map_err(String::from)
}

/// 用 ls-remote 探测远程分支 tip；返回 branch → oid。
#[tauri::command]
pub async fn probe_branch_tips(
    path: String,
    remote: String,
    branches: Vec<String>,
) -> Result<HashMap<String, String>, String> {
    tokio::task::spawn_blocking(move || {
        git_ops::probe_branch_tips(&path_buf(&path), &remote, &branches)
    })
    .await
    .map_err(|e| format!("probe_branch_tips 任务失败：{e}"))?
    .map_err(String::from)
}

/// 拉取分支并汇总 tip 变更区间的作者与近期提交。
#[tauri::command]
pub async fn summarize_watch_update(
    path: String,
    remote: String,
    branch: String,
    old_tip: String,
    new_tip: String,
) -> Result<WatchRangeSummary, String> {
    tokio::task::spawn_blocking(move || {
        git_ops::summarize_watch_update(
            &path_buf(&path),
            &remote,
            &branch,
            &old_tip,
            &new_tip,
        )
    })
    .await
    .map_err(|e| format!("summarize_watch_update 任务失败：{e}"))?
    .map_err(String::from)
}

/// 规范化远程 URL 为 remoteKey。
#[tauri::command]
pub fn normalize_remote_key(url: String) -> Result<String, String> {
    Ok(git_ops::normalize_remote_key(&url))
}

#[tauri::command]
pub fn remote_add(path: String, name: String, url: String) -> Result<(), String> {
    git_ops::remote_add(&path_buf(&path), &name, &url).map_err(String::from)
}

#[tauri::command]
pub fn remote_set_url(path: String, name: String, url: String) -> Result<(), String> {
    git_ops::remote_set_url(&path_buf(&path), &name, &url).map_err(String::from)
}

#[tauri::command]
pub fn remote_remove(path: String, name: String) -> Result<(), String> {
    git_ops::remote_remove(&path_buf(&path), &name).map_err(String::from)
}

#[tauri::command]
pub fn set_upstream(path: String, branch: String, upstream: String) -> Result<(), String> {
    git_ops::set_upstream(&path_buf(&path), &branch, &upstream).map_err(String::from)
}

/// 为指定本地分支配置跟踪远程（无需检出该分支）。
#[tauri::command]
pub fn set_branch_remote(
    path: String,
    branch: String,
    remote: String,
    merge_branch: Option<String>,
) -> Result<(), String> {
    git_ops::set_branch_remote(
        &path_buf(&path),
        &branch,
        &remote,
        merge_branch.as_deref(),
    )
    .map_err(String::from)
}

#[tauri::command]
pub async fn update_branch(
    path: String,
    name: String,
    is_remote: bool,
    from_ref: Option<String>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        git_ops::update_branch(&path_buf(&path), &name, is_remote, from_ref.as_deref())
    })
    .await
    .map_err(|e| format!("update_branch 任务失败：{e}"))?
    .map_err(String::from)
}

#[tauri::command]
pub async fn cherry_pick(path: String, hashes: Vec<String>) -> Result<CherryPickResult, String> {
    tokio::task::spawn_blocking(move || git_ops::cherry_pick(&path_buf(&path), &hashes))
        .await
        .map_err(|e| format!("cherry-pick 任务失败：{e}"))?
        .map_err(String::from)
}

#[tauri::command]
pub async fn start_rebase(
    path: String,
    upstream: String,
    onto: Option<String>,
) -> Result<RebaseResult, String> {
    tokio::task::spawn_blocking(move || {
        git_ops::start_rebase(&path_buf(&path), &upstream, onto.as_deref())
    })
    .await
    .map_err(|e| format!("rebase 任务失败：{e}"))?
    .map_err(String::from)
}

#[tauri::command]
pub async fn cherry_pick_abort(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || git_ops::cherry_pick_abort(&path_buf(&path)))
        .await
        .map_err(|e| format!("cherry-pick abort 任务失败：{e}"))?
        .map_err(String::from)
}

#[tauri::command]
pub async fn reset_to(path: String, commit: String, mode: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || git_ops::reset_to(&path_buf(&path), &commit, &mode))
        .await
        .map_err(|e| format!("reset 任务失败：{e}"))?
        .map_err(String::from)
}

#[tauri::command]
pub fn list_reflog(
    path: String,
    limit: Option<usize>,
    git_ref: Option<String>,
) -> Result<Vec<ReflogEntry>, String> {
    git_ops::list_reflog(
        &path_buf(&path),
        limit.unwrap_or(100),
        git_ref.as_deref(),
    )
    .map_err(String::from)
}

/// 提交贡献统计（按天 / 贡献者 / 提交）。遍历历史较慢，放到阻塞线程池执行。
#[tauri::command]
pub async fn commit_stats(
    path: String,
    days: Option<u32>,
    git_ref: Option<String>,
    exclude_generated: Option<bool>,
) -> Result<CommitStatsPayload, String> {
    run_refresh_query(move || {
        commit_stats::commit_stats(
            &path_buf(&path),
            days,
            git_ref.as_deref(),
            exclude_generated.unwrap_or(true),
        )
        .map_err(String::from)
    })
    .await
}

#[tauri::command]
pub async fn list_commits(
    path: String,
    limit: Option<usize>,
    offset: Option<usize>,
    git_ref: Option<String>,
    extra_refs: Option<Vec<String>>,
    ensure_hashes: Option<Vec<String>>,
) -> Result<Vec<CommitItem>, String> {
    run_refresh_query(move || {
        let extras = extra_refs.unwrap_or_default();
        let ensure = ensure_hashes.unwrap_or_default();
        git_ops::list_commits(
            &path_buf(&path),
            limit.unwrap_or(50),
            offset.unwrap_or(0),
            git_ref.as_deref(),
            &extras,
            &ensure,
        )
        .map_err(String::from)
    })
    .await
}

/// 当前查看分支相对所选对比分支的 tip / ahead / behind / merge-base。
#[tauri::command]
pub async fn compare_refs(
    path: String,
    head: String,
    refs: Vec<String>,
) -> Result<BranchComparePayload, String> {
    run_refresh_query(move || {
        git_ops::compare_refs(&path_buf(&path), &head, &refs).map_err(String::from)
    })
    .await
}

#[tauri::command]
pub fn show_commit(path: String, hash: String, include_patch: Option<bool>) -> Result<String, String> {
    git_ops::show_commit_diff(&path_buf(&path), &hash, include_patch.unwrap_or(true))
        .map_err(String::from)
}

#[tauri::command]
pub fn list_commit_files(
    path: String,
    hash: String,
    parent_index: Option<u32>,
) -> Result<Vec<ChangeFileEntry>, String> {
    git_ops::list_commit_files(&path_buf(&path), &hash, parent_index).map_err(String::from)
}

#[tauri::command]
pub fn get_commit_file_diff(
    path: String,
    hash: String,
    file: String,
    parent_index: Option<u32>,
    ignore_whitespace: Option<bool>,
) -> Result<String, String> {
    git_ops::get_commit_file_diff(
        &path_buf(&path),
        &hash,
        &file,
        parent_index,
        ignore_whitespace.unwrap_or(false),
    )
    .map_err(String::from)
}

#[tauri::command]
pub fn list_range_files(
    path: String,
    base: String,
    head: String,
) -> Result<RangeFilesPayload, String> {
    git_ops::list_range_files(&path_buf(&path), &base, &head).map_err(String::from)
}

#[tauri::command]
pub fn list_range_commits(
    path: String,
    base: String,
    head: String,
) -> Result<Vec<CommitItem>, String> {
    git_ops::list_range_commits(&path_buf(&path), &base, &head).map_err(String::from)
}

#[tauri::command]
pub fn get_range_file_diff(
    path: String,
    base: String,
    head: String,
    file: String,
    ignore_whitespace: Option<bool>,
) -> Result<String, String> {
    git_ops::get_range_file_diff(
        &path_buf(&path),
        &base,
        &head,
        &file,
        ignore_whitespace.unwrap_or(false),
    )
    .map_err(String::from)
}

#[tauri::command]
pub async fn repo_op_state(path: String) -> Result<RepoOpState, String> {
    run_refresh_query(move || git_ops::repo_op_state(&path_buf(&path)).map_err(String::from))
    .await
}

#[tauri::command]
pub async fn scan_op_conflicts(path: String) -> Result<RebaseConflictScan, String> {
    run_refresh_query(move || git_ops::scan_op_conflicts(&path_buf(&path)).map_err(String::from))
    .await
}

#[tauri::command]
pub async fn read_conflict_stages(path: String, file: String) -> Result<ConflictStages, String> {
    run_refresh_query(move || {
        git_ops::read_conflict_stages(&path_buf(&path), &file).map_err(String::from)
    })
    .await
}

#[tauri::command]
pub fn mark_resolved(path: String, files: Vec<String>) -> Result<(), String> {
    git_ops::mark_resolved(&path_buf(&path), &files).map_err(String::from)
}

#[tauri::command]
pub fn continue_op(path: String, message: Option<String>) -> Result<String, String> {
    git_ops::continue_op_with_message(&path_buf(&path), message.as_deref()).map_err(String::from)
}

#[tauri::command]
pub fn abort_op(path: String) -> Result<String, String> {
    git_ops::abort_op(&path_buf(&path)).map_err(String::from)
}

#[tauri::command]
pub fn skip_rebase(path: String) -> Result<String, String> {
    git_ops::skip_rebase(&path_buf(&path)).map_err(String::from)
}

#[tauri::command]
pub fn checkout_conflict_side(path: String, file: String, side: String) -> Result<(), String> {
    git_ops::checkout_conflict_side(&path_buf(&path), &file, &side).map_err(String::from)
}

#[tauri::command]
pub fn stage_hunk(path: String, file: String, patch: String) -> Result<(), String> {
    git_ops::stage_hunk(&path_buf(&path), &file, &patch).map_err(String::from)
}

#[tauri::command]
pub fn unstage_hunk(path: String, file: String, patch: String) -> Result<(), String> {
    git_ops::unstage_hunk(&path_buf(&path), &file, &patch).map_err(String::from)
}

#[tauri::command]
pub fn list_tree(path: String, rel: Option<String>) -> Result<Vec<TreeNode>, String> {
    git_ops::list_tree(&path_buf(&path), rel.as_deref().unwrap_or("")).map_err(String::from)
}

#[tauri::command]
pub async fn read_file(path: String, rel: String) -> Result<WorktreeFileRead, String> {
    run_refresh_query(move || {
        git_ops::read_file(&path_buf(&path), &rel, 512_000).map_err(String::from)
    })
    .await
}

#[tauri::command]
pub async fn stat_worktree_file(path: String, rel: String) -> Result<WorktreeFileFingerprint, String> {
    run_refresh_query(move || {
        git_ops::stat_worktree_file(&path_buf(&path), &rel).map_err(String::from)
    })
    .await
}

#[tauri::command]
pub fn write_worktree_file(
    path: String,
    rel: String,
    content: String,
    stage: Option<bool>,
    expected_mtime_ms: Option<u64>,
    expected_size: Option<u64>,
) -> Result<WorktreeFileFingerprint, String> {
    let expected = match (expected_mtime_ms, expected_size) {
        (Some(mtime_ms), Some(size)) => Some(WorktreeFileFingerprint { mtime_ms, size }),
        (None, None) => None,
        _ => {
            return Err("条件写需同时提供 expectedMtimeMs 与 expectedSize".into());
        }
    };
    git_ops::write_worktree_file(
        &path_buf(&path),
        &rel,
        &content,
        stage.unwrap_or(false),
        expected.as_ref(),
    )
    .map_err(String::from)
}

/// 列出项目内可搜索文件路径（已跟踪 + 未忽略的未跟踪）。
#[tauri::command]
pub async fn list_project_files(path: String) -> Result<Vec<String>, String> {
    let root = path_buf(&path);
    tokio::task::spawn_blocking(move || git_ops::list_project_files(&root))
        .await
        .map_err(|e| format!("列出文件失败：{e}"))?
        .map_err(String::from)
}

/// 在工作树中搜索正文（`git grep`）。
#[tauri::command]
pub async fn grep_content(
    path: String,
    query: String,
    case_sensitive: Option<bool>,
    use_regex: Option<bool>,
    max_hits: Option<usize>,
) -> Result<GrepPayload, String> {
    let root = path_buf(&path);
    tokio::task::spawn_blocking(move || {
        git_ops::grep_content(
            &root,
            &query,
            case_sensitive.unwrap_or(false),
            use_regex.unwrap_or(false),
            max_hits,
        )
    })
    .await
    .map_err(|e| format!("搜索失败：{e}"))?
    .map_err(String::from)
}

#[tauri::command]
pub async fn blame_file(path: String, rel: String) -> Result<BlamePayload, String> {
    let root = path_buf(&path);
    tokio::task::spawn_blocking(move || git_ops::blame_file(&root, &rel))
        .await
        .map_err(|e| format!("blame 任务失败：{e}"))?
        .map_err(String::from)
}

/// 文件或行范围历史（`--follow` / `-L`），供 Files 视图使用。
#[tauri::command]
pub async fn list_file_history(
    path: String,
    rel: String,
    limit: Option<usize>,
    line_start: Option<u32>,
    line_end: Option<u32>,
) -> Result<Vec<CommitItem>, String> {
    let root = path_buf(&path);
    tokio::task::spawn_blocking(move || {
        git_ops::list_file_history(
            &root,
            &rel,
            limit.unwrap_or(50),
            line_start,
            line_end,
        )
    })
    .await
    .map_err(|e| format!("文件历史任务失败：{e}"))?
    .map_err(String::from)
}

#[tauri::command]
pub fn get_settings() -> Result<AppSettings, String> {
    settings::load_settings().map_err(String::from)
}

#[tauri::command]
/// 前端整份保存；最近 / 已打开 / 固定 / 元数据等后端维护字段以磁盘为准，返回合并后的设置。
pub fn save_settings(settings: AppSettings) -> Result<AppSettings, String> {
    settings::save_user_settings(settings).map_err(String::from)
}

#[tauri::command]
pub fn set_open_workspaces(paths: Vec<String>) -> Result<AppSettings, String> {
    settings::set_open_workspaces(paths).map_err(String::from)
}

/// 固定或取消固定工作区（切换面板置顶）。
#[tauri::command]
pub fn pin_workspace(path: String, pinned: bool) -> Result<AppSettings, String> {
    settings::pin_workspace(&path, pinned).map_err(String::from)
}

/// 从最近与固定列表中移除工作区。
#[tauri::command]
pub fn forget_recent_workspace(path: String) -> Result<AppSettings, String> {
    settings::forget_recent_workspace(&path).map_err(String::from)
}

/// 关闭工作区时记下最后使用时间与当时的项目列表。
#[tauri::command]
pub fn record_workspace_used(
    path: String,
    name: String,
    project_names: Vec<String>,
) -> Result<AppSettings, String> {
    settings::record_workspace_used(&path, &name, project_names).map_err(String::from)
}

/// 补齐结果：合并后的设置，以及本次补扫失败的路径（前端本会话内不再重试）。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackfillResult {
    pub settings: AppSettings,
    pub failed: Vec<String>,
}

/// 为最近 / 固定列表里缺元数据的工作区做轻量扫描（只找仓库名，不读 git status）。
/// 已有元数据、目录不存在的路径直接跳过。
#[tauri::command]
pub async fn backfill_workspace_meta(paths: Vec<String>) -> Result<BackfillResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let current = settings::load_settings().map_err(String::from)?;
        let depth = current.scan_depth;
        let mut outlines = Vec::new();
        let mut failed = Vec::new();
        for path in paths {
            if current.workspace_meta.contains_key(&path) {
                continue;
            }
            let dir = path_buf(&path);
            if !dir.is_dir() {
                continue;
            }
            match workspace::outline_workspace(&dir, depth) {
                Ok(o) => outlines.push((path, o.name, o.project_names)),
                Err(_) => failed.push(path),
            }
        }
        let settings = settings::backfill_workspace_meta(outlines).map_err(String::from)?;
        Ok(BackfillResult { settings, failed })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 批量检查目录是否仍存在，返回与入参同序的结果。
#[tauri::command]
pub fn check_paths_exist(paths: Vec<String>) -> Vec<bool> {
    paths.iter().map(|p| path_buf(p).is_dir()).collect()
}

/// 读取 `~/.gitconfig` 的身份与目录 includeIf。`repo_path` 用来询问当前仓库的生效身份。
#[tauri::command]
pub fn git_config_snapshot(repo_path: Option<String>) -> Result<GitConfigSnapshot, String> {
    git_config::snapshot(repo_path.as_deref()).map_err(String::from)
}

/// 把姓名和邮箱写入 `~/.gitconfig` 自身。
#[tauri::command]
pub fn git_config_set_entry(name: String, email: String) -> Result<(), String> {
    git_config::set_entry(&name, &email).map_err(String::from)
}

/// 写入或更新一条目录 includeIf，并写目标文件自己的姓名和邮箱。
#[tauri::command]
pub fn git_config_upsert_include(
    condition: String,
    file_path: String,
    name: String,
    email: String,
    previous_condition: Option<String>,
) -> Result<(), String> {
    git_config::upsert_include(
        &condition,
        &file_path,
        &name,
        &email,
        previous_condition.as_deref(),
    )
    .map_err(String::from)
}

/// 从 `~/.gitconfig` 去掉一条 includeIf，不删除被引用的文件。
#[tauri::command]
pub fn git_config_remove_include(condition: String) -> Result<(), String> {
    git_config::remove_include(&condition).map_err(String::from)
}

/// 写入入口文件里的一条普通配置，如 `init.defaultBranch`。
#[tauri::command]
pub fn git_config_set_key(
    key: String,
    value: String,
    previous_key: Option<String>,
) -> Result<(), String> {
    git_config::set_entry_key(&key, &value, previous_key.as_deref()).map_err(String::from)
}

/// 从 `~/.gitconfig` 去掉一条普通配置。
#[tauri::command]
pub fn git_config_unset_key(key: String) -> Result<(), String> {
    git_config::unset_entry_key(&key).map_err(String::from)
}

#[tauri::command]
pub fn list_blueprints() -> Result<Vec<Blueprint>, String> {
    blueprints::list_blueprints().map_err(String::from)
}

#[tauri::command]
pub fn get_blueprint(id: String) -> Result<Blueprint, String> {
    blueprints::get_blueprint(&id).map_err(String::from)
}

#[tauri::command]
pub fn upsert_blueprint(blueprint: Blueprint) -> Result<Blueprint, String> {
    blueprints::upsert_blueprint(blueprint).map_err(String::from)
}

#[tauri::command]
pub fn delete_blueprint(id: String) -> Result<(), String> {
    blueprints::delete_blueprint(&id).map_err(String::from)
}

#[tauri::command]
pub fn save_workspace_blueprint(
    name: String,
    projects: Vec<BlueprintProjectInput>,
) -> Result<Blueprint, String> {
    blueprints::save_from_projects(&name, projects).map_err(String::from)
}

#[tauri::command]
pub fn preview_blueprint_instantiate(
    blueprint_id: String,
    workspace_root: String,
) -> Result<Vec<BlueprintMemberPreview>, String> {
    blueprints::preview_instantiate(&blueprint_id, &path_buf(&workspace_root)).map_err(String::from)
}

#[tauri::command]
pub fn instantiate_blueprint(
    workspace_root: String,
    members: Vec<BlueprintInstantiateMember>,
) -> Result<BlueprintInstantiateResult, String> {
    blueprints::instantiate(&path_buf(&workspace_root), members).map_err(String::from)
}

#[tauri::command]
pub async fn generate_commit_message(
    path: String,
    language: Option<String>,
    verbosity: Option<String>,
) -> Result<String, String> {
    let mut settings = settings::load_settings().map_err(String::from)?;
    if let Some(lang) = language.filter(|s| !s.is_empty()) {
        settings.ai.language = lang;
    }
    if let Some(verb) = verbosity.filter(|s| !s.is_empty()) {
        settings.ai.verbosity = verb;
    }
    let max_chars = settings.ai.max_diff_chars;
    let repo = path_buf(&path);
    let (diff, branch) = tokio::task::spawn_blocking(move || {
        let diff = git_ops::staged_diff_for_ai(&repo, max_chars)?;
        let branch = crate::git_cli::current_branch(&repo);
        Ok::<_, crate::error::AppError>((diff, branch))
    })
    .await
    .map_err(|e| format!("读取 staged diff 失败：{e}"))?
    .map_err(String::from)?;

    ai::generate_commit_message(&settings.ai, &diff, branch.as_deref())
        .await
        .map_err(String::from)
}

#[tauri::command]
pub async fn test_ai_connection() -> Result<String, String> {
    let settings = settings::load_settings().map_err(String::from)?;
    ai::test_connection(&settings.ai)
        .await
        .map_err(String::from)
}

/// AI 冲突辅助：调用方传入的操作上下文。
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictAiContext {
    pub op: String,
    pub direction: String,
    pub step_label: Option<String>,
    pub current_commit: Option<String>,
    pub file: String,
}

fn conflict_ai_meta<'a>(ctx: &'a ConflictAiContext) -> ai::ConflictAiMeta<'a> {
    ai::ConflictAiMeta {
        op: &ctx.op,
        direction: &ctx.direction,
        step_label: ctx.step_label.as_deref(),
        current_commit: ctx.current_commit.as_deref(),
        file: &ctx.file,
    }
}

fn truncate_pair(ai_max: usize, a: &str, b: &str) -> (String, String) {
    let max = ai_max.max(2000);
    (
        ai::truncate_for_ai(a, max / 2),
        ai::truncate_for_ai(b, max / 2),
    )
}

#[tauri::command]
pub async fn explain_conflict(
    ctx: ConflictAiContext,
    current_label: String,
    baseline_label: String,
    current_excerpt: String,
    baseline_excerpt: String,
) -> Result<ConflictExplainResult, String> {
    let settings = settings::load_settings().map_err(String::from)?;
    let (cur, base) = truncate_pair(
        settings.ai.max_diff_chars,
        &current_excerpt,
        &baseline_excerpt,
    );
    ai::explain_conflict(
        &settings.ai,
        &conflict_ai_meta(&ctx),
        &current_label,
        &baseline_label,
        &cur,
        &base,
    )
    .await
    .map_err(String::from)
}

#[tauri::command]
pub async fn suggest_conflict_hunk(
    ctx: ConflictAiContext,
    current_label: String,
    baseline_label: String,
    current_hunk: String,
    baseline_hunk: String,
) -> Result<ConflictHunkSuggestion, String> {
    let settings = settings::load_settings().map_err(String::from)?;
    let (cur, base) = truncate_pair(settings.ai.max_diff_chars, &current_hunk, &baseline_hunk);
    ai::suggest_conflict_hunk(
        &settings.ai,
        &conflict_ai_meta(&ctx),
        &current_label,
        &baseline_label,
        &cur,
        &base,
    )
    .await
    .map_err(String::from)
}

#[tauri::command]
pub async fn draft_conflict_hunk(
    ctx: ConflictAiContext,
    current_label: String,
    baseline_label: String,
    current_hunk: String,
    baseline_hunk: String,
) -> Result<String, String> {
    let settings = settings::load_settings().map_err(String::from)?;
    let (cur, base) = truncate_pair(settings.ai.max_diff_chars, &current_hunk, &baseline_hunk);
    ai::draft_conflict_hunk(
        &settings.ai,
        &conflict_ai_meta(&ctx),
        &current_label,
        &baseline_label,
        &cur,
        &base,
    )
    .await
    .map_err(String::from)
}

#[cfg(test)]
mod refresh_query_tests {
    use super::run_refresh_query;

    #[tokio::test(flavor = "current_thread")]
    async fn refresh_query_runs_off_the_calling_thread() {
        let caller = std::thread::current().id();
        let worker = run_refresh_query(|| Ok(std::thread::current().id()))
            .await
            .unwrap();
        assert_ne!(caller, worker);
    }

    #[tokio::test]
    async fn refresh_query_preserves_git_errors() {
        let result = run_refresh_query(|| Err::<(), _>("repository unavailable".to_string())).await;
        assert_eq!(result, Err("repository unavailable".to_string()));
    }
}
