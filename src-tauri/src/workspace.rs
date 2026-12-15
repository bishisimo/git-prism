use crate::error::AppResult;
use crate::git_cli::{
    current_branch, git_common_dir, is_git_toplevel, is_worktree, run_git,
};
use crate::models::{FileEntry, ProjectGitSummary, ProjectRef, WorkspaceScan};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub fn scan_workspace(root: &Path, scan_depth: u32) -> AppResult<WorkspaceScan> {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let name = root
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| root.to_string_lossy().to_string());

    let root_is_git = is_git_toplevel(&root);
    let mut projects = Vec::new();
    let mut project_paths: HashSet<PathBuf> = HashSet::new();

    if root_is_git {
        let project = build_project(&root, &name)?;
        project_paths.insert(root.clone());
        projects.push(project);
    }

    collect_git_projects(&root, &root, scan_depth.max(1), 0, &mut projects, &mut project_paths)?;

    // Single git root with no nested projects → single-project mode
    let kind = if root_is_git && projects.len() == 1 {
        "single-project"
    } else {
        "workspace"
    };

    // Workspace Files = orchestration layer at a multi-project root only.
    // In single-project mode the root *is* the project; its children belong to Files.
    let workspace_files = if kind == "workspace" {
        list_workspace_files(&root, &project_paths)?
    } else {
        Vec::new()
    };

    Ok(WorkspaceScan {
        id: Uuid::new_v4().to_string(),
        name,
        root_path: root.to_string_lossy().to_string(),
        kind: kind.into(),
        is_git_root: root_is_git,
        projects,
        workspace_files,
    })
}

fn collect_git_projects(
    _root: &Path,
    dir: &Path,
    max_depth: u32,
    depth: u32,
    projects: &mut Vec<ProjectRef>,
    project_paths: &mut HashSet<PathBuf>,
) -> AppResult<()> {
    walk_git_roots(dir, max_depth, depth, project_paths, &mut |path, name| {
        projects.push(build_project(path, name)?);
        Ok(())
    })
}

/// 深度优先找出 `dir` 下的 git 仓库根（不进入嵌套仓库），按 `seen` 去重后回调。
fn walk_git_roots(
    dir: &Path,
    max_depth: u32,
    depth: u32,
    seen: &mut HashSet<PathBuf>,
    visit: &mut dyn FnMut(&Path, &str) -> AppResult<()>,
) -> AppResult<()> {
    if depth >= max_depth {
        return Ok(());
    }

    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return Ok(()),
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name == "node_modules" || name == "target" || name == "dist" {
            continue;
        }

        if is_git_toplevel(&path) {
            let canon = path.canonicalize().unwrap_or_else(|_| path.clone());
            if !seen.contains(&canon) {
                visit(&canon, &name)?;
                seen.insert(canon);
            }
            // Do not descend into nested git roots
            continue;
        }

        walk_git_roots(&path, max_depth, depth + 1, seen, visit)?;
    }

    Ok(())
}

/// 工作区的轻量快照：只找出仓库名，不读 git status / 远程，供补齐最近列表元数据。
pub struct WorkspaceOutline {
    pub name: String,
    pub project_names: Vec<String>,
}

pub fn outline_workspace(root: &Path, scan_depth: u32) -> AppResult<WorkspaceOutline> {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let name = root
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| root.to_string_lossy().to_string());
    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut project_names = Vec::new();
    if is_git_toplevel(&root) {
        seen.insert(root.clone());
        project_names.push(name.clone());
    }
    walk_git_roots(&root, scan_depth.max(1), 0, &mut seen, &mut |_, n| {
        project_names.push(n.to_string());
        Ok(())
    })?;
    Ok(WorkspaceOutline {
        name,
        project_names,
    })
}

fn build_project(path: &Path, name: &str) -> AppResult<ProjectRef> {
    let branch = current_branch(path);
    let repo_key = git_common_dir(path).unwrap_or_else(|| path.to_string_lossy().to_string());
    let summary = summarize_git(path).unwrap_or_else(|error| ProjectGitSummary { error: Some(error.to_string()), ..Default::default() });
    let identity = crate::git_ops::resolve_remote_identity(path)
        .ok()
        .flatten();

    Ok(ProjectRef {
        id: Uuid::new_v4().to_string(),
        name: name.to_string(),
        path: path.to_string_lossy().to_string(),
        is_worktree: is_worktree(path),
        repo_key,
        branch,
        summary,
        remote_key: identity.as_ref().map(|i| i.remote_key.clone()),
        remote_label: identity.as_ref().map(|i| i.label.clone()),
    })
}

pub fn summarize_git(path: &Path) -> AppResult<ProjectGitSummary> {
    let porcelain = crate::git_cli::run_git_timeout(path, &["--no-optional-locks", "status", "--porcelain=v1", "-b"], &[0], 15)?;
    let mut summary = ProjectGitSummary::default();
    let mut staged = 0u32;
    let mut unstaged = 0u32;

    summary.op = detect_op_kind(path);
    summary.head = run_git(path, &["rev-parse", "-q", "--verify", "HEAD"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    for line in porcelain.lines() {
        if let Some(rest) = line.strip_prefix("## ") {
            parse_branch_tracking(rest, &mut summary);
            continue;
        }
        if line.len() < 2 {
            continue;
        }
        let x = line.as_bytes()[0] as char;
        let y = line.as_bytes()[1] as char;
        let (s, u, conflicted) = count_status_xy(x, y);
        staged += s;
        unstaged += u;
        if conflicted {
            summary.conflicted = true;
        }
    }

    summary.staged_count = staged;
    summary.unstaged_count = unstaged;
    // In-progress ops count as dirty so the sidebar stays noticeable.
    summary.dirty = staged > 0 || unstaged > 0 || summary.conflicted || summary.op != "none";
    summary.checked_at = Some(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64);
    Ok(summary)
}

/// porcelain v1 的 XY：未跟踪 `??` 只计未暂存一次（`y` 已是 `?`）。
fn count_status_xy(x: char, y: char) -> (u32, u32, bool) {
    let conflicted = x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D');
    let staged = u32::from(x != ' ' && x != '?');
    let unstaged = u32::from(y != ' ');
    (staged, unstaged, conflicted)
}

fn detect_op_kind(path: &Path) -> String {
    let Ok(gd) = run_git(path, &["rev-parse", "--git-dir"]) else {
        return "none".into();
    };
    let gd = PathBuf::from(gd.trim());
    let gd = if gd.is_absolute() {
        gd
    } else {
        path.join(gd)
    };
    if gd.join("rebase-merge").is_dir() || gd.join("rebase-apply").is_dir() {
        "rebase".into()
    } else if gd.join("MERGE_HEAD").exists() {
        "merge".into()
    } else if gd.join("CHERRY_PICK_HEAD").exists() {
        "cherry-pick".into()
    } else {
        "none".into()
    }
}

fn parse_branch_tracking(header: &str, summary: &mut ProjectGitSummary) {
    // ## main...origin/main [ahead 1, behind 2]
    // ## feature/x...origin/feature/x
    // ## main
    let without_bracket = header.find('[').map(|i| &header[..i]).unwrap_or(header).trim();
    if let Some((_, upstream)) = without_bracket.split_once("...") {
        let upstream = upstream.trim();
        if !upstream.is_empty() {
            summary.upstream = Some(upstream.to_string());
            summary.remote_short = upstream.split('/').next().map(|s| s.to_string());
        }
    }
    if let Some(idx) = header.find('[') {
        let tracking = &header[idx..];
        if let Some(a) = extract_number(tracking, "ahead ") {
            summary.ahead = a;
        }
        if let Some(b) = extract_number(tracking, "behind ") {
            summary.behind = b;
        }
    }
}

fn extract_number(s: &str, key: &str) -> Option<u32> {
    let i = s.find(key)?;
    let rest = &s[i + key.len()..];
    let num: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    num.parse().ok()
}

fn list_workspace_files(root: &Path, project_paths: &HashSet<PathBuf>) -> AppResult<Vec<FileEntry>> {
    list_workspace_entries(root, "", project_paths)
}

/// 列出 workspace 根下某相对路径的直接子项（无 git）。
/// `exclude_paths` 中的目录（canonicalize 后比对）会被跳过，用于隐藏已挂载项目。
pub fn list_workspace_entries(
    root: &Path,
    rel: &str,
    exclude_paths: &HashSet<PathBuf>,
) -> AppResult<Vec<FileEntry>> {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let dir = if rel.is_empty() {
        root.clone()
    } else {
        let full = root.join(rel);
        let full = full.canonicalize().unwrap_or(full);
        if !full.starts_with(&root) {
            return Err(crate::error::AppError::msg("路径越界"));
        }
        if !full.is_dir() {
            return Err(crate::error::AppError::msg("不是目录"));
        }
        full
    };

    let exclude: HashSet<PathBuf> = exclude_paths
        .iter()
        .map(|p| p.canonicalize().unwrap_or_else(|_| p.clone()))
        .collect();

    let mut files = Vec::new();
    let entries = match fs::read_dir(&dir) {
        Ok(e) => e,
        Err(_) => return Ok(files),
    };

    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name == "node_modules" || name == "target" || name == "dist" {
            continue;
        }
        let canon = path.canonicalize().unwrap_or_else(|_| path.clone());
        if exclude.contains(&canon) {
            continue;
        }
        files.push(FileEntry {
            name,
            path: path.to_string_lossy().to_string(),
            is_dir: path.is_dir(),
        });
    }

    files.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });

    Ok(files)
}

pub fn refresh_project(path: &Path) -> AppResult<ProjectRef> {
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "project".into());
    build_project(path, &name)
}

/// 校验路径为 Git 工作树根，并返回项目摘要（用于添加项目前预览）。
pub fn inspect_repo(path: &Path) -> AppResult<ProjectRef> {
    if !is_git_toplevel(path) {
        return Err(crate::error::AppError::msg(
            "所选路径不是 Git 仓库工作树根目录",
        ));
    }
    refresh_project(path)
}

/// 在当前 workspace 根下创建 worktree，并返回新项目。
pub fn add_worktree_project(
    workspace_root: &Path,
    source_path: &Path,
    folder_name: &str,
    branch: Option<&str>,
    branch_is_remote: bool,
    new_branch: Option<&str>,
    start_point: Option<&str>,
) -> AppResult<ProjectRef> {
    let folder = folder_name.trim();
    validate_workspace_folder_name(folder)?;

    let root = workspace_root
        .canonicalize()
        .unwrap_or_else(|_| workspace_root.to_path_buf());
    let target = root.join(folder);
    // 防止 `..` 等逃逸（folder 已校验无分隔符，仍做最终确认）
    if !target.starts_with(&root) {
        return Err(crate::error::AppError::msg("目标路径必须位于当前 Workspace 内"));
    }

    crate::git_ops::add_worktree(
        source_path,
        &target,
        branch,
        branch_is_remote,
        new_branch,
        start_point,
    )?;
    build_project(&target, folder)
}

/// 将已有 Git 目录加入会话项目列表（不要求位于 workspace 根下）。
pub fn link_project(path: &Path) -> AppResult<ProjectRef> {
    inspect_repo(path)
}

fn validate_workspace_folder_name(name: &str) -> AppResult<()> {
    if name.is_empty() {
        return Err(crate::error::AppError::msg("请填写目标文件夹名"));
    }
    if name == "." || name == ".." {
        return Err(crate::error::AppError::msg("非法文件夹名"));
    }
    if name.contains(['/', '\\', '\0']) || name.contains("..") {
        return Err(crate::error::AppError::msg(
            "文件夹名不能包含路径分隔符或 ..",
        ));
    }
    if name.starts_with('.') {
        return Err(crate::error::AppError::msg("文件夹名不能以 . 开头"));
    }
    Ok(())
}

/// 展开路径中的 `~` / `~/…` 为用户主目录。
pub fn expand_user_path(path: &str) -> PathBuf {
    let path = path.trim();
    if path.is_empty() {
        return PathBuf::new();
    }
    if path == "~" {
        return dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    }
    if let Some(rest) = path.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    #[cfg(windows)]
    if let Some(rest) = path.strip_prefix("~\\") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(path)
}

/// 在父目录下创建空 Workspace 根目录，返回规范化后的绝对路径。
/// 父目录不存在时会创建；同名路径已存在时失败，避免误开已有目录。
pub fn create_workspace(parent_dir: &Path, name: &str) -> AppResult<PathBuf> {
    let folder = name.trim();
    validate_workspace_folder_name(folder)?;

    let parent_raw = if parent_dir.as_os_str().is_empty() {
        return Err(crate::error::AppError::msg("请选择父目录"));
    } else {
        // 调用方可能传入含 `~` 的路径字符串对应的 Path
        expand_user_path(&parent_dir.to_string_lossy())
    };

    if parent_raw.as_os_str().is_empty() {
        return Err(crate::error::AppError::msg("请选择父目录"));
    }

    if !parent_raw.exists() {
        fs::create_dir_all(&parent_raw)?;
    }
    if !parent_raw.is_dir() {
        return Err(crate::error::AppError::msg("父路径不是目录"));
    }

    let parent = parent_raw
        .canonicalize()
        .unwrap_or_else(|_| parent_raw.clone());
    let target = parent.join(folder);
    if !target.starts_with(&parent) {
        return Err(crate::error::AppError::msg("目标路径必须位于所选父目录内"));
    }
    if target.exists() {
        return Err(crate::error::AppError::msg(
            "该路径已存在，请换名或改为打开已有 Workspace",
        ));
    }

    fs::create_dir(&target)?;
    Ok(target.canonicalize().unwrap_or(target))
}

#[cfg(test)]
mod tests {
    use super::{count_status_xy, summarize_git};

    #[test]
    fn summary_rereads_external_changes() {
        struct Repo(std::path::PathBuf);
        impl Drop for Repo {
            fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
        }
        let repo = Repo(std::env::temp_dir().join(format!("prism-summary-{}", uuid::Uuid::new_v4())));
        std::fs::create_dir_all(&repo.0).unwrap();
        let git = |args: &[&str]| crate::git_cli::run_git(&repo.0, args).unwrap();
        git(&["init"]);
        git(&["config", "user.name", "Test"]);
        git(&["config", "user.email", "test@example.invalid"]);
        std::fs::write(repo.0.join("tracked.txt"), "before\n").unwrap();
        git(&["add", "."]);
        git(&["-c", "commit.gpgsign=false", "commit", "-m", "initial"]);
        assert!(!summarize_git(&repo.0).unwrap().dirty);
        std::fs::write(repo.0.join("tracked.txt"), "after\n").unwrap();
        let changed = summarize_git(&repo.0).unwrap();
        assert!(changed.dirty);
        assert_eq!(changed.unstaged_count, 1);
        git(&["add", "."]);
        assert_eq!(summarize_git(&repo.0).unwrap().staged_count, 1);
        git(&["-c", "commit.gpgsign=false", "commit", "-m", "change"]);
        assert!(!summarize_git(&repo.0).unwrap().dirty);
    }


    #[test]
    fn outline_finds_same_projects_as_full_scan() {
        struct Dir(std::path::PathBuf);
        impl Drop for Dir {
            fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
        }
        let root = Dir(std::env::temp_dir().join(format!("prism-outline-{}", uuid::Uuid::new_v4())));
        for repo in ["alpha", "beta", "group/gamma"] {
            let dir = root.0.join(repo);
            std::fs::create_dir_all(&dir).unwrap();
            crate::git_cli::run_git(&dir, &["init"]).unwrap();
        }
        std::fs::create_dir_all(root.0.join("node_modules/skip")).unwrap();
        crate::git_cli::run_git(&root.0.join("node_modules/skip"), &["init"]).unwrap();

        for depth in [1, 2] {
            let mut outline = super::outline_workspace(&root.0, depth).unwrap().project_names;
            let mut scanned: Vec<String> = super::scan_workspace(&root.0, depth)
                .unwrap()
                .projects
                .into_iter()
                .map(|p| p.name)
                .collect();
            outline.sort();
            scanned.sort();
            assert_eq!(outline, scanned, "depth {depth}");
        }
        let mut deep = super::outline_workspace(&root.0, 2).unwrap().project_names;
        deep.sort();
        assert_eq!(deep, vec!["alpha", "beta", "gamma"]);
    }

    #[test]
    fn untracked_counts_once_as_unstaged() {
        assert_eq!(count_status_xy('?', '?'), (0, 1, false));
    }

    #[test]
    fn staged_and_unstaged_xy() {
        assert_eq!(count_status_xy('M', ' '), (1, 0, false));
        assert_eq!(count_status_xy(' ', 'M'), (0, 1, false));
        assert_eq!(count_status_xy('M', 'M'), (1, 1, false));
        assert_eq!(count_status_xy('A', 'M'), (1, 1, false));
        assert_eq!(count_status_xy('R', ' '), (1, 0, false));
    }

    #[test]
    fn conflict_xy() {
        assert_eq!(count_status_xy('U', 'U'), (1, 1, true));
        assert_eq!(count_status_xy('A', 'A'), (1, 1, true));
        assert_eq!(count_status_xy('D', 'D'), (1, 1, true));
        assert_eq!(count_status_xy('U', ' '), (1, 0, true));
    }
}
