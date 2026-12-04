use crate::error::{AppError, AppResult};
use crate::git_cli::{
    current_branch, is_git_toplevel, run_git, run_git_network, run_git_no_editor, run_git_ok_codes,
    run_git_with_stdin,
};
use crate::models::{
    AddGitignoreResult, BlameCommitInfo, BlamePayload, BlameRange, BranchInfo, ChangeFile,
    ChangeFileEntry, ChangesPayload, CheckoutRisk, CherryPickResult, CommitItem, ConflictStages,
    GrepHit, GrepPayload, PushOptions, RangeFilesPayload, RebaseConflictScan, RebaseResult,
    RebaseTodoItem, ReflogEntry, RemoteIdentity, RemoteInfo, RepoOpState, TreeNode,
    WatchCommitSummary, WatchRangeSummary, WorktreeInfo,
};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const STATUS_CACHE_TTL: Duration = Duration::from_millis(1500);

struct StatusCacheEntry {
    fetched_at: Instant,
    map: HashMap<String, String>,
}

fn status_cache() -> &'static Mutex<HashMap<String, StatusCacheEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<String, StatusCacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cache_key(path: &Path) -> String {
    path.canonicalize()
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

/// Drops cached porcelain status for a repo (call after mutating git ops).
pub fn invalidate_status_cache(path: &Path) {
    let key = cache_key(path);
    if let Ok(mut guard) = status_cache().lock() {
        guard.remove(&key);
    }
}

fn store_status_cache(path: &Path, map: HashMap<String, String>) {
    let key = cache_key(path);
    if let Ok(mut guard) = status_cache().lock() {
        guard.insert(
            key,
            StatusCacheEntry {
                fetched_at: Instant::now(),
                map,
            },
        );
    }
}

fn cached_status_map(path: &Path) -> Option<HashMap<String, String>> {
    let key = cache_key(path);
    let guard = status_cache().lock().ok()?;
    let entry = guard.get(&key)?;
    if entry.fetched_at.elapsed() > STATUS_CACHE_TTL {
        return None;
    }
    Some(entry.map.clone())
}

pub fn get_changes(path: &Path, include_ignored: bool) -> AppResult<ChangesPayload> {
    let mut args = vec!["status", "--porcelain=v1", "-uall"];
    if include_ignored {
        args.push("--ignored=matching");
    }
    let porcelain = run_git(path, &args)?;
    store_status_cache(path, parse_porcelain_map(&porcelain));

    let mut files = Vec::new();
    let mut ignored = Vec::new();

    for line in porcelain.lines() {
        if line.len() < 3 {
            continue;
        }
        let x = line.as_bytes()[0] as char;
        let y = line.as_bytes()[1] as char;
        let raw_path = &line[3..];

        // Ignored: `!! path` or `!! path/`
        if x == '!' && y == '!' {
            if !include_ignored {
                continue;
            }
            let (file_path, is_dir) = normalize_status_path_dir(raw_path);
            if file_path.is_empty() {
                continue;
            }
            ignored.push(ChangeFile {
                path: file_path,
                status: "I".into(),
                staged: false,
                is_dir,
                conflicted: false,
                old_path: None,
            });
            continue;
        }

        let file_path = normalize_status_path(raw_path);

        // Unmerged / conflict: single conflicted entry.
        if is_unmerged(x, y) {
            if file_path.is_empty() {
                continue;
            }
            files.push(ChangeFile {
                path: file_path,
                status: unmerged_status(x, y),
                staged: false,
                is_dir: false,
                conflicted: true,
                old_path: None,
            });
            continue;
        }

        if x == '?' && y == '?' {
            let (path, is_dir) = normalize_status_path_dir(raw_path);
            if path.is_empty() {
                continue;
            }
            files.push(ChangeFile {
                path,
                status: "U".into(),
                staged: false,
                is_dir,
                conflicted: false,
                old_path: None,
            });
            continue;
        }

        if file_path.is_empty() {
            continue;
        }
        let old_path = rename_old_path(raw_path);
        if x != ' ' && x != '?' {
            files.push(ChangeFile {
                path: file_path.clone(),
                status: status_letter(x),
                staged: true,
                is_dir: false,
                conflicted: false,
                old_path: old_path.clone(),
            });
        }
        if y != ' ' && y != '?' {
            files.push(ChangeFile {
                path: file_path,
                status: status_letter(y),
                staged: false,
                is_dir: false,
                conflicted: false,
                old_path,
            });
        }
    }

    // Cap ignored listing for large repos (node_modules etc.).
    if ignored.len() > 500 {
        ignored.truncate(500);
    }

    Ok(ChangesPayload {
        files,
        ignored,
        branch: current_branch(path),
    })
}

/// Appends a root-anchored pattern to `.gitignore` (`/path` or `/path/`).
pub fn add_to_gitignore(repo: &Path, rel_path: &str, is_dir: bool) -> AppResult<AddGitignoreResult> {
    let pattern = gitignore_pattern(rel_path, is_dir)?;
    let gi = repo.join(".gitignore");
    let content = if gi.exists() {
        fs::read_to_string(&gi)?
    } else {
        String::new()
    };

    let already = content.lines().any(|l| {
        let t = l.trim();
        t == pattern || t == pattern.trim_end_matches('/')
    });
    if already {
        return Ok(AddGitignoreResult {
            pattern,
            already_existed: true,
        });
    }

    let mut out = content;
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
    out.push_str(&pattern);
    out.push('\n');
    fs::write(&gi, out)?;
    invalidate_status_cache(repo);
    Ok(AddGitignoreResult {
        pattern,
        already_existed: false,
    })
}

/// Builds a repo-root-anchored gitignore pattern to avoid matching same-named paths elsewhere.
fn gitignore_pattern(rel_path: &str, is_dir: bool) -> AppResult<String> {
    let p = rel_path.replace('\\', "/");
    let p = p.trim().trim_matches('/').to_string();
    if p.is_empty() || p.contains("..") {
        return Err(AppError::msg("无效的忽略路径"));
    }
    if is_dir {
        Ok(format!("/{p}/"))
    } else {
        Ok(format!("/{p}"))
    }
}

fn normalize_status_path(raw: &str) -> String {
    normalize_status_path_dir(raw).0
}

fn normalize_status_path_dir(raw: &str) -> (String, bool) {
    // Handles rename: "old -> new"
    let path_raw = if let Some((_, new)) = raw.split_once(" -> ") {
        new.trim()
    } else {
        raw.trim()
    };
    let unquoted = unquote_git_path(path_raw);
    let is_dir = unquoted.ends_with('/');
    let path = unquoted.trim_end_matches('/').to_string();
    (path, is_dir)
}

/// Decode a path from git porcelain / name-only output.
/// Quoted paths use Git's C-style escapes (`\"`, `\\`, `\n`, `\t`, `\NNN` octal).
fn unquote_git_path(s: &str) -> String {
    let s = s.trim();
    if s.len() >= 2 && s.starts_with('"') && s.ends_with('"') {
        unquote_c_style(&s[1..s.len() - 1])
    } else {
        s.to_string()
    }
}

fn unquote_c_style(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'\\' {
            out.push(bytes[i]);
            i += 1;
            continue;
        }
        i += 1;
        if i >= bytes.len() {
            out.push(b'\\');
            break;
        }
        match bytes[i] {
            b'n' => {
                out.push(b'\n');
                i += 1;
            }
            b't' => {
                out.push(b'\t');
                i += 1;
            }
            b'r' => {
                out.push(b'\r');
                i += 1;
            }
            b'"' => {
                out.push(b'"');
                i += 1;
            }
            b'\\' => {
                out.push(b'\\');
                i += 1;
            }
            b'a' => {
                out.push(0x07);
                i += 1;
            }
            b'b' => {
                out.push(0x08);
                i += 1;
            }
            b'v' => {
                out.push(0x0b);
                i += 1;
            }
            b'f' => {
                out.push(0x0c);
                i += 1;
            }
            c if (b'0'..=b'7').contains(&c) => {
                let mut val: u8 = 0;
                let mut count = 0;
                while count < 3 && i < bytes.len() && (b'0'..=b'7').contains(&bytes[i]) {
                    val = val.wrapping_mul(8).wrapping_add(bytes[i] - b'0');
                    i += 1;
                    count += 1;
                }
                out.push(val);
            }
            other => {
                out.push(other);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn status_letter(c: char) -> String {
    match c {
        'M' => "M",
        'A' => "A",
        'D' => "D",
        'R' => "R",
        'C' => "C",
        'U' => "C",
        _ => "M",
    }
    .into()
}

fn is_unmerged(x: char, y: char) -> bool {
    matches!(
        (x, y),
        ('D', 'D')
            | ('A', 'U')
            | ('U', 'D')
            | ('U', 'A')
            | ('D', 'U')
            | ('A', 'A')
            | ('U', 'U')
    )
}

fn unmerged_status(x: char, y: char) -> String {
    format!("{x}{y}")
}

fn rename_old_path(raw: &str) -> Option<String> {
    let (old, _) = raw.split_once(" -> ")?;
    let old = unquote_git_path(old.trim())
        .trim_end_matches('/')
        .to_string();
    if old.is_empty() {
        None
    } else {
        Some(old)
    }
}

#[cfg(test)]
mod path_unquote_tests {
    use super::{normalize_status_path, normalize_status_path_dir, rename_old_path, unquote_git_path};

    #[test]
    fn leaves_plain_paths_alone() {
        assert_eq!(unquote_git_path("src/main.rs"), "src/main.rs");
        assert_eq!(normalize_status_path("src/main.rs"), "src/main.rs");
    }

    #[test]
    fn strips_simple_quotes() {
        assert_eq!(unquote_git_path("\"file with spaces.txt\""), "file with spaces.txt");
    }

    #[test]
    fn decodes_octal_utf8_chinese() {
        // "租户使用" as Git C-style octal escapes
        let quoted = "\"data/2026\\347\\247\\237\\346\\210\\267\\344\\275\\277\\347\\224\\250.xlsx\"";
        assert_eq!(
            unquote_git_path(quoted),
            "data/2026租户使用.xlsx"
        );
        assert_eq!(
            normalize_status_path(quoted),
            "data/2026租户使用.xlsx"
        );
    }

    #[test]
    fn decodes_common_escapes() {
        assert_eq!(unquote_git_path("\"a\\\\b\\\"c\""), "a\\b\"c");
        assert_eq!(unquote_git_path("\"a\\nb\""), "a\nb");
    }

    #[test]
    fn detects_quoted_directory() {
        let (path, is_dir) = normalize_status_path_dir("\"dir\\347\\247\\237/\"");
        assert_eq!(path, "dir租");
        assert!(is_dir);
    }

    #[test]
    fn rename_old_path_unquotes() {
        let raw = "\"old\\347\\247\\237.txt\" -> \"new\\346\\210\\267.txt\"";
        assert_eq!(rename_old_path(raw).as_deref(), Some("old租.txt"));
        assert_eq!(normalize_status_path(raw), "new户.txt");
    }
}

/// Parse `git ... --name-status -z` output into structured entries.
fn parse_name_status_z(raw: &str) -> Vec<ChangeFileEntry> {
    let parts: Vec<&str> = raw.split('\0').filter(|s| !s.is_empty()).collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < parts.len() {
        let status_raw = parts[i].trim();
        if status_raw.is_empty() {
            i += 1;
            continue;
        }
        let status_char = status_raw.chars().next().unwrap_or('M');
        let status = match status_char {
            'A' => "A",
            'M' => "M",
            'D' => "D",
            'R' => "R",
            'C' => "C",
            'T' => "M",
            'U' => "U",
            _ => "M",
        }
        .to_string();
        i += 1;
        if status_char == 'R' || status_char == 'C' {
            if i + 1 >= parts.len() {
                break;
            }
            let old = parts[i].to_string();
            let new = parts[i + 1].to_string();
            i += 2;
            out.push(ChangeFileEntry {
                path: new,
                status,
                old_path: Some(old),
                conflicted: false,
            });
        } else {
            if i >= parts.len() {
                break;
            }
            let path = parts[i].to_string();
            i += 1;
            out.push(ChangeFileEntry {
                path,
                status,
                old_path: None,
                conflicted: false,
            });
        }
    }
    out
}

fn commit_parents(path: &Path, hash: &str) -> AppResult<Vec<String>> {
    let out = run_git(path, &["rev-list", "--parents", "-n", "1", hash])?;
    let mut parts = out.split_whitespace();
    let _self = parts.next();
    Ok(parts.map(|s| s.to_string()).collect())
}

/// Lists files changed in a commit (vs first parent by default).
pub fn list_commit_files(
    path: &Path,
    hash: &str,
    parent_index: Option<u32>,
) -> AppResult<Vec<ChangeFileEntry>> {
    let hash = hash.trim();
    if hash.is_empty() {
        return Err(AppError::msg("commit hash 为空"));
    }
    let parents = commit_parents(path, hash)?;
    let raw = if parents.is_empty() {
        run_git(
            path,
            &["show", "--name-status", "--format=", "-z", "--no-renames", hash],
        )?
    } else {
        let idx = parent_index.unwrap_or(0) as usize;
        let parent = parents
            .get(idx)
            .ok_or_else(|| AppError::msg(format!("parent index {idx} 超出范围")))?;
        run_git(
            path,
            &[
                "diff",
                "--name-status",
                "-z",
                "--find-renames",
                parent,
                hash,
            ],
        )?
    };
    Ok(parse_name_status_z(&raw))
}

/// Per-file patch for a commit (vs chosen parent).
pub fn get_commit_file_diff(
    path: &Path,
    hash: &str,
    file: &str,
    parent_index: Option<u32>,
    ignore_whitespace: bool,
) -> AppResult<String> {
    let hash = hash.trim();
    let file = file.trim();
    if hash.is_empty() || file.is_empty() {
        return Err(AppError::msg("hash 或文件路径为空"));
    }
    let parents = commit_parents(path, hash)?;
    if parents.is_empty() {
        let mut args: Vec<&str> = vec!["show", "--no-color", "--format="];
        if ignore_whitespace {
            args.push("--ignore-all-space");
        }
        args.push(hash);
        args.push("--");
        args.push(file);
        return run_git(path, &args);
    }
    let idx = parent_index.unwrap_or(0) as usize;
    let parent = parents
        .get(idx)
        .ok_or_else(|| AppError::msg(format!("parent index {idx} 超出范围")))?;
    let mut args: Vec<&str> = vec!["diff", "--no-color"];
    if ignore_whitespace {
        args.push("--ignore-all-space");
    }
    args.push(parent.as_str());
    args.push(hash);
    args.push("--");
    args.push(file);
    run_git(path, &args)
}

/// Aggregate files for `base...head` (merge-base three-dot).
pub fn list_range_files(path: &Path, base: &str, head: &str) -> AppResult<RangeFilesPayload> {
    let base = base.trim();
    let head = head.trim();
    if base.is_empty() || head.is_empty() {
        return Err(AppError::msg("base/head 为空"));
    }
    let range = format!("{base}...{head}");
    let raw = run_git(
        path,
        &["diff", "--name-status", "-z", "--find-renames", &range],
    )?;
    let files = parse_name_status_z(&raw);
    let count_raw = run_git(path, &["rev-list", "--count", &range]).unwrap_or_default();
    let commit_count = count_raw.trim().parse::<u32>().unwrap_or(0);
    Ok(RangeFilesPayload {
        files,
        commit_count,
    })
}

/// 列出 `base...head` 上的提交（旧→新），用于 Range 侧栏。
pub fn list_range_commits(path: &Path, base: &str, head: &str) -> AppResult<Vec<CommitItem>> {
    let base = base.trim();
    let head = head.trim();
    if base.is_empty() || head.is_empty() {
        return Err(AppError::msg("base/head 为空"));
    }
    let range = format!("{base}...{head}");
    let fmt = "%H%x1f%h%x1f%s%x1f%an%x1f%cr%x1f%P";
    let format_arg = format!("--format={fmt}");
    let raw = run_git(
        path,
        &["log", "--reverse", "--no-color", &format_arg, &range],
    )?;
    let mut items = Vec::new();
    for line in raw.lines() {
        let parts: Vec<&str> = line.split('\u{1f}').collect();
        if parts.len() < 5 {
            continue;
        }
        let parents = if parts.len() > 5 && !parts[5].is_empty() {
            parts[5]
                .split_whitespace()
                .map(|s| s.to_string())
                .collect()
        } else {
            Vec::new()
        };
        items.push(CommitItem {
            hash: parts[0].to_string(),
            short_hash: parts[1].to_string(),
            subject: parts[2].to_string(),
            author: parts[3].to_string(),
            relative_time: parts[4].to_string(),
            parents,
        });
    }
    Ok(items)
}

pub fn get_range_file_diff(
    path: &Path,
    base: &str,
    head: &str,
    file: &str,
    ignore_whitespace: bool,
) -> AppResult<String> {
    let base = base.trim();
    let head = head.trim();
    let file = file.trim();
    if base.is_empty() || head.is_empty() || file.is_empty() {
        return Err(AppError::msg("base/head/file 为空"));
    }
    let range = format!("{base}...{head}");
    let mut args: Vec<&str> = vec!["diff", "--no-color"];
    if ignore_whitespace {
        args.push("--ignore-all-space");
    }
    args.push(range.as_str());
    args.push("--");
    args.push(file);
    run_git(path, &args)
}

/// 采用冲突某一侧（ours / theirs）并标记已解决。
pub fn checkout_conflict_side(path: &Path, file: &str, side: &str) -> AppResult<()> {
    let file = file.trim();
    let side = side.trim();
    if file.is_empty() {
        return Err(AppError::msg("文件路径为空"));
    }
    if side != "ours" && side != "theirs" {
        return Err(AppError::msg("side 须为 ours 或 theirs"));
    }
    let flag = format!("--{side}");
    run_git(path, &["checkout", &flag, "--", file])?;
    stage_files(path, &[file.to_string()])?;
    Ok(())
}

/// 将工作区某个 hunk 暂存（`git apply --cached`）。
pub fn stage_hunk(path: &Path, _file: &str, patch: &str) -> AppResult<()> {
    if patch.trim().is_empty() {
        return Err(AppError::msg("patch 为空"));
    }
    run_git_with_stdin(path, &["apply", "--cached", "--unidiff-zero", "-"], patch)?;
    invalidate_status_cache(path);
    Ok(())
}

/// 取消暂存某个 hunk（对 cached diff 反向 apply）。
pub fn unstage_hunk(path: &Path, _file: &str, patch: &str) -> AppResult<()> {
    if patch.trim().is_empty() {
        return Err(AppError::msg("patch 为空"));
    }
    run_git_with_stdin(
        path,
        &["apply", "--cached", "--reverse", "--unidiff-zero", "-"],
        patch,
    )?;
    invalidate_status_cache(path);
    Ok(())
}

fn git_dir(path: &Path) -> AppResult<PathBuf> {
    let out = run_git(path, &["rev-parse", "--git-dir"])?;
    let gd = out.trim();
    let p = PathBuf::from(gd);
    if p.is_absolute() {
        Ok(p)
    } else {
        Ok(path.join(p))
    }
}

fn path_exists_under_git(git_dir: &Path, rel: &str) -> bool {
    git_dir.join(rel).exists()
}

/// Detect in-progress rebase / merge / cherry-pick and list conflicted paths.
pub fn repo_op_state(path: &Path) -> AppResult<RepoOpState> {
    let gd = git_dir(path)?;
    let rebase_merge = gd.join("rebase-merge");
    let rebase_apply = gd.join("rebase-apply");
    let (op, step_label) = if rebase_merge.is_dir() || rebase_apply.is_dir() {
        let label = fs::read_to_string(rebase_merge.join("msgnum"))
            .ok()
            .zip(fs::read_to_string(rebase_merge.join("end")).ok())
            .map(|(a, b)| format!("rebase {}/{}", a.trim(), b.trim()));
        ("rebase".into(), label)
    } else if path_exists_under_git(&gd, "MERGE_HEAD") {
        ("merge".into(), None)
    } else if path_exists_under_git(&gd, "CHERRY_PICK_HEAD") {
        ("cherry-pick".into(), None)
    } else {
        ("none".into(), None)
    };

    let conflicted_files = if op == "none" {
        Vec::new()
    } else {
        let porcelain = run_git(path, &["status", "--porcelain=v1", "-uall"]).unwrap_or_default();
        let mut files = Vec::new();
        for line in porcelain.lines() {
            if line.len() < 3 {
                continue;
            }
            let x = line.as_bytes()[0] as char;
            let y = line.as_bytes()[1] as char;
            if is_unmerged(x, y) {
                let p = normalize_status_path(&line[3..]);
                if !p.is_empty() {
                    files.push(p);
                }
            }
        }
        files
    };

    let mut onto = None;
    let mut head_name = None;
    let mut current_hash = None;
    let mut current_subject = None;
    let mut stop_reason = None;

    if op == "rebase" && rebase_merge.is_dir() {
        onto = read_rebase_onto(path, &rebase_merge);
        head_name = fs::read_to_string(rebase_merge.join("head-name"))
            .ok()
            .map(|s| strip_heads_prefix(s.trim()))
            .filter(|s| !s.is_empty());
        current_hash = read_rebase_current_hash(path, &gd, &rebase_merge);
        if let Some(ref hash) = current_hash {
            current_subject = run_git(path, &["log", "-1", "--format=%s", hash])
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
        }
        stop_reason = Some(detect_rebase_stop_reason(&rebase_merge, &conflicted_files));
    } else if op == "merge" || op == "cherry-pick" {
        stop_reason = Some(if conflicted_files.is_empty() {
            "none".into()
        } else {
            "conflict".into()
        });
        if op == "cherry-pick" {
            current_hash = run_git(path, &["rev-parse", "--short", "CHERRY_PICK_HEAD"])
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if let Some(ref hash) = current_hash {
                current_subject = run_git(path, &["log", "-1", "--format=%s", hash])
                    .ok()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
            }
        }
    }

    Ok(RepoOpState {
        op,
        step_label,
        conflicted_files,
        onto,
        head_name,
        current_hash,
        current_subject,
        stop_reason,
    })
}

fn strip_heads_prefix(name: &str) -> String {
    name.strip_prefix("refs/heads/")
        .unwrap_or(name)
        .to_string()
}

fn read_rebase_onto(path: &Path, rebase_merge: &Path) -> Option<String> {
    let raw = fs::read_to_string(rebase_merge.join("onto")).ok()?;
    let onto = raw.trim();
    if onto.is_empty() {
        return None;
    }
    if let Ok(name) = run_git(path, &["name-rev", "--name-only", "--no-undefined", onto]) {
        let n = name.trim();
        if !n.is_empty() && n != "undefined" {
            return Some(n.to_string());
        }
    }
    run_git(path, &["rev-parse", "--short", onto])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| Some(onto.to_string()))
}

fn read_rebase_current_hash(path: &Path, gd: &Path, rebase_merge: &Path) -> Option<String> {
    if let Ok(h) = run_git(path, &["rev-parse", "--short", "REBASE_HEAD"]) {
        let t = h.trim();
        if !t.is_empty() {
            return Some(t.to_string());
        }
    }
    let stopped = fs::read_to_string(rebase_merge.join("stopped-sha"))
        .ok()
        .or_else(|| fs::read_to_string(gd.join("rebase-apply/original-commit")).ok())?;
    let full = stopped.trim();
    if full.is_empty() {
        return None;
    }
    run_git(path, &["rev-parse", "--short", full])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| Some(full.chars().take(7).collect()))
}

fn detect_rebase_stop_reason(rebase_merge: &Path, conflicted: &[String]) -> String {
    if !conflicted.is_empty() {
        return "conflict".into();
    }
    // `amend` is present when stopped for an `edit` step.
    if rebase_merge.join("amend").exists() {
        return "edit".into();
    }
    // `message` exists for every paused pick, including after conflicts are staged.
    // Only reword / squash / `fixup -C` actually wait for a new commit message.
    if last_rebase_done_is_message_stop(rebase_merge) {
        return "message".into();
    }
    "paused".into()
}

fn last_rebase_done_is_message_stop(rebase_merge: &Path) -> bool {
    let Ok(done) = fs::read_to_string(rebase_merge.join("done")) else {
        return false;
    };
    let line = done
        .lines()
        .map(str::trim)
        .rev()
        .find(|l| !l.is_empty() && !l.starts_with('#'));
    line.is_some_and(rebase_done_line_is_message_stop)
}

/// `done` 最后一条命令是否会停下来改提交说明。
fn rebase_done_line_is_message_stop(line: &str) -> bool {
    let mut parts = line.split_whitespace();
    let cmd = parts.next().unwrap_or("");
    match cmd {
        "reword" | "r" | "squash" | "s" => true,
        "fixup" | "f" => matches!(parts.next(), Some("-c" | "-C")),
        _ => false,
    }
}

fn parse_todo_pick(line: &str) -> Option<(String, String)> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    let mut parts = line.split_whitespace();
    let cmd = parts.next()?;
    match cmd {
        "pick" | "p" | "reword" | "r" | "edit" | "e" | "squash" | "s" | "fixup" | "f" => {}
        _ => return None,
    }
    let mut hash = parts.next()?;
    if hash.starts_with('-') {
        hash = parts.next()?;
    }
    if hash.len() < 7 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let subject = parts.collect::<Vec<_>>().join(" ");
    Some((hash.to_string(), subject))
}

fn parse_todo_picks(text: &str) -> Vec<(String, String)> {
    text.lines().filter_map(parse_todo_pick).collect()
}

fn parse_merge_tree_name_only(out: &str) -> Option<(String, Vec<String>)> {
    let mut lines = out.lines().map(str::trim).filter(|l| !l.is_empty());
    let tree = lines.next()?.to_string();
    if tree.len() < 16 || !tree.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let files = lines.map(str::to_string).collect();
    Some((tree, files))
}

/// 将 `commit` 的 parent..commit 三方合并到 `ours_tree`，不碰工作区。
fn replay_commit_onto_tree(
    path: &Path,
    ours_tree: &str,
    commit: &str,
) -> AppResult<(String, Vec<String>)> {
    let parent = run_git(path, &["rev-parse", &format!("{commit}^")])?;
    let parent = parent.trim();
    let merge_base = format!("--merge-base={parent}");
    let out = run_git_ok_codes(
        path,
        &[
            "merge-tree",
            "--write-tree",
            "--name-only",
            "--no-messages",
            &merge_base,
            ours_tree,
            commit,
        ],
        &[0, 1],
    )?;
    parse_merge_tree_name_only(&out).ok_or_else(|| AppError::msg("无法解析 merge-tree 结果"))
}

fn short_hash(path: &Path, hash: &str) -> String {
    run_git(path, &["rev-parse", "--short", hash])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| hash.chars().take(7).collect())
}

fn commit_subject(path: &Path, hash: &str) -> String {
    run_git(path, &["log", "-1", "--format=%s", hash])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_default()
}

const REBASE_SCAN_MAX: usize = 40;

/// 扫描当前变基/拣选/合并中各提交的冲突文件。
/// 当前停住的提交用 index 实况；后续提交用 merge-tree 按序模拟。
pub fn scan_op_conflicts(path: &Path) -> AppResult<RebaseConflictScan> {
    let state = repo_op_state(path)?;
    match state.op.as_str() {
        "rebase" => scan_rebase_conflicts(path, &state),
        "cherry-pick" => scan_cherry_pick_conflicts(path, &state),
        "merge" => Ok(RebaseConflictScan {
            commits: if state.conflicted_files.is_empty() {
                Vec::new()
            } else {
                vec![RebaseTodoItem {
                    hash: state.current_hash.clone().unwrap_or_default(),
                    subject: state.current_subject.clone().unwrap_or_else(|| "合并".into()),
                    files: state.conflicted_files.clone(),
                    current: true,
                }]
            },
        }),
        _ => Ok(RebaseConflictScan { commits: Vec::new() }),
    }
}

fn scan_rebase_conflicts(path: &Path, state: &RepoOpState) -> AppResult<RebaseConflictScan> {
    let gd = git_dir(path)?;
    let rm = gd.join("rebase-merge");
    let current_full = run_git(path, &["rev-parse", "REBASE_HEAD"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| state.current_hash.clone().unwrap_or_default());

    let mut commits = Vec::new();
    if !state.conflicted_files.is_empty() {
        commits.push(RebaseTodoItem {
            hash: state
                .current_hash
                .clone()
                .unwrap_or_else(|| short_hash(path, &current_full)),
            subject: state.current_subject.clone().unwrap_or_default(),
            files: state.conflicted_files.clone(),
            current: true,
        });
    }

    let Ok(ours) = run_git(path, &["rev-parse", "HEAD^{tree}"]) else {
        return Ok(RebaseConflictScan { commits });
    };
    let mut ours = ours.trim().to_string();
    if !current_full.is_empty() {
        if let Ok((tree, _)) = replay_commit_onto_tree(path, &ours, &current_full) {
            ours = tree;
        }
    }

    let todo = fs::read_to_string(rm.join("git-rebase-todo")).unwrap_or_default();
    for (raw_hash, subject) in parse_todo_picks(&todo).into_iter().take(REBASE_SCAN_MAX) {
        let full = run_git(path, &["rev-parse", "--verify", &raw_hash])
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or(raw_hash);
        match replay_commit_onto_tree(path, &ours, &full) {
            Ok((tree, files)) => {
                if !files.is_empty() {
                    commits.push(RebaseTodoItem {
                        hash: short_hash(path, &full),
                        subject: if subject.is_empty() {
                            commit_subject(path, &full)
                        } else {
                            subject
                        },
                        files,
                        current: false,
                    });
                }
                ours = tree;
            }
            Err(_) => break,
        }
    }
    Ok(RebaseConflictScan { commits })
}

fn scan_cherry_pick_conflicts(path: &Path, state: &RepoOpState) -> AppResult<RebaseConflictScan> {
    let gd = git_dir(path)?;
    let mut commits = Vec::new();
    if !state.conflicted_files.is_empty() {
        commits.push(RebaseTodoItem {
            hash: state.current_hash.clone().unwrap_or_default(),
            subject: state.current_subject.clone().unwrap_or_default(),
            files: state.conflicted_files.clone(),
            current: true,
        });
    }

    let todo_path = gd.join("sequencer/todo");
    let todo = fs::read_to_string(&todo_path).unwrap_or_default();
    let picks = parse_todo_picks(&todo);
    if picks.is_empty() {
        return Ok(RebaseConflictScan { commits });
    }

    let Ok(ours) = run_git(path, &["rev-parse", "HEAD^{tree}"]) else {
        return Ok(RebaseConflictScan { commits });
    };
    let mut ours = ours.trim().to_string();
    if let Ok(cur) = run_git(path, &["rev-parse", "CHERRY_PICK_HEAD"]) {
        let cur = cur.trim();
        if !cur.is_empty() {
            if let Ok((tree, _)) = replay_commit_onto_tree(path, &ours, cur) {
                ours = tree;
            }
        }
    }
    for (raw_hash, subject) in picks.into_iter().take(REBASE_SCAN_MAX) {
        let full = run_git(path, &["rev-parse", "--verify", &raw_hash])
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or(raw_hash);
        match replay_commit_onto_tree(path, &ours, &full) {
            Ok((tree, files)) => {
                if !files.is_empty() {
                    commits.push(RebaseTodoItem {
                        hash: short_hash(path, &full),
                        subject: if subject.is_empty() {
                            commit_subject(path, &full)
                        } else {
                            subject
                        },
                        files,
                        current: false,
                    });
                }
                ours = tree;
            }
            Err(_) => break,
        }
    }
    Ok(RebaseConflictScan { commits })
}

/// 将当前分支变基到 `upstream`；可选 `--onto`。
pub fn start_rebase(
    path: &Path,
    upstream: &str,
    onto: Option<&str>,
) -> AppResult<RebaseResult> {
    let upstream = upstream.trim();
    if upstream.is_empty() {
        return Err(AppError::msg("请指定变基目标分支或提交"));
    }
    if upstream.contains("..") || upstream.starts_with('-') {
        return Err(AppError::msg(format!("非法变基目标：{upstream}")));
    }

    let state = repo_op_state(path)?;
    if state.op != "none" {
        return Err(AppError::msg(format!(
            "当前已有未完成的 {}，请先 Continue / Abort",
            state.op
        )));
    }
    if working_tree_dirty(path)? {
        return Err(AppError::msg(
            "工作区有未提交改动，请先提交、贮藏或丢弃后再变基",
        ));
    }

    run_git(path, &["rev-parse", "--verify", upstream]).map_err(|e| {
        AppError::msg(format!("无法解析变基目标「{upstream}」：{e}"))
    })?;

    if let Some(onto_ref) = onto.map(str::trim).filter(|s| !s.is_empty()) {
        if onto_ref.contains("..") || onto_ref.starts_with('-') {
            return Err(AppError::msg(format!("非法 onto 目标：{onto_ref}")));
        }
        run_git(path, &["rev-parse", "--verify", onto_ref]).map_err(|e| {
            AppError::msg(format!("无法解析 onto「{onto_ref}」：{e}"))
        })?;
    }

    let branch = current_branch(path).unwrap_or_else(|| "HEAD".into());
    let onto_owned = onto
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let mut args: Vec<&str> = vec!["rebase"];
    if let Some(ref onto_ref) = onto_owned {
        args.push("--onto");
        args.push(onto_ref.as_str());
    }
    args.push(upstream);

    match run_git(path, &args) {
        Ok(_) => {
            invalidate_status_cache(path);
            let target = onto_owned.as_deref().unwrap_or(upstream);
            Ok(RebaseResult {
                status: "ok".into(),
                message: format!("已将 {branch} 变基到 {target}"),
                conflict: false,
            })
        }
        Err(e) => {
            invalidate_status_cache(path);
            let after = repo_op_state(path).unwrap_or(RepoOpState {
                op: "none".into(),
                step_label: None,
                conflicted_files: Vec::new(),
                onto: None,
                head_name: None,
                current_hash: None,
                current_subject: None,
                stop_reason: None,
            });
            if after.op == "rebase" {
                Ok(RebaseResult {
                    status: "conflict".into(),
                    message: format!(
                        "变基 {branch} → {upstream} 暂停，请处理冲突后继续"
                    ),
                    conflict: true,
                })
            } else {
                Err(AppError::msg(format!("变基失败：{e}")))
            }
        }
    }
}

/// Continue with an optional commit message (reword / squash message stops).
pub fn continue_op_with_message(path: &Path, message: Option<&str>) -> AppResult<String> {
    let state = repo_op_state(path)?;
    if state.op == "rebase" {
        if let Some(msg) = message.map(str::trim).filter(|s| !s.is_empty()) {
            write_rebase_continue_message(path, msg)?;
        }
    }
    continue_op(path)
}

fn write_rebase_continue_message(path: &Path, msg: &str) -> AppResult<()> {
    let gd = git_dir(path)?;
    let body = format!("{msg}\n");
    if gd.join("rebase-merge").is_dir() {
        fs::write(gd.join("rebase-merge").join("message"), &body)
            .map_err(|e| AppError::msg(format!("无法写入提交说明：{e}")))?;
    }
    fs::write(gd.join("COMMIT_EDITMSG"), body)
        .map_err(|e| AppError::msg(format!("无法写入提交说明：{e}")))?;
    Ok(())
}

/// sequencer 继续/跳过：exit 0 完成；exit 1 且操作仍在进行则视为下一提交暂停。
fn sequencer_advance_result(
    path: &Path,
    expected_op: &str,
    result: AppResult<String>,
    done_fallback: &str,
) -> AppResult<String> {
    match result {
        Ok(out) => {
            invalidate_status_cache(path);
            Ok(if out.trim().is_empty() {
                done_fallback.into()
            } else {
                out
            })
        }
        Err(e) => {
            invalidate_status_cache(path);
            let after = match repo_op_state(path) {
                Ok(s) => s,
                Err(_) => return Err(e),
            };
            if after.op != expected_op {
                return Err(e);
            }
            if !after.conflicted_files.is_empty() {
                return Ok(format!("{expected_op} 暂停，请处理冲突后继续"));
            }
            let detail = e.to_string();
            if is_empty_replay_commit(&detail) {
                return Err(AppError::msg(
                    "当前提交没有剩余变更（改动可能已包含在上游中）。可以跳过此提交，或中止操作。",
                ));
            }
            Err(e)
        }
    }
}

fn is_empty_replay_commit(msg: &str) -> bool {
    let m = msg.to_ascii_lowercase();
    m.contains("no changes")
        || m.contains("nothing to commit")
        || m.contains("did you forget to use")
}

fn read_stage_blob(path: &Path, stage: u8, file: &str) -> Option<String> {
    let spec = format!(":{stage}:{file}");
    run_git(path, &["show", &spec]).ok()
}

/// Reads conflict stages `:1` (base), `:2` (ours), `:3` (theirs).
pub fn read_conflict_stages(path: &Path, file: &str) -> AppResult<ConflictStages> {
    let file = file.trim();
    if file.is_empty() {
        return Err(AppError::msg("文件路径为空"));
    }
    Ok(ConflictStages {
        base: read_stage_blob(path, 1, file),
        ours: read_stage_blob(path, 2, file),
        theirs: read_stage_blob(path, 3, file),
    })
}

pub fn mark_resolved(path: &Path, files: &[String]) -> AppResult<()> {
    stage_files(path, files)
}

fn worktree_has_conflict_markers(repo: &Path, rel: &str) -> bool {
    let Ok(text) = fs::read_to_string(repo.join(rel)) else {
        return false;
    };
    text.lines().any(|l| l.starts_with("<<<<<<<"))
}

/// 将已无冲突标记的未合并文件写入 index；仍含标记的文件则报错。
fn stage_unmerged_without_markers(path: &Path) -> AppResult<()> {
    let state = repo_op_state(path)?;
    if state.conflicted_files.is_empty() {
        return Ok(());
    }
    let mut leftover = Vec::new();
    let mut to_stage = Vec::new();
    for file in &state.conflicted_files {
        if worktree_has_conflict_markers(path, file) {
            leftover.push(file.clone());
        } else {
            to_stage.push(file.clone());
        }
    }
    if !to_stage.is_empty() {
        stage_files(path, &to_stage)?;
    }
    if leftover.is_empty() {
        return Ok(());
    }
    let preview: Vec<&str> = leftover.iter().take(3).map(String::as_str).collect();
    let more = if leftover.len() > 3 {
        format!(" 等 {} 个", leftover.len())
    } else {
        String::new()
    };
    Err(AppError::msg(format!(
        "还有冲突未解决：{}{more}",
        preview.join("、")
    )))
}

pub fn continue_op(path: &Path) -> AppResult<String> {
    let state = repo_op_state(path)?;
    match state.op.as_str() {
        "rebase" => {
            stage_unmerged_without_markers(path)?;
            sequencer_advance_result(
                path,
                "rebase",
                run_git_no_editor(path, &["rebase", "--continue"]),
                "rebase continue 完成",
            )
        }
        "merge" => {
            stage_unmerged_without_markers(path)?;
            // Empty message keeps the default merge message.
            let out = run_git_no_editor(path, &["commit", "--no-edit"])?;
            invalidate_status_cache(path);
            Ok(if out.trim().is_empty() {
                "merge 已完成".into()
            } else {
                out
            })
        }
        "cherry-pick" => {
            stage_unmerged_without_markers(path)?;
            sequencer_advance_result(
                path,
                "cherry-pick",
                run_git_no_editor(path, &["cherry-pick", "--continue"]),
                "cherry-pick continue 完成",
            )
        }
        _ => Err(AppError::msg("当前没有进行中的 rebase/merge/cherry-pick")),
    }
}

pub fn abort_op(path: &Path) -> AppResult<String> {
    let state = repo_op_state(path)?;
    let out = match state.op.as_str() {
        "rebase" => run_git(path, &["rebase", "--abort"])?,
        "merge" => run_git(path, &["merge", "--abort"])?,
        "cherry-pick" => run_git(path, &["cherry-pick", "--abort"])?,
        _ => return Err(AppError::msg("当前没有进行中的 rebase/merge/cherry-pick")),
    };
    invalidate_status_cache(path);
    Ok(if out.trim().is_empty() {
        format!("{} 已中止", state.op)
    } else {
        out
    })
}

pub fn skip_rebase(path: &Path) -> AppResult<String> {
    let state = repo_op_state(path)?;
    if state.op != "rebase" {
        return Err(AppError::msg("仅 rebase 支持 skip"));
    }
    sequencer_advance_result(
        path,
        "rebase",
        run_git_no_editor(path, &["rebase", "--skip"]),
        "已 skip 当前 rebase 提交",
    )
}

pub fn get_diff(
    path: &Path,
    file: &str,
    staged: bool,
    ignore_whitespace: bool,
) -> AppResult<String> {
    let mut args = vec!["diff", "--no-color"];
    if staged {
        args.push("--cached");
    }
    if ignore_whitespace {
        args.push("--ignore-all-space");
    }
    args.push("--");
    args.push(file);
    run_git(path, &args)
}

/// Stages paths into the index. Uses `-f` so intentionally selected ignored
/// (hidden) entries can be added; tracked paths are unaffected.
pub fn stage_files(path: &Path, files: &[String]) -> AppResult<()> {
    if files.is_empty() {
        return Ok(());
    }
    let mut args = vec!["add", "-f", "--"];
    let refs: Vec<&str> = files.iter().map(|s| s.as_str()).collect();
    args.extend(refs);
    run_git(path, &args)?;
    invalidate_status_cache(path);
    Ok(())
}

pub fn unstage_files(path: &Path, files: &[String]) -> AppResult<()> {
    if files.is_empty() {
        return Ok(());
    }
    // An unborn branch has no commit for `restore --staged` to restore from.
    // In that case all staged paths are additions, so remove them from the
    // index while leaving their working-tree contents untouched.
    let has_head = run_git(path, &["rev-parse", "--verify", "HEAD"]).is_ok();
    let mut args = if has_head {
        vec!["restore", "--staged", "--"]
    } else {
        vec!["rm", "--cached", "-f", "--"]
    };
    let refs: Vec<&str> = files.iter().map(|s| s.as_str()).collect();
    args.extend(refs);
    run_git(path, &args)?;
    invalidate_status_cache(path);
    Ok(())
}

pub fn discard_files(path: &Path, files: &[String]) -> AppResult<()> {
    if files.is_empty() {
        return Ok(());
    }
    // Untracked: clean; tracked: restore
    let status = run_git(path, &["status", "--porcelain=v1", "-uall"])?;
    let mut untracked = Vec::new();
    let mut tracked = Vec::new();
    for f in files {
        let is_untracked = status.lines().any(|l| {
            l.starts_with("?? ") && normalize_status_path(&l[3..]) == *f
        });
        if is_untracked {
            untracked.push(f.clone());
        } else {
            tracked.push(f.clone());
        }
    }
    if !tracked.is_empty() {
        let mut args = vec!["restore", "--worktree", "--"];
        let refs: Vec<&str> = tracked.iter().map(|s| s.as_str()).collect();
        args.extend(refs);
        run_git(path, &args)?;
    }
    for f in &untracked {
        let p = path.join(f);
        if p.is_dir() {
            fs::remove_dir_all(&p)?;
        } else if p.exists() {
            fs::remove_file(&p)?;
        }
    }
    prune_empty_untracked_dirs(path, &untracked);
    invalidate_status_cache(path);
    Ok(())
}

/// 删除未跟踪文件后，自底向上去掉因此变空且未被 Git 跟踪的父目录。
fn prune_empty_untracked_dirs(repo: &Path, rel_files: &[String]) {
    let mut dirs: Vec<String> = rel_files
        .iter()
        .filter_map(|f| {
            Path::new(f)
                .parent()
                .map(|p| p.to_string_lossy().replace('\\', "/"))
        })
        .filter(|s| !s.is_empty() && s != ".")
        .collect();
    dirs.sort_by_key(|s| std::cmp::Reverse(s.len()));
    dirs.dedup();

    for start in dirs {
        let mut current = Some(start);
        while let Some(rel) = current {
            let p = repo.join(&rel);
            if !p.is_dir() {
                break;
            }
            match fs::read_dir(&p) {
                Ok(rd) => {
                    if rd.filter_map(|e| e.ok()).next().is_some() {
                        break;
                    }
                }
                Err(_) => break,
            }
            let listed = run_git(repo, &["ls-files", "--", &rel]).unwrap_or_default();
            if listed.lines().any(|l| !l.trim().is_empty()) {
                break;
            }
            if fs::remove_dir(&p).is_err() {
                break;
            }
            current = Path::new(&rel).parent().and_then(|parent| {
                let s = parent.to_string_lossy().replace('\\', "/");
                if s.is_empty() || s == "." {
                    None
                } else {
                    Some(s)
                }
            });
        }
    }
}

/// 从工作树删除相对路径（文件或目录）。已跟踪路径会 `git rm`，未跟踪则直接删磁盘。
pub fn delete_paths(repo: &Path, rel_paths: &[String]) -> AppResult<()> {
    if rel_paths.is_empty() {
        return Ok(());
    }
    let repo_canon = fs::canonicalize(repo).map_err(|e| {
        AppError::msg(format!("无法解析仓库路径：{e}"))
    })?;

    for rel in rel_paths {
        let cleaned = validate_repo_rel_path(rel)?;
        let target = repo.join(&cleaned);
        if target.exists() || target.symlink_metadata().is_ok() {
            let target_canon = fs::canonicalize(&target).map_err(|e| {
                AppError::msg(format!("无法解析路径 {cleaned}：{e}"))
            })?;
            if !target_canon.starts_with(&repo_canon) {
                return Err(AppError::msg(format!("拒绝删除仓库外路径：{cleaned}")));
            }
            // 禁止删掉仓库根
            if target_canon == repo_canon {
                return Err(AppError::msg("不能删除仓库根目录"));
            }
        }

        let listed =
            run_git(repo, &["ls-files", "--", &cleaned]).unwrap_or_default();
        let has_tracked = listed.lines().any(|l| !l.trim().is_empty());
        if has_tracked {
            run_git(
                repo,
                &["rm", "-rf", "--ignore-unmatch", "--", &cleaned],
            )?;
        }
        // 清理未跟踪残留（含空目录）
        if target.is_dir() {
            fs::remove_dir_all(&target)?;
        } else if target.exists() || target.symlink_metadata().is_ok() {
            fs::remove_file(&target)?;
        }
    }
    invalidate_status_cache(repo);
    Ok(())
}

/// 校验仓库内相对路径，拒绝 `..` 与绝对路径。
fn validate_repo_rel_path(rel: &str) -> AppResult<String> {
    let p = rel.replace('\\', "/");
    let p = p.trim().trim_matches('/').to_string();
    if p.is_empty() || p.contains("..") || Path::new(&p).is_absolute() {
        return Err(AppError::msg("无效的路径"));
    }
    Ok(p)
}

pub fn commit(path: &Path, message: &str, amend: bool) -> AppResult<String> {
    if message.trim().is_empty() {
        return Err(AppError::msg("提交说明不能为空"));
    }
    let args = if amend {
        vec!["commit", "--amend", "-m", message]
    } else {
        vec!["commit", "-m", message]
    };
    let out = run_git(path, &args)?;
    invalidate_status_cache(path);
    Ok(out)
}

/// Restrict message edits to the checked-out branch tip captured by the editor.
fn validate_reword_target(path: &Path, expected_head: &str, branch: &str) -> AppResult<()> {
    let current = run_git(path, &["symbolic-ref", "--quiet", "HEAD"])?;
    let head = run_git(path, &["rev-parse", "HEAD"])?;
    if current.trim() != format!("refs/heads/{branch}") || head.trim() != expected_head {
        return Err(AppError::msg("当前分支或最新提交已变化，请刷新后重新打开编辑"));
    }
    if repo_op_state(path)?.op != "none" {
        return Err(AppError::msg("合并、变基或拣选进行中，暂不能修改提交说明"));
    }
    Ok(())
}

pub fn head_commit_message(path: &Path, expected_head: &str, branch: &str) -> AppResult<String> {
    validate_reword_target(path, expected_head, branch)?;
    run_git(path, &["log", "-1", "--format=%B", expected_head])
}

pub fn reword_head_commit(
    path: &Path, expected_head: &str, branch: &str, message: &str,
) -> AppResult<String> {
    if message.trim().is_empty() {
        return Err(AppError::msg("提交说明不能为空"));
    }
    validate_reword_target(path, expected_head, branch)?;
    // --only with --amend and no paths reuses HEAD's tree, even with staged changes.
    let out = run_git(path, &["commit", "--amend", "--only", "--allow-empty", "--cleanup=verbatim", "-m", message])?;
    invalidate_status_cache(path);
    Ok(out)
}

/// Recent full commit messages (subject + body), newest first, consecutive duplicates removed.
pub fn recent_commit_messages(path: &Path, limit: usize) -> AppResult<Vec<String>> {
    let n = limit.clamp(1, 50);
    let limit_arg = format!("-n{n}");
    // %B = full message; %x1e separates records so multi-line bodies stay intact.
    let output = run_git(path, &["log", &limit_arg, "--format=%B%x1e"])?;
    let mut messages = Vec::new();
    for chunk in output.split('\u{1e}') {
        let msg = chunk.trim_end_matches(['\r', '\n']).trim();
        if msg.is_empty() {
            continue;
        }
        if messages.last().map(|last: &String| last.as_str()) == Some(msg) {
            continue;
        }
        messages.push(msg.to_string());
    }
    Ok(messages)
}

pub fn list_branches(path: &Path) -> AppResult<Vec<BranchInfo>> {
    let current = current_branch(path);
    // %(upstream:track) → `[ahead N, behind M]` / `[ahead N]` / `[behind M]` / `[gone]` / 空
    let local = run_git(
        path,
        &[
            "for-each-ref",
            "--format=%(refname:short)%09%(upstream:short)%09%(upstream:track)",
            "refs/heads",
        ],
    )?;
    let remote = run_git(
        path,
        &["for-each-ref", "--format=%(refname:short)", "refs/remotes"],
    )
    .unwrap_or_default();

    let mut branches = Vec::new();
    for line in local.lines().filter(|l| !l.is_empty()) {
        let mut parts = line.splitn(3, '\t');
        let name = parts.next().unwrap_or(line);
        let upstream = parts
            .next()
            .filter(|u| !u.is_empty())
            .map(|u| u.to_string());
        let track = parts.next().unwrap_or("");
        let (ahead, behind) = parse_upstream_track(track);
        branches.push(BranchInfo {
            name: name.to_string(),
            is_current: current.as_deref() == Some(name),
            is_remote: false,
            upstream,
            ahead,
            behind,
            checked_out_path: None,
        });
    }
    for name in remote.lines().filter(|l| !l.is_empty()) {
        if name.ends_with("/HEAD") {
            continue;
        }
        branches.push(BranchInfo {
            name: name.to_string(),
            is_current: false,
            is_remote: true,
            upstream: None,
            ahead: 0,
            behind: 0,
            checked_out_path: None,
        });
    }

    if let Ok(trees) = list_worktrees(path) {
        let mut by_branch: HashMap<String, String> = HashMap::new();
        for t in trees {
            if let Some(b) = t.branch {
                by_branch.insert(b, t.path);
            }
        }
        for b in &mut branches {
            if b.is_remote {
                continue;
            }
            b.checked_out_path = by_branch.get(&b.name).cloned();
        }
    }
    Ok(branches)
}

/// 解析 `%(upstream:track)`，例如 `[ahead 2, behind 1]`。
fn parse_upstream_track(track: &str) -> (u32, u32) {
    let ahead = extract_track_number(track, "ahead ").unwrap_or(0);
    let behind = extract_track_number(track, "behind ").unwrap_or(0);
    (ahead, behind)
}

fn extract_track_number(s: &str, key: &str) -> Option<u32> {
    let i = s.find(key)?;
    let rest = &s[i + key.len()..];
    let num: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    num.parse().ok()
}

#[cfg(test)]
mod track_tests {
    use super::parse_upstream_track;

    #[test]
    fn parses_ahead_behind() {
        assert_eq!(parse_upstream_track("[ahead 2, behind 1]"), (2, 1));
        assert_eq!(parse_upstream_track("[ahead 3]"), (3, 0));
        assert_eq!(parse_upstream_track("[behind 4]"), (0, 4));
        assert_eq!(parse_upstream_track("[gone]"), (0, 0));
        assert_eq!(parse_upstream_track(""), (0, 0));
    }
}

#[cfg(test)]
mod compare_parse_tests {
    use super::{parse_left_right_count, parse_left_right_hashes};

    #[test]
    fn parses_left_right_count() {
        assert_eq!(parse_left_right_count("3\t5\n"), (3, 5));
        assert_eq!(parse_left_right_count("0 2"), (0, 2));
        assert_eq!(parse_left_right_count(""), (0, 0));
    }

    #[test]
    fn parses_left_right_hashes() {
        let raw = "<aaa\n>bbb\n<ccc\n>ddd\n";
        let (left, right) = parse_left_right_hashes(raw, 10);
        assert_eq!(left, vec!["aaa", "ccc"]);
        assert_eq!(right, vec!["bbb", "ddd"]);
    }

    #[test]
    fn respects_exclusive_hash_cap() {
        let raw = "<a1\n<a2\n<a3\n>b1\n";
        let (left, right) = parse_left_right_hashes(raw, 2);
        assert_eq!(left, vec!["a1", "a2"]);
        assert_eq!(right, vec!["b1"]);
    }
}

pub fn checkout_branch(path: &Path, name: &str) -> AppResult<()> {
    let name = name.trim();
    if let Some(other) = worktree_path_for_branch(path, name)? {
        return Err(AppError::msg(format!(
            "分支 {name} 正在另一 worktree 检出（{other}）"
        )));
    }
    run_git(path, &["checkout", name])?;
    invalidate_status_cache(path);
    Ok(())
}

/// 评估切换到 `target` 时是否会覆盖未提交改动（干净工作区或可随身携带的改动视为无风险）。
pub fn checkout_risk(path: &Path, target: &str) -> AppResult<CheckoutRisk> {
    let target = target.trim();
    if target.is_empty() {
        return Err(AppError::msg("目标分支不能为空"));
    }

    let occupied_path = worktree_path_for_branch(path, target)?;
    if occupied_path.is_some() {
        return Ok(CheckoutRisk {
            dirty: false,
            overwrite_files: Vec::new(),
            occupied_path,
        });
    }

    let status = run_git(path, &["status", "--porcelain", "-uall"])?;
    if status.trim().is_empty() {
        return Ok(CheckoutRisk {
            dirty: false,
            overwrite_files: Vec::new(),
            occupied_path: None,
        });
    }

    let mut dirty_tracked: HashSet<String> = HashSet::new();
    let mut untracked: Vec<String> = Vec::new();
    for line in status.lines().filter(|l| !l.is_empty()) {
        if line.len() < 4 {
            continue;
        }
        let code = &line[..2];
        let mut rest = line[3..].trim();
        // 重命名/复制：`old -> new`，覆盖风险看新路径。
        if let Some((_, to)) = rest.split_once(" -> ") {
            rest = to.trim();
        }
        let path_str = unquote_git_path(rest);
        if path_str.is_empty() {
            continue;
        }
        if code.contains('?') {
            untracked.push(path_str);
        } else {
            dirty_tracked.insert(path_str);
        }
    }

    let changing = run_git(path, &["diff", "--name-only", "HEAD", target]).unwrap_or_default();
    let changing: HashSet<String> = changing
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(unquote_git_path)
        .collect();

    let mut overwrite: Vec<String> = dirty_tracked
        .into_iter()
        .filter(|p| changing.contains(p))
        .collect();

    if !untracked.is_empty() {
        let in_target = run_git(path, &["ls-tree", "-r", "--name-only", target]).unwrap_or_default();
        let target_files: Vec<&str> = in_target
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .collect();
        for u in &untracked {
            let is_dir = u.ends_with('/');
            let prefix = u.trim_end_matches('/');
            for t in &target_files {
                let hit = if is_dir {
                    *t == prefix || t.starts_with(&format!("{prefix}/"))
                } else {
                    *t == u.as_str()
                };
                if hit {
                    overwrite.push((*t).to_string());
                }
            }
        }
    }

    overwrite.sort();
    overwrite.dedup();
    Ok(CheckoutRisk {
        dirty: true,
        overwrite_files: overwrite,
        occupied_path: None,
    })
}

/// 在起点上创建本地分支；带起点时使用 `--no-track`，避免从远程跟踪分支分叉时误绑 upstream。
pub fn create_branch(
    path: &Path,
    name: &str,
    checkout: bool,
    start_point: Option<&str>,
) -> AppResult<()> {
    let start = start_point.map(str::trim).filter(|s| !s.is_empty());
    if checkout {
        // `-b` 会把紧随其后的参数当作分支名，故 `--no-track` 必须放在 `-b` 之前
        let mut args = vec!["checkout"];
        if start.is_some() {
            args.push("--no-track");
        }
        args.push("-b");
        args.push(name);
        if let Some(s) = start {
            args.push(s);
        }
        run_git(path, &args)?;
        invalidate_status_cache(path);
    } else {
        let mut args = vec!["branch"];
        if start.is_some() {
            args.push("--no-track");
        }
        args.push(name);
        if let Some(s) = start {
            args.push(s);
        }
        run_git(path, &args)?;
    }
    Ok(())
}

/// 重命名本地分支（`git branch -m`）。对当前分支与其它本地分支均适用。
pub fn rename_branch(path: &Path, old: &str, new: &str) -> AppResult<()> {
    let old = old.trim();
    let new = new.trim();
    if old.is_empty() || new.is_empty() {
        return Err(AppError::msg("分支名不能为空"));
    }
    if old == new {
        return Ok(());
    }
    validate_refname(new)?;
    if local_branch_exists(path, new)? {
        return Err(AppError::msg(format!("分支已存在：{new}")));
    }
    run_git(path, &["branch", "-m", old, new])?;
    invalidate_status_cache(path);
    Ok(())
}

/// 删除本地分支。`force` 为 false 时用 `-d`（须已合并）；为 true 时用 `-D`。
pub fn delete_branch(path: &Path, name: &str, force: bool) -> AppResult<()> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::msg("分支名不能为空"));
    }
    validate_refname(name)?;
    if !local_branch_exists(path, name)? {
        return Err(AppError::msg(format!("本地分支不存在：{name}")));
    }
    if current_branch(path).as_deref() == Some(name) {
        return Err(AppError::msg("不能删除当前检出的分支，请先切换到其它分支"));
    }
    if let Some(other) = worktree_path_for_branch(path, name)? {
        return Err(AppError::msg(format!(
            "分支 {name} 正在另一 worktree 检出（{other}），无法删除"
        )));
    }
    let flag = if force { "-D" } else { "-d" };
    run_git(path, &["branch", flag, name]).map_err(|e| {
        AppError::msg(format!("删除分支 {name} 失败：{e}"))
    })?;
    invalidate_status_cache(path);
    Ok(())
}

/// 删除远程真实分支（`git push <remote> --delete <branch>`）。
/// 远程分支与本地远程跟踪引用是两个边界，调用方必须显式传入 remote 和 branch。
pub fn delete_remote_branch(path: &Path, remote: &str, branch: &str) -> AppResult<()> {
    let remote = remote.trim();
    let branch = branch.trim();
    validate_remote_branch_delete(remote, branch)?;
    run_git_network(path, &["push", remote, "--delete", branch]).map_err(|e| {
        AppError::msg(format!("删除远程分支 {remote}/{branch} 失败：{e}"))
    })?;
    // push 通常会同步删除该引用；显式清理可覆盖非标准 remote refspec。
    let tracking_ref = format!("refs/remotes/{remote}/{branch}");
    let _ = run_git(path, &["update-ref", "-d", &tracking_ref]);
    invalidate_status_cache(path);
    Ok(())
}

fn validate_remote_branch_delete(remote: &str, branch: &str) -> AppResult<()> {
    if remote.is_empty() {
        return Err(AppError::msg("远程名称不能为空"));
    }
    if remote.starts_with('-') || remote.contains('/') || remote.chars().any(char::is_whitespace) {
        return Err(AppError::msg(format!("远程名称非法：{remote}")));
    }
    if branch.is_empty() {
        return Err(AppError::msg("远程分支名不能为空"));
    }
    validate_refname(branch)?;
    Ok(())
}

/// 在 `target` 创建 worktree：检出已有分支，或基于起点新建分支。
///
/// - `new_branch` 有值：`git worktree add -b <new_branch> <target> [<start_point>]`
/// - 否则检出本地 `branch`：`git worktree add <target> <branch>`
/// - 若 `branch_is_remote`：为远程跟踪分支建立同名本地分支并跟踪，再检出
pub fn add_worktree(
    source: &Path,
    target: &Path,
    branch: Option<&str>,
    branch_is_remote: bool,
    new_branch: Option<&str>,
    start_point: Option<&str>,
) -> AppResult<()> {
    if !is_git_toplevel(source) {
        return Err(AppError::msg("源路径不是 Git 仓库工作树根目录"));
    }
    if target.exists() {
        return Err(AppError::msg(format!(
            "目标路径已存在：{}",
            target.display()
        )));
    }
    let Some(parent) = target.parent() else {
        return Err(AppError::msg("目标路径无效"));
    };
    if !parent.is_dir() {
        return Err(AppError::msg(format!(
            "目标父目录不存在：{}",
            parent.display()
        )));
    }

    let new_branch = new_branch.map(str::trim).filter(|s| !s.is_empty());
    let branch = branch.map(str::trim).filter(|s| !s.is_empty());
    let start = start_point.map(str::trim).filter(|s| !s.is_empty());
    let target_s = target.to_string_lossy();

    if let Some(nb) = new_branch {
        validate_refname(nb)?;
        let mut args: Vec<&str> = vec!["worktree", "add", "-b", nb, target_s.as_ref()];
        if let Some(s) = start {
            args.push(s);
        } else if let Some(b) = branch {
            args.push(b);
        }
        run_git(source, &args)?;
    } else if let Some(b) = branch {
        if branch_is_remote {
            let local_name = remote_tracking_local_name(b)?;
            validate_refname(local_name)?;
            if local_branch_exists(source, local_name)? {
                if let Some(other) = worktree_path_for_branch(source, local_name)? {
                    return Err(AppError::msg(format!(
                        "本地分支 {local_name} 已在另一 worktree 检出（{other}）"
                    )));
                }
                run_git(source, &["worktree", "add", target_s.as_ref(), local_name])?;
            } else {
                run_git(
                    source,
                    &[
                        "worktree",
                        "add",
                        "--track",
                        "-b",
                        local_name,
                        target_s.as_ref(),
                        b,
                    ],
                )?;
            }
        } else {
            validate_refname(b)?;
            if let Some(other) = worktree_path_for_branch(source, b)? {
                return Err(AppError::msg(format!(
                    "分支 {b} 已在另一 worktree 检出（{other}）"
                )));
            }
            run_git(source, &["worktree", "add", target_s.as_ref(), b])?;
        }
    } else {
        return Err(AppError::msg("请选择要检出的分支，或填写新建分支名"));
    }

    invalidate_status_cache(source);
    invalidate_status_cache(target);
    Ok(())
}

pub fn list_worktrees(path: &Path) -> AppResult<Vec<WorktreeInfo>> {
    let out = run_git(path, &["worktree", "list", "--porcelain"])?;
    Ok(parse_worktree_porcelain(&out, path))
}

pub fn remove_worktree(path: &Path, target: &str, force: bool) -> AppResult<()> {
    let target = target.trim();
    if target.is_empty() {
        return Err(AppError::msg("请指定要删除的 worktree 路径"));
    }
    let trees = list_worktrees(path)?;
    let info = trees
        .iter()
        .find(|t| paths_equal_str(&t.path, target))
        .ok_or_else(|| AppError::msg(format!("未找到 worktree：{target}")))?;
    if info.is_main {
        return Err(AppError::msg("不能删除主工作树"));
    }
    if info.locked {
        let extra = info
            .lock_reason
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(|s| format!("：{s}"))
            .unwrap_or_default();
        return Err(AppError::msg(format!(
            "该 worktree 已锁定{extra}。请先在仓库中解锁后再删除"
        )));
    }

    let target_path = PathBuf::from(&info.path);
    if !force && !info.prunable && target_path.exists() {
        let status = run_git(&target_path, &["status", "--porcelain", "-uall"]).unwrap_or_default();
        if !status.trim().is_empty() {
            return Err(AppError::msg(
                "该 worktree 有未提交改动，删除需确认强制（会丢弃未提交改动）",
            ));
        }
    }

    let target_s = info.path.clone();
    let mut args: Vec<&str> = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.push(&target_s);
    run_git(path, &args).map_err(|e| {
        AppError::msg(format!("删除 worktree 失败：{e}"))
    })?;
    invalidate_status_cache(path);
    invalidate_status_cache(&target_path);
    Ok(())
}

pub fn prune_worktrees(path: &Path) -> AppResult<String> {
    let out = run_git(path, &["worktree", "prune"])?;
    invalidate_status_cache(path);
    if out.trim().is_empty() {
        Ok("已清理失效的 worktree 登记".into())
    } else {
        Ok(out)
    }
}

fn parse_worktree_porcelain(out: &str, current: &Path) -> Vec<WorktreeInfo> {
    let current_canon = current
        .canonicalize()
        .unwrap_or_else(|_| current.to_path_buf());
    let mut trees = Vec::new();
    let mut path: Option<String> = None;
    let mut head = String::new();
    let mut branch: Option<String> = None;
    let mut locked = false;
    let mut lock_reason: Option<String> = None;
    let mut prunable = false;

    let flush = |trees: &mut Vec<WorktreeInfo>,
                 path: &mut Option<String>,
                 head: &mut String,
                 branch: &mut Option<String>,
                 locked: &mut bool,
                 lock_reason: &mut Option<String>,
                 prunable: &mut bool| {
        let Some(p) = path.take() else { return };
        let is_main = trees.is_empty();
        let wt = PathBuf::from(&p);
        let wt_canon = wt.canonicalize().unwrap_or(wt);
        let is_current = wt_canon == current_canon;
        trees.push(WorktreeInfo {
            path: p,
            head: std::mem::take(head),
            branch: branch.take(),
            is_main,
            is_current,
            locked: *locked,
            lock_reason: lock_reason.take(),
            prunable: *prunable,
        });
        *locked = false;
        *prunable = false;
    };

    for line in out.lines() {
        if line.is_empty() {
            flush(
                &mut trees,
                &mut path,
                &mut head,
                &mut branch,
                &mut locked,
                &mut lock_reason,
                &mut prunable,
            );
            continue;
        }
        if let Some(p) = line.strip_prefix("worktree ") {
            flush(
                &mut trees,
                &mut path,
                &mut head,
                &mut branch,
                &mut locked,
                &mut lock_reason,
                &mut prunable,
            );
            path = Some(p.to_string());
            continue;
        }
        if let Some(h) = line.strip_prefix("HEAD ") {
            head = h.trim().to_string();
            continue;
        }
        if let Some(b) = line.strip_prefix("branch ") {
            let b = b.trim();
            branch = b
                .strip_prefix("refs/heads/")
                .map(|s| s.to_string())
                .or_else(|| {
                    if b.is_empty() || b == "detached" {
                        None
                    } else {
                        Some(b.to_string())
                    }
                });
            continue;
        }
        if line == "detached" || line.starts_with("detached ") {
            branch = None;
            continue;
        }
        if line == "bare" {
            continue;
        }
        if let Some(rest) = line.strip_prefix("locked") {
            locked = true;
            let reason = rest.trim_start_matches([' ', '\t']).trim();
            lock_reason = if reason.is_empty() {
                None
            } else {
                Some(reason.to_string())
            };
            continue;
        }
        if line.starts_with("prunable") {
            prunable = true;
        }
    }
    flush(
        &mut trees,
        &mut path,
        &mut head,
        &mut branch,
        &mut locked,
        &mut lock_reason,
        &mut prunable,
    );
    trees
}

fn paths_equal_str(a: &str, b: &str) -> bool {
    let pa = PathBuf::from(a);
    let pb = PathBuf::from(b);
    pa.canonicalize().unwrap_or(pa) == pb.canonicalize().unwrap_or(pb)
}

#[cfg(test)]
mod worktree_parse_tests {
    use super::parse_worktree_porcelain;
    use std::path::Path;

    #[test]
    fn parses_main_linked_locked_prunable() {
        let out = "\
worktree /repos/app
HEAD abcdef0123456789
branch refs/heads/main

worktree /tmp/app-feat
HEAD fedcba9876543210
branch refs/heads/feat/x
locked do not touch

worktree /gone/app
HEAD 1111111111111111
detached
prunable gitdir file points to non-existent location
";
        let trees = parse_worktree_porcelain(out, Path::new("/tmp/app-feat"));
        assert_eq!(trees.len(), 3);
        assert!(trees[0].is_main);
        assert_eq!(trees[0].branch.as_deref(), Some("main"));
        assert!(!trees[0].is_current);
        assert_eq!(trees[1].branch.as_deref(), Some("feat/x"));
        assert!(trees[1].locked);
        assert_eq!(trees[1].lock_reason.as_deref(), Some("do not touch"));
        assert!(trees[2].prunable);
        assert!(trees[2].branch.is_none());
    }
}

fn validate_refname(name: &str) -> AppResult<()> {
    if name.is_empty() || name.starts_with('-') || name.contains("..") || name.contains(['\\', '\0'])
    {
        return Err(AppError::msg(format!("非法分支名：{name}")));
    }
    // 拒绝路径穿越式名字；允许 feature/foo
    if name.split('/').any(|p| p.is_empty() || p == "." || p == "..") {
        return Err(AppError::msg(format!("非法分支名：{name}")));
    }
    Ok(())
}

fn local_branch_exists(path: &Path, name: &str) -> AppResult<bool> {
    Ok(run_git(
        path,
        &["show-ref", "--verify", "--quiet", &format!("refs/heads/{name}")],
    )
    .is_ok())
}

/// `origin/feature/x` → `feature/x`
fn remote_tracking_local_name(remote_ref: &str) -> AppResult<&str> {
    let (_, branch) = split_remote_ref(remote_ref)?;
    Ok(branch)
}

/// 从所有 remote 获取。`--prune` 只删除远程上已不存在的跟踪引用（`refs/remotes/...`），
/// 不会删除本地分支，也不会丢掉仍被本地分支引用的提交历史。
pub fn fetch(path: &Path) -> AppResult<String> {
    run_git_network(path, &["fetch", "--all", "--prune"])
}

pub fn pull(path: &Path) -> AppResult<String> {
    run_git_network(path, &["pull", "--ff-only"])
}

pub fn push(path: &Path, opts: &PushOptions) -> AppResult<String> {
    if opts.force && opts.force_with_lease {
        return Err(AppError::msg("不能同时使用 force 与 force-with-lease"));
    }

    let mut args: Vec<&str> = vec!["push"];
    if opts.set_upstream {
        args.push("-u");
    }
    if opts.force_with_lease {
        args.push("--force-with-lease");
    }
    if opts.force {
        args.push("--force");
    }
    if opts.tags {
        args.push("--tags");
    }

    let remote;
    let refspec;
    if let Some(r) = opts.remote.as_deref().filter(|s| !s.is_empty()) {
        remote = r;
        args.push(remote);
        if let Some(spec) = opts.refspec.as_deref().filter(|s| !s.is_empty()) {
            refspec = spec;
            args.push(refspec);
        } else if opts.set_upstream {
            // `git push -u <remote> HEAD` sets upstream for current branch
            args.push("HEAD");
        }
    } else if opts.set_upstream {
        return Err(AppError::msg("设置上游时必须指定 remote"));
    }

    run_git_network(path, &args)
}

pub fn list_remotes(path: &Path) -> AppResult<Vec<RemoteInfo>> {
    let out = run_git(path, &["remote", "-v"]).unwrap_or_default();
    let mut map: HashMap<String, RemoteInfo> = HashMap::new();

    for line in out.lines().filter(|l| !l.is_empty()) {
        // origin\tgit@host:repo.git (fetch)
        let mut parts = line.split_whitespace();
        let Some(name) = parts.next() else { continue };
        let Some(url) = parts.next() else { continue };
        let kind = parts.next().unwrap_or("");
        let entry = map.entry(name.to_string()).or_insert_with(|| RemoteInfo {
            name: name.to_string(),
            fetch_url: String::new(),
            push_url: None,
        });
        if kind.contains("push") {
            if entry.fetch_url.is_empty() {
                entry.fetch_url = url.to_string();
            } else if entry.fetch_url != url {
                entry.push_url = Some(url.to_string());
            }
        } else {
            entry.fetch_url = url.to_string();
        }
    }

    let mut remotes: Vec<_> = map.into_values().collect();
    remotes.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(remotes)
}

/// 将远程 URL 规范化为跨协议/凭据稳定的 `remoteKey`（小写 host/path）。
pub fn normalize_remote_key(url: &str) -> String {
    let url = url.trim();
    if url.is_empty() {
        return String::new();
    }

    let mut s = if let Some(rest) = url.strip_prefix("git@") {
        // git@host:path/to/repo.git
        if let Some((host, path)) = rest.split_once(':') {
            format!("{host}/{path}")
        } else {
            rest.to_string()
        }
    } else if let Some(rest) = url
        .strip_prefix("ssh://")
        .or_else(|| url.strip_prefix("git://"))
    {
        // ssh://git@host/path 或 ssh://host/path
        rest.split('@').next_back().unwrap_or(rest).to_string()
    } else if let Some(rest) = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
    {
        if let Some(idx) = rest.find('@') {
            rest[idx + 1..].to_string()
        } else {
            rest.to_string()
        }
    } else {
        url.to_string()
    };

    if let Some(stripped) = s.strip_suffix(".git") {
        s = stripped.to_string();
    }
    while s.ends_with('/') {
        s.pop();
    }
    // 去掉默认端口噪音
    s = s
        .replace(":443/", "/")
        .replace(":80/", "/")
        .replace(":22/", "/");
    s.to_lowercase()
}

/// 从 remoteKey 提取短展示名（末两段，如 `org/repo`）。
pub fn remote_label_from_key(key: &str) -> String {
    let parts: Vec<&str> = key.split('/').filter(|p| !p.is_empty()).collect();
    if parts.len() >= 2 {
        format!("{}/{}", parts[parts.len() - 2], parts[parts.len() - 1])
    } else if !key.is_empty() {
        key.to_string()
    } else {
        "remote".into()
    }
}

/// 解析仓库主远程身份：优先 `origin`，否则取第一个 remote。
pub fn resolve_remote_identity(path: &Path) -> AppResult<Option<RemoteIdentity>> {
    let remotes = list_remotes(path)?;
    if remotes.is_empty() {
        return Ok(None);
    }
    let remote = remotes
        .iter()
        .find(|r| r.name == "origin")
        .unwrap_or(&remotes[0]);
    let fetch_url = if remote.fetch_url.is_empty() {
        remote.push_url.clone().unwrap_or_default()
    } else {
        remote.fetch_url.clone()
    };
    if fetch_url.is_empty() {
        return Ok(None);
    }
    let remote_key = normalize_remote_key(&fetch_url);
    if remote_key.is_empty() {
        return Ok(None);
    }
    Ok(Some(RemoteIdentity {
        label: remote_label_from_key(&remote_key),
        remote_key,
        remote_name: remote.name.clone(),
        fetch_url,
    }))
}

/// 用 `ls-remote` 探测远程分支 tip（不更新本地 refs）。
pub fn probe_branch_tips(
    path: &Path,
    remote: &str,
    branches: &[String],
) -> AppResult<HashMap<String, String>> {
    let remote = remote.trim();
    if remote.is_empty() || remote.starts_with('-') {
        return Err(AppError::msg("remote 名称非法"));
    }
    let mut owned: Vec<String> = vec!["ls-remote".into(), remote.to_string()];
    let mut wanted: Vec<String> = Vec::new();
    for b in branches {
        let b = b.trim();
        if b.is_empty() || b.contains("..") || b.starts_with('-') || b.contains('\0') {
            continue;
        }
        // 只接受简单分支名，禁止路径穿越
        if b.contains('/') && b.split('/').any(|p| p == ".." || p.is_empty()) {
            continue;
        }
        wanted.push(b.to_string());
        owned.push(format!("refs/heads/{b}"));
    }
    if wanted.is_empty() {
        return Ok(HashMap::new());
    }
    let args: Vec<&str> = owned.iter().map(|s| s.as_str()).collect();
    let out = run_git_network(path, &args)?;
    let mut tips: HashMap<String, String> = HashMap::new();
    for line in out.lines() {
        let mut parts = line.split_whitespace();
        let Some(oid) = parts.next() else { continue };
        let Some(refname) = parts.next() else { continue };
        let Some(name) = refname.strip_prefix("refs/heads/") else {
            continue;
        };
        if wanted.iter().any(|w| w == name) {
            tips.insert(name.to_string(), oid.to_string());
        }
    }
    Ok(tips)
}

/// 拉取远程分支后，汇总 `old_tip..new_tip` 的作者与近期提交。
/// 平台 MR 合入人需托管 API；此处用 git 提交作者 / merge 说明作近似。
pub fn summarize_watch_update(
    path: &Path,
    remote: &str,
    branch: &str,
    old_tip: &str,
    new_tip: &str,
) -> AppResult<WatchRangeSummary> {
    let remote = remote.trim();
    let branch = branch.trim();
    let old_tip = old_tip.trim();
    let new_tip = new_tip.trim();
    if remote.is_empty() || remote.starts_with('-') {
        return Err(AppError::msg("remote 名称非法"));
    }
    if branch.is_empty()
        || branch.contains("..")
        || branch.starts_with('-')
        || branch.contains('\0')
    {
        return Err(AppError::msg("分支名非法"));
    }
    if old_tip.is_empty() || new_tip.is_empty() {
        return Err(AppError::msg("tip 不能为空"));
    }

    ensure_watch_tips_fetched(path, remote, branch, old_tip, new_tip)?;

    let format_arg = format!("--format={COMMIT_LOG_FMT}");
    let range = format!("{old_tip}..{new_tip}");

    let count_out = run_git(path, &["rev-list", "--count", &range]).unwrap_or_default();
    let commit_count: u32 = count_out.trim().parse().unwrap_or(0);

    // 与 list_commits 相同的行式格式，避免 %x1e 被 trim / 解析踩坑
    let log = match run_git(path, &["log", "-n12", &format_arg, &range, "--"]) {
        Ok(s) if !s.trim().is_empty() => s,
        _ => run_git(path, &["log", "-n1", &format_arg, new_tip, "--"]).unwrap_or_default(),
    };

    let mut commits: Vec<WatchCommitSummary> = Vec::new();
    let mut authors: Vec<String> = Vec::new();
    for line in log.lines() {
        let Some(item) = parse_commit_log_line(line) else {
            continue;
        };
        if item.author.is_empty() {
            continue;
        }
        if !authors.iter().any(|a| a == &item.author) && authors.len() < 8 {
            authors.push(item.author.clone());
        }
        if commits.len() < 8 {
            commits.push(WatchCommitSummary {
                hash: item.hash,
                author: item.author,
                subject: item.subject,
            });
        }
    }

    if commits.is_empty() && authors.is_empty() {
        return Err(AppError::msg(format!(
            "无法解析 {old_tip}..{new_tip} 的提交作者（对象可能未拉取）"
        )));
    }

    Ok(WatchRangeSummary {
        commit_count: if commit_count > 0 {
            commit_count
        } else {
            commits.len() as u32
        },
        authors,
        commits,
    })
}

/// 尽量把 old/new tip 对应对象拉到本地，供 `git log` 解析作者。
fn ensure_watch_tips_fetched(
    path: &Path,
    remote: &str,
    branch: &str,
    old_tip: &str,
    new_tip: &str,
) -> AppResult<()> {
    let need_fetch = !oid_exists(path, new_tip) || !oid_exists(path, old_tip);
    if !need_fetch {
        return Ok(());
    }

    let refspec = format!("+refs/heads/{branch}:refs/remotes/{remote}/{branch}");
    let fetch_err = run_git_network(path, &["fetch", "--no-tags", remote, &refspec]).err();

    if !oid_exists(path, new_tip) {
        // 宽松再试：按分支名拉取
        if let Err(e2) = run_git_network(path, &["fetch", "--no-tags", remote, branch]) {
            return Err(fetch_err.unwrap_or(e2));
        }
    }

    if !oid_exists(path, new_tip) {
        return Err(AppError::msg(format!(
            "拉取后仍无法解析新 tip {new_tip}"
        )));
    }
    Ok(())
}

fn oid_exists(path: &Path, oid: &str) -> bool {
    run_git(path, &["cat-file", "-e", &format!("{oid}^{{commit}}")]).is_ok()
}

#[cfg(test)]
mod remote_key_tests {
    use super::{normalize_remote_key, remote_label_from_key};

    #[test]
    fn normalizes_scp_https_ssh() {
        assert_eq!(
            normalize_remote_key("git@github.com:Org/Repo.git"),
            "github.com/org/repo"
        );
        assert_eq!(
            normalize_remote_key("https://github.com/Org/Repo.git"),
            "github.com/org/repo"
        );
        assert_eq!(
            normalize_remote_key("https://user:token@github.com/Org/Repo"),
            "github.com/org/repo"
        );
        assert_eq!(
            normalize_remote_key("ssh://git@gitlab.com/group/repo.git"),
            "gitlab.com/group/repo"
        );
    }

    #[test]
    fn label_takes_last_two() {
        assert_eq!(remote_label_from_key("github.com/org/repo"), "org/repo");
        assert_eq!(remote_label_from_key("org/repo"), "org/repo");
    }
}

pub fn remote_add(path: &Path, name: &str, url: &str) -> AppResult<()> {
    let name = name.trim();
    let url = url.trim();
    if name.is_empty() || url.is_empty() {
        return Err(AppError::msg("remote 名称与 URL 不能为空"));
    }
    if name.contains(|c: char| c.is_whitespace() || c == '/') {
        return Err(AppError::msg("remote 名称非法"));
    }
    run_git(path, &["remote", "add", name, url])?;
    Ok(())
}

pub fn remote_set_url(path: &Path, name: &str, url: &str) -> AppResult<()> {
    let name = name.trim();
    let url = url.trim();
    if name.is_empty() || url.is_empty() {
        return Err(AppError::msg("remote 名称与 URL 不能为空"));
    }
    run_git(path, &["remote", "set-url", name, url])?;
    Ok(())
}

pub fn remote_remove(path: &Path, name: &str) -> AppResult<()> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::msg("remote 名称不能为空"));
    }
    run_git(path, &["remote", "remove", name])?;
    Ok(())
}

/// Set upstream for a local branch, e.g. upstream=`origin/main`.
/// 要求本地已有对应 `refs/remotes/...` 跟踪引用。
pub fn set_upstream(path: &Path, branch: &str, upstream: &str) -> AppResult<()> {
    let branch = branch.trim();
    let upstream = upstream.trim();
    if branch.is_empty() || upstream.is_empty() {
        return Err(AppError::msg("分支与上游不能为空"));
    }
    run_git(path, &["branch", "--set-upstream-to", upstream, branch])?;
    invalidate_status_cache(path);
    Ok(())
}

/// 为本地分支配置跟踪远程（不必检出；远程上分支尚未 fetch 也可写入）。
///
/// 写入 `branch.<name>.remote` 与 `branch.<name>.merge`，之后对该分支的
/// `push` / `pull` / 上游显示都会走指定 remote。
pub fn set_branch_remote(
    path: &Path,
    branch: &str,
    remote: &str,
    merge_branch: Option<&str>,
) -> AppResult<()> {
    let branch = branch.trim();
    let remote = remote.trim();
    if branch.is_empty() || remote.is_empty() {
        return Err(AppError::msg("分支与远程名称不能为空"));
    }
    if branch.contains("..") || branch.starts_with('-') {
        return Err(AppError::msg("分支名非法"));
    }
    if remote.contains("..") || remote.contains('/') || remote.starts_with('-') {
        return Err(AppError::msg("远程名称非法"));
    }

    let remotes = list_remotes(path)?;
    if !remotes.iter().any(|r| r.name == remote) {
        return Err(AppError::msg(format!(
            "远程不存在：{remote}（可先在「管理远程仓库」中添加）"
        )));
    }

    run_git(
        path,
        &["rev-parse", "--verify", &format!("refs/heads/{branch}")],
    )
    .map_err(|_| AppError::msg(format!("本地分支不存在：{branch}")))?;

    let merge = merge_branch
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(branch);
    if merge.contains("..") || merge.starts_with('-') {
        return Err(AppError::msg("远程分支名非法"));
    }
    let merge_ref = if merge.starts_with("refs/") {
        merge.to_string()
    } else {
        format!("refs/heads/{merge}")
    };

    run_git(
        path,
        &["config", &format!("branch.{branch}.remote"), remote],
    )?;
    run_git(
        path,
        &["config", &format!("branch.{branch}.merge"), &merge_ref],
    )?;
    invalidate_status_cache(path);
    Ok(())
}

/// 快进更新本地分支，或刷新远程跟踪分支并同步同名本地；绝不强制改写历史。
///
/// - 远程分支（如 `origin/main`）：`fetch` 后同步同名本地（无则创建并跟踪，有则快进）
/// - 本地分支：先 fetch 上游/指定源，再 FF；若该分支在其它 worktree 检出，则在对应路径执行 FF
pub fn update_branch(
    path: &Path,
    name: &str,
    is_remote: bool,
    from_ref: Option<&str>,
) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::msg("分支名不能为空"));
    }
    if name.contains("..") || name.starts_with('-') {
        return Err(AppError::msg("分支名非法"));
    }

    if is_remote {
        return pull_remote_to_local(path, name);
    }

    let source = resolve_update_source(path, name, from_ref)?;
    let (remote, remote_branch) = split_remote_ref(&source)?;

    // 先刷新远程跟踪分支（各 worktree 共享 refs）；限定单分支且跳过 tags，避免整仓拉取卡顿
    run_git_network(path, &["fetch", "--no-tags", remote, remote_branch]).map_err(|e| {
        AppError::msg(format!("fetch {remote}/{remote_branch} 失败：{e}"))
    })?;

    fast_forward_local_to(path, name, &source)
}

/// 拉取远程跟踪分支，并确保同名本地分支存在且快进到该 tip（不切换当前检出）。
fn pull_remote_to_local(path: &Path, remote_ref: &str) -> AppResult<String> {
    let fetch_msg = fetch_remote_tracking(path, remote_ref)?;
    let local_name = remote_tracking_local_name(remote_ref)?;
    validate_refname(local_name)?;

    if !local_branch_exists(path, local_name)? {
        run_git(path, &["branch", "--track", local_name, remote_ref]).map_err(|e| {
            AppError::msg(format!(
                "已更新 {remote_ref}，但创建本地分支 {local_name} 失败：{e}"
            ))
        })?;
        invalidate_status_cache(path);
        return Ok(format!(
            "{fetch_msg}；已创建本地分支 {local_name}（跟踪 {remote_ref}）"
        ));
    }

    let ff_msg = fast_forward_local_to(path, local_name, remote_ref)?;
    Ok(format!("{fetch_msg}；{ff_msg}"))
}

/// 将已存在的本地分支快进到 `source`（假定 source 对应远程 tip 已 fetch）。
fn fast_forward_local_to(path: &Path, name: &str, source: &str) -> AppResult<String> {
    let current = current_branch(path);
    if current.as_deref() == Some(name) {
        let out = run_git(path, &["merge", "--ff-only", source]).map_err(|e| {
            AppError::msg(format!(
                "无法快进当前分支 {name} 到 {source}（可能已分叉，需手动变基/合并）：{e}"
            ))
        })?;
        invalidate_status_cache(path);
        return Ok(format_ff_message(name, source, &out));
    }

    if let Some(other) = worktree_path_for_branch(path, name)? {
        let other_path = PathBuf::from(&other);
        let out = run_git(&other_path, &["merge", "--ff-only", source]).map_err(|e| {
            AppError::msg(format!(
                "分支 {name} 正在另一 worktree 检出（{other}），无法快进到 {source}：{e}"
            ))
        })?;
        invalidate_status_cache(path);
        invalidate_status_cache(&other_path);
        return Ok(format!(
            "已在 worktree {} 快进更新 {} ← {}{}",
            other,
            name,
            source,
            if out_is_uptodate(&out) {
                "（已是最新）"
            } else {
                ""
            }
        ));
    }

    // 未被任何 worktree 检出：用同仓 fetch 做仅快进的本地 ref 更新
    let refspec = format!("{source}:refs/heads/{name}");
    run_git(path, &["fetch", ".", &refspec]).map_err(|e| {
        AppError::msg(format!(
            "无法快进更新 {name} ← {source}（可能已分叉）：{e}"
        ))
    })?;
    invalidate_status_cache(path);
    Ok(format!("已快进更新 {name} ← {source}"))
}

fn resolve_update_source(path: &Path, name: &str, from_ref: Option<&str>) -> AppResult<String> {
    if let Some(src) = from_ref.map(str::trim).filter(|s| !s.is_empty()) {
        if src == name || (!src.contains('/') && !src.starts_with("refs/")) {
            return Err(AppError::msg(
                "更新源须为远程跟踪分支，例如 origin/main",
            ));
        }
        return Ok(src.to_string());
    }
    let upstream_arg = format!("{name}@{{upstream}}");
    match run_git(path, &["rev-parse", "--abbrev-ref", &upstream_arg]) {
        Ok(u) if !u.is_empty() => Ok(u),
        _ => Err(AppError::msg(
            "该分支没有上游，请指定要从哪个远程分支更新",
        )),
    }
}

fn fetch_remote_tracking(path: &Path, remote_ref: &str) -> AppResult<String> {
    let (remote, remote_branch) = split_remote_ref(remote_ref)?;
    run_git_network(path, &["fetch", "--no-tags", remote, remote_branch]).map_err(|e| {
        AppError::msg(format!("拉取 {remote_ref} 失败：{e}"))
    })?;
    Ok(format!("已更新远程跟踪分支 {remote_ref}"))
}

/// 将 `origin/main` / `origin/feature/x` 拆成 (remote, branch)。
fn split_remote_ref(remote_ref: &str) -> AppResult<(&str, &str)> {
    let remote_ref = remote_ref.trim().trim_start_matches("refs/remotes/");
    let Some((remote, branch)) = remote_ref.split_once('/') else {
        return Err(AppError::msg(format!(
            "无法解析远程分支「{remote_ref}」，期望形如 origin/main"
        )));
    };
    if remote.is_empty() || branch.is_empty() {
        return Err(AppError::msg(format!("远程分支名非法：{remote_ref}")));
    }
    Ok((remote, branch))
}

/// 若某本地分支被其它 worktree 检出，返回该 worktree 路径。
fn worktree_path_for_branch(path: &Path, branch: &str) -> AppResult<Option<String>> {
    let branch = branch.trim();
    if branch.is_empty() {
        return Ok(None);
    }
    for t in list_worktrees(path)? {
        if t.branch.as_deref() == Some(branch) && !t.is_current {
            return Ok(Some(t.path));
        }
    }
    Ok(None)
}

fn out_is_uptodate(out: &str) -> bool {
    let t = out.to_ascii_lowercase();
    t.contains("already up to date") || t.contains("already up-to-date") || t.contains("已经是最新")
}

fn format_ff_message(name: &str, source: &str, out: &str) -> String {
    if out_is_uptodate(out) {
        format!("{name} 已与 {source} 同步（最新）")
    } else {
        format!("已快进更新 {name} ← {source}")
    }
}

/// 将所选提交按从旧到新顺序 cherry-pick 到当前分支；已是 HEAD 祖先的提交会跳过。
pub fn cherry_pick(path: &Path, hashes: &[String]) -> AppResult<CherryPickResult> {
    if hashes.is_empty() {
        return Err(AppError::msg("请至少选择一个提交"));
    }
    if hashes.len() > 50 {
        return Err(AppError::msg("一次最多 cherry-pick 50 个提交"));
    }

    let cleaned: Vec<String> = hashes
        .iter()
        .map(|h| h.trim().to_string())
        .filter(|h| !h.is_empty())
        .collect();
    for h in &cleaned {
        if h.len() < 7 || !h.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(AppError::msg(format!("非法提交哈希：{h}")));
        }
    }
    if cleaned.is_empty() {
        return Err(AppError::msg("请至少选择一个提交"));
    }

    if cherry_pick_in_progress(path) {
        return Err(AppError::msg(
            "当前已有未完成的 cherry-pick，请先解决冲突后继续，或执行「中止 Cherry-pick」",
        ));
    }
    if working_tree_dirty(path)? {
        return Err(AppError::msg(
            "工作区有未提交改动，请先提交、贮藏或丢弃后再 cherry-pick",
        ));
    }

    let branch = current_branch(path).unwrap_or_else(|| "HEAD".into());

    // 拓扑/时间序：从旧到新
    let mut rev_args: Vec<&str> = vec!["rev-list", "--no-walk", "--reverse"];
    let owned: Vec<String> = cleaned.clone();
    for h in &owned {
        rev_args.push(h.as_str());
    }
    let ordered_out = run_git(path, &rev_args).map_err(|e| {
        AppError::msg(format!("无法解析所选提交：{e}"))
    })?;
    let ordered: Vec<String> = ordered_out
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    if ordered.is_empty() {
        return Err(AppError::msg("无法解析所选提交"));
    }

    let mut to_apply: Vec<String> = Vec::new();
    let mut skipped = 0usize;
    for hash in &ordered {
        if is_ancestor_of_head(path, hash)? {
            skipped += 1;
        } else {
            to_apply.push(hash.clone());
        }
    }

    if to_apply.is_empty() {
        return Ok(CherryPickResult {
            status: "noop".into(),
            message: format!(
                "所选 {} 个提交均已在当前分支历史中，已跳过",
                skipped
            ),
            applied: 0,
            skipped,
            conflict: false,
        });
    }

    let mut args: Vec<String> = vec!["cherry-pick".into()];
    args.extend(to_apply.iter().cloned());
    let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();

    match run_git(path, &arg_refs) {
        Ok(_) => {
            invalidate_status_cache(path);
            let applied = to_apply.len();
            let skip_note = if skipped > 0 {
                format!("，跳过已存在的 {skipped} 个")
            } else {
                String::new()
            };
            Ok(CherryPickResult {
                status: "ok".into(),
                message: format!(
                    "已将 {applied} 个提交 cherry-pick 到 {branch}{skip_note}"
                ),
                applied,
                skipped,
                conflict: false,
            })
        }
        Err(e) => {
            invalidate_status_cache(path);
            if cherry_pick_in_progress(path) {
                Ok(CherryPickResult {
                    status: "conflict".into(),
                    message: format!(
                        "Cherry-pick 到 {branch} 时出现冲突：{e}。请到 Changes 解决后继续，或中止本次操作。"
                    ),
                    applied: 0,
                    skipped,
                    conflict: true,
                })
            } else {
                Err(AppError::msg(format!("Cherry-pick 失败：{e}")))
            }
        }
    }
}

/// 中止进行中的 cherry-pick，恢复 cherry-pick 开始前的状态。
pub fn cherry_pick_abort(path: &Path) -> AppResult<String> {
    if !cherry_pick_in_progress(path) {
        return Err(AppError::msg("当前没有进行中的 cherry-pick"));
    }
    run_git(path, &["cherry-pick", "--abort"])?;
    invalidate_status_cache(path);
    Ok("已中止 cherry-pick".into())
}

/// 将当前分支（HEAD）重置到指定提交。
/// `mode`: `soft` | `mixed` | `hard`（与 `git reset` 一致）。
pub fn reset_to(path: &Path, commit: &str, mode: &str) -> AppResult<String> {
    let commit = commit.trim();
    if commit.len() < 7 || !commit.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(AppError::msg(format!("非法提交哈希：{commit}")));
    }

    let mode = mode.trim().to_ascii_lowercase();
    let flag = match mode.as_str() {
        "soft" => "--soft",
        "hard" => "--hard",
        "mixed" => "--mixed",
        _ => {
            return Err(AppError::msg(
                "重置模式无效，请使用 soft / mixed / hard",
            ));
        }
    };

    // 解析为完整 hash，确认对象存在
    let full = run_git(path, &["rev-parse", "--verify", &format!("{commit}^{{commit}}")])
        .map_err(|e| AppError::msg(format!("无法解析提交 {commit}：{e}")))?;
    let full = full.trim();
    let short = if full.len() >= 7 { &full[..7] } else { full };

    let head = run_git(path, &["rev-parse", "HEAD"])?;
    if head.trim() == full {
        return Ok(format!("HEAD 已在 {short}，无需重置"));
    }

    if cherry_pick_in_progress(path) {
        return Err(AppError::msg(
            "当前有未完成的 cherry-pick，请先完成或中止后再重置",
        ));
    }

    let branch = current_branch(path).unwrap_or_else(|| "HEAD".into());
    run_git(path, &["reset", flag, full])?;
    invalidate_status_cache(path);

    let mode_label = match mode.as_str() {
        "soft" => "Soft（保留暂存区与工作区）",
        "hard" => "Hard（丢弃暂存区与工作区）",
        _ => "Mixed（保留工作区，重置暂存区）",
    };
    Ok(format!(
        "已将 {branch} 以 {mode_label} 重置到 {short}"
    ))
}

fn working_tree_dirty(path: &Path) -> AppResult<bool> {
    let out = run_git(path, &["status", "--porcelain"])?;
    Ok(!out.trim().is_empty())
}

fn cherry_pick_in_progress(path: &Path) -> bool {
    run_git(path, &["rev-parse", "-q", "--verify", "CHERRY_PICK_HEAD"]).is_ok()
}

fn is_ancestor_of_head(path: &Path, hash: &str) -> AppResult<bool> {
    use std::process::Command;
    let output = Command::new("git")
        .args(["--no-pager", "merge-base", "--is-ancestor", hash, "HEAD"])
        .current_dir(path)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map_err(|e| AppError::msg(format!("无法执行 git：{e}")))?;
    match output.status.code() {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            Err(AppError::msg(if stderr.is_empty() {
                format!("无法判断 {hash} 是否已在当前分支")
            } else {
                stderr
            }))
        }
    }
}

/// 单条 `git log --format` 记录的分隔格式（subject/author 可含制表符）。
const COMMIT_LOG_FMT: &str = "%H%x1f%h%x1f%s%x1f%an%x1f%ar%x1f%P";

fn parse_commit_log_line(line: &str) -> Option<CommitItem> {
    let parts: Vec<&str> = line.split('\u{1f}').collect();
    if parts.len() < 5 {
        return None;
    }
    let parents = if parts.len() >= 6 && !parts[5].is_empty() {
        parts[5]
            .split_whitespace()
            .map(|s| s.to_string())
            .collect()
    } else {
        Vec::new()
    };
    Some(CommitItem {
        hash: parts[0].into(),
        short_hash: parts[1].into(),
        subject: parts[2].into(),
        author: parts[3].into(),
        relative_time: parts[4].into(),
        parents,
    })
}

/// 列出提交历史。`git_ref` 为主线；`extra_refs` 为对比分支，一并纳入 `git log` 以便图中出现各 tip。
/// `ensure_hashes`：若某哈希不在结果中（如深分叉的 merge-base），追加单条 log，保证锚点可见。
pub fn list_commits(
    path: &Path,
    limit: usize,
    offset: usize,
    git_ref: Option<&str>,
    extra_refs: &[String],
    ensure_hashes: &[String],
) -> AppResult<Vec<CommitItem>> {
    let limit_arg = format!("-n{limit}");
    let offset_arg = format!("--skip={offset}");
    let format_arg = format!("--format={COMMIT_LOG_FMT}");

    let mut owned: Vec<String> = Vec::new();
    if let Some(r) = git_ref.map(str::trim).filter(|s| !s.is_empty()) {
        owned.push(r.to_string());
    }
    for r in extra_refs {
        let t = r.trim();
        if t.is_empty() {
            continue;
        }
        if owned.iter().any(|x| x == t) {
            continue;
        }
        owned.push(t.to_string());
    }

    let output = if owned.is_empty() {
        run_git(path, &["log", &limit_arg, &offset_arg, &format_arg])?
    } else {
        let mut args: Vec<&str> = vec!["log", &limit_arg, &offset_arg, &format_arg];
        for r in &owned {
            args.push(r.as_str());
        }
        // `--` keeps revs out of pathspec ambiguity
        args.push("--");
        run_git(path, &args)?
    };
    let mut items = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for line in output.lines() {
        if let Some(item) = parse_commit_log_line(line) {
            seen.insert(item.hash.clone());
            items.push(item);
        }
    }

    for raw in ensure_hashes {
        let hash = raw.trim();
        if hash.is_empty() || seen.contains(hash) {
            continue;
        }
        let one = format!("--format={COMMIT_LOG_FMT}");
        match run_git(path, &["log", "-n1", &one, hash, "--"]) {
            Ok(out) => {
                if let Some(line) = out.lines().next() {
                    if let Some(item) = parse_commit_log_line(line) {
                        seen.insert(item.hash.clone());
                        items.push(item);
                    }
                }
            }
            Err(_) => continue,
        }
    }

    Ok(items)
}

const MAX_COMPARE_REFS: usize = 5;
/// 单侧独有提交哈希上限，足够覆盖列表窗口着色。
const MAX_EXCLUSIVE_HASHES: usize = 300;

/// 解析当前分支相对各对比分支的 tip / ahead / behind / merge-base / 独有提交集。
pub fn compare_refs(
    path: &Path,
    head: &str,
    bases: &[String],
) -> AppResult<crate::models::BranchComparePayload> {
    let head = head.trim();
    if head.is_empty() {
        return Err(AppError::msg("当前分支名为空"));
    }
    let head_tip = run_git(path, &["rev-parse", "--verify", head])?
        .trim()
        .to_string();
    if head_tip.is_empty() {
        return Err(AppError::msg(format!("无法解析分支 tip：{head}")));
    }

    let mut refs = Vec::new();
    for base in bases.iter().take(MAX_COMPARE_REFS) {
        let name = base.trim();
        if name.is_empty() || name == head {
            continue;
        }
        let tip = match run_git(path, &["rev-parse", "--verify", name]) {
            Ok(s) => s.trim().to_string(),
            Err(_) => continue,
        };
        if tip.is_empty() {
            continue;
        }
        let range = format!("{name}...{head}");
        let (behind, ahead) = match run_git(
            path,
            &["rev-list", "--left-right", "--count", &range],
        ) {
            Ok(s) => parse_left_right_count(&s),
            Err(_) => (0, 0),
        };
        let merge_base = run_git(path, &["merge-base", head, name])
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let (behind_hashes, ahead_hashes) = match run_git(
            path,
            &["rev-list", "--left-right", &range],
        ) {
            Ok(s) => parse_left_right_hashes(&s, MAX_EXCLUSIVE_HASHES),
            Err(_) => (Vec::new(), Vec::new()),
        };
        refs.push(crate::models::CompareRefInfo {
            name: name.to_string(),
            tip,
            ahead,
            behind,
            merge_base,
            ahead_hashes,
            behind_hashes,
        });
    }

    Ok(crate::models::BranchComparePayload { head_tip, refs })
}

fn parse_left_right_count(raw: &str) -> (u32, u32) {
    let line = raw.trim();
    let mut parts = line.split_whitespace();
    let left = parts
        .next()
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(0);
    let right = parts
        .next()
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(0);
    (left, right)
}

/// 解析 `rev-list --left-right A...B`：`<` = 仅 A（behind），`>` = 仅 B（ahead）。
fn parse_left_right_hashes(raw: &str, cap: usize) -> (Vec<String>, Vec<String>) {
    let mut left = Vec::new();
    let mut right = Vec::new();
    for line in raw.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let (mark, hash) = line.split_at(1);
        let hash = hash.trim();
        if hash.is_empty() {
            continue;
        }
        match mark {
            "<" if left.len() < cap => left.push(hash.to_string()),
            ">" if right.len() < cap => right.push(hash.to_string()),
            _ => {}
        }
    }
    (left, right)
}

/// 列出 reflog。`git_ref` 为空时使用 `HEAD`。
pub fn list_reflog(path: &Path, limit: usize, git_ref: Option<&str>) -> AppResult<Vec<ReflogEntry>> {
    let limit = limit.clamp(1, 500);
    let r = git_ref.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("HEAD");
    // %gd=短选择器 %gs=reflog 说明 %cr=相对时间 %s=目标提交标题
    let fmt = "%H%x1f%h%x1f%gd%x1f%gs%x1f%cr%x1f%s";
    let limit_arg = format!("-n{limit}");
    let format_arg = format!("--format={fmt}");
    let output = run_git(path, &["reflog", "show", &limit_arg, &format_arg, r])?;

    let mut items = Vec::new();
    for line in output.lines() {
        let parts: Vec<&str> = line.split('\u{1f}').collect();
        if parts.len() < 5 {
            continue;
        }
        let selector = parts[2].to_string();
        let index = parse_reflog_index(&selector).unwrap_or(items.len() as u32);
        items.push(ReflogEntry {
            hash: parts[0].into(),
            short_hash: parts[1].into(),
            selector,
            index,
            action: parts[3].into(),
            relative_time: parts[4].into(),
            subject: parts.get(5).unwrap_or(&"").to_string(),
        });
    }
    Ok(items)
}

fn parse_reflog_index(selector: &str) -> Option<u32> {
    // HEAD@{12} / refs/heads/main@{0}
    let start = selector.rfind("@{")?;
    let rest = &selector[start + 2..];
    let end = rest.find('}')?;
    rest[..end].parse().ok()
}

pub fn show_commit_diff(path: &Path, hash: &str, include_patch: bool) -> AppResult<String> {
    if include_patch {
        run_git(path, &["show", "--stat", "--patch", "--format=fuller", hash])
    } else {
        // 摘要：元信息 + 文件统计，不含逐行 patch，适合列表旁抽屉懒加载
        run_git(
            path,
            &[
                "show",
                "--numstat",
                "-z",
                "--shortstat",
                "--diff-merges=first-parent",
                "--format=fuller",
                hash,
                "--",
            ],
        )
    }
}

/// 读取路径上的 mtime（毫秒）与 size；文件不存在时返回错误。
fn fingerprint_of(full: &Path) -> AppResult<crate::models::WorktreeFileFingerprint> {
    let meta = fs::metadata(full)?;
    if meta.is_dir() {
        return Err(AppError::msg("目标是目录"));
    }
    let mtime_ms = meta
        .modified()
        .map_err(|e| AppError::msg(format!("无法读取修改时间：{e}")))?
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    Ok(crate::models::WorktreeFileFingerprint {
        mtime_ms,
        size: meta.len(),
    })
}

/// 仅探测工作区文件指纹，不读正文（供打开文件后的新鲜度轮询）。
pub fn stat_worktree_file(
    path: &Path,
    rel: &str,
) -> AppResult<crate::models::WorktreeFileFingerprint> {
    let full = resolve_under(path, rel)?;
    fingerprint_of(&full)
}

/// 读取工作区文件正文与指纹；超限时截断正文并置 `truncated`。
pub fn read_file(
    path: &Path,
    rel: &str,
    max_bytes: usize,
) -> AppResult<crate::models::WorktreeFileRead> {
    let full = resolve_under(path, rel)?;
    if full.is_dir() {
        return Err(AppError::msg("目标是目录"));
    }
    let fp = fingerprint_of(&full)?;
    let data = fs::read(&full)?;
    let truncated = data.len() > max_bytes;
    let slice = if truncated { &data[..max_bytes] } else { &data[..] };
    let content = String::from_utf8_lossy(slice).into_owned();
    Ok(crate::models::WorktreeFileRead {
        content,
        mtime_ms: fp.mtime_ms,
        size: fp.size,
        truncated,
    })
}

const WRITE_FILE_MAX_BYTES: usize = 2_000_000;

/// 外部已改磁盘内容时的条件写冲突前缀（前端据此识别，勿改文案前缀）。
pub const FILE_STALE_PREFIX: &str = "FILE_STALE:";

/// 将内容写入工作区相对路径；若提供 `expected` 则按指纹条件写入。
/// 成功返回写入后的新指纹；可选随后 `git add`。
pub fn write_worktree_file(
    path: &Path,
    rel: &str,
    content: &str,
    stage: bool,
    expected: Option<&crate::models::WorktreeFileFingerprint>,
) -> AppResult<crate::models::WorktreeFileFingerprint> {
    let rel = rel.trim().replace('\\', "/");
    if rel.is_empty() {
        return Err(AppError::msg("文件路径为空"));
    }
    if content.len() > WRITE_FILE_MAX_BYTES {
        return Err(AppError::msg(format!(
            "内容过大（>{} bytes）",
            WRITE_FILE_MAX_BYTES
        )));
    }
    let full = resolve_under_for_write(path, &rel)?;
    if full.is_dir() {
        return Err(AppError::msg("目标是目录"));
    }
    if let Some(exp) = expected {
        if !full.exists() {
            return Err(AppError::msg(format!(
                "{FILE_STALE_PREFIX}文件已被删除或移走"
            )));
        }
        let current = fingerprint_of(&full)?;
        if current != *exp {
            return Err(AppError::msg(format!(
                "{FILE_STALE_PREFIX}文件已被外部修改"
            )));
        }
    }
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent).map_err(|e| AppError::msg(format!("无法创建目录：{e}")))?;
    }
    fs::write(&full, content).map_err(|e| AppError::msg(format!("写入失败：{e}")))?;
    invalidate_status_cache(path);
    if stage {
        stage_files(path, &[rel])?;
    }
    fingerprint_of(&full)
}

fn resolve_under_for_write(root: &Path, rel: &str) -> AppResult<PathBuf> {
    let rel_path = Path::new(rel);
    if rel_path.is_absolute() || rel.split('/').any(|p| p == "..") {
        return Err(AppError::msg("路径越界"));
    }
    let full = root.join(rel_path);
    let root_c = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let parent = full.parent().unwrap_or(root);
    let parent_c = if parent.exists() {
        parent.canonicalize().unwrap_or_else(|_| parent.to_path_buf())
    } else {
        // Walk up to an existing ancestor under root.
        let mut cur = parent.to_path_buf();
        while !cur.exists() {
            if let Some(p) = cur.parent() {
                cur = p.to_path_buf();
            } else {
                break;
            }
        }
        cur.canonicalize().unwrap_or(cur)
    };
    if !parent_c.starts_with(&root_c) {
        return Err(AppError::msg("路径越界"));
    }
    Ok(full)
}

/// 列出仓库内已跟踪与未忽略的未跟踪文件（相对路径，POSIX 分隔符）。
pub fn list_project_files(path: &Path) -> AppResult<Vec<String>> {
    let raw = run_git(path, &["ls-files", "-co", "--exclude-standard"])?;
    let mut paths: Vec<String> = raw
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(|l| l.replace('\\', "/"))
        .collect();
    paths.sort();
    paths.dedup();
    Ok(paths)
}

const DEFAULT_GREP_MAX_HITS: usize = 500;
const GREP_QUERY_MAX_LEN: usize = 200;

/// 在工作树中搜索正文；使用 `git grep`，尊重 `.gitignore`。
pub fn grep_content(
    path: &Path,
    query: &str,
    case_sensitive: bool,
    use_regex: bool,
    max_hits: Option<usize>,
) -> AppResult<GrepPayload> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(GrepPayload {
            hits: Vec::new(),
            truncated: false,
            query: String::new(),
        });
    }
    if q.len() > GREP_QUERY_MAX_LEN {
        return Err(AppError::msg(format!(
            "搜索词过长（最多 {GREP_QUERY_MAX_LEN} 字符）"
        )));
    }
    let limit = max_hits
        .unwrap_or(DEFAULT_GREP_MAX_HITS)
        .clamp(1, 5_000);

    let mut args: Vec<&str> = vec!["grep", "-nI", "--no-color"];
    if !case_sensitive {
        args.push("-i");
    }
    if use_regex {
        args.push("-E");
    } else {
        args.push("-F");
    }
    args.push("-e");
    args.push(q);
    // 未跟踪文件也搜（仍排除 ignore）；旧版 git 无此选项则回退
    args.push("--untracked");

    // git grep：0=有匹配，1=无匹配
    let raw = match run_git_ok_codes(path, &args, &[0, 1]) {
        Ok(s) => s,
        Err(e) => {
            let msg = e.to_string();
            if msg.contains("untracked") || msg.contains("unknown option") {
                args.pop(); // drop --untracked
                run_git_ok_codes(path, &args, &[0, 1])?
            } else {
                return Err(e);
            }
        }
    };
    let mut hits = Vec::new();
    let mut truncated = false;
    for line in raw.lines() {
        if hits.len() >= limit {
            truncated = true;
            break;
        }
        if let Some(hit) = parse_grep_line(line) {
            hits.push(hit);
        }
    }
    Ok(GrepPayload {
        hits,
        truncated,
        query: q.to_string(),
    })
}

/// 解析 `path:line:text`（路径中可能含冒号时取首个 `:数字:`）。
fn parse_grep_line(line: &str) -> Option<GrepHit> {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b':' {
            let path = &line[..i];
            let rest = &line[i + 1..];
            if let Some((num, text)) = rest.split_once(':') {
                if let Ok(n) = num.parse::<u32>() {
                    if n > 0 && !path.is_empty() {
                        return Some(GrepHit {
                            path: path.replace('\\', "/"),
                            line: n,
                            text: text.to_string(),
                        });
                    }
                }
            }
        }
        i += 1;
    }
    None
}

pub fn list_tree(path: &Path, rel: &str) -> AppResult<Vec<TreeNode>> {
    let dir = if rel.is_empty() {
        path.to_path_buf()
    } else {
        resolve_under(path, rel)?
    };
    if !dir.is_dir() {
        return Err(AppError::msg("不是目录"));
    }

    let status_map = porcelain_map(path)?;
    let mut nodes = Vec::new();
    for entry in fs::read_dir(&dir)?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".git" || name == "node_modules" || name == "target" {
            continue;
        }
        let full = entry.path();
        let rel_path = full
            .strip_prefix(path)
            .unwrap_or(&full)
            .to_string_lossy()
            .replace('\\', "/");
        let git_status = status_map.get(&rel_path).cloned();
        nodes.push(TreeNode {
            name,
            path: rel_path,
            is_dir: full.is_dir(),
            git_status,
            children: None,
        });
    }
    nodes.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
    Ok(nodes)
}

fn porcelain_map(path: &Path) -> AppResult<HashMap<String, String>> {
    if let Some(cached) = cached_status_map(path) {
        return Ok(cached);
    }
    let porcelain = run_git(path, &["status", "--porcelain=v1", "-uall"]).unwrap_or_default();
    let map = parse_porcelain_map(&porcelain);
    store_status_cache(path, map.clone());
    Ok(map)
}

fn parse_porcelain_map(porcelain: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in porcelain.lines() {
        if line.len() < 3 {
            continue;
        }
        let code = status_letter(line.as_bytes()[0] as char);
        let code = if code == "M" && line.as_bytes()[1] as char != ' ' {
            status_letter(line.as_bytes()[1] as char)
        } else if line.starts_with("??") {
            "U".into()
        } else {
            code
        };
        let p = normalize_status_path(&line[3..]);
        map.insert(p, code);
    }
    map
}

fn resolve_under(root: &Path, rel: &str) -> AppResult<PathBuf> {
    let full = root.join(rel);
    let full = full.canonicalize().unwrap_or(full);
    let root_c = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    if !full.starts_with(&root_c) {
        return Err(AppError::msg("路径越界"));
    }
    Ok(full)
}

pub fn staged_diff_for_ai(path: &Path, max_chars: usize) -> AppResult<String> {
    let diff = run_git(path, &["diff", "--cached", "--no-color"])?;
    if diff.is_empty() {
        return Err(AppError::msg("没有已暂存的变更，请先 Stage 文件"));
    }
    if diff.len() <= max_chars {
        return Ok(diff);
    }
    // 按字符边界截断，避免切在 UTF-8 中间导致 panic，进而让前端一直转圈。
    let mut end = max_chars.min(diff.len());
    while end > 0 && !diff.is_char_boundary(end) {
        end -= 1;
    }
    Ok(format!(
        "{}\n\n…(diff truncated at {} chars)",
        &diff[..end],
        max_chars
    ))
}

/// 解析 `git blame --porcelain`，按 commit 去重并合并连续行区间。
pub fn blame_file(path: &Path, rel: &str) -> AppResult<BlamePayload> {
    let _ = resolve_under(path, rel)?;
    // --porcelain（非 line-porcelain）：组内只输出一次元数据，体积更小、解析更快
    let raw = run_git(path, &["blame", "--porcelain", "--", rel])?;

    let mut commits: HashMap<String, BlameCommitInfo> = HashMap::new();
    let mut ranges: Vec<BlameRange> = Vec::new();

    let mut commit = String::new();
    let mut author = String::new();
    let mut author_time: i64 = 0;
    let mut summary = String::new();
    let mut final_line: u32 = 0;

    for line in raw.lines() {
        if line.starts_with('\t') {
            if commit.is_empty() {
                continue;
            }
            commits.entry(commit.clone()).or_insert_with(|| {
                let short = if commit.len() >= 8 {
                    commit[..8].to_string()
                } else {
                    commit.clone()
                };
                BlameCommitInfo {
                    author: author.clone(),
                    time: format_blame_time(author_time),
                    summary: summary.clone(),
                    short_commit: short,
                }
            });

            match ranges.last_mut() {
                Some(last) if last.commit == commit && last.end + 1 == final_line => {
                    last.end = final_line;
                }
                _ => {
                    ranges.push(BlameRange {
                        start: final_line,
                        end: final_line,
                        commit: commit.clone(),
                    });
                }
            }
            continue;
        }

        // header: <hash> <orig> <final> [<num>]
        let mut parts = line.split_whitespace();
        let hash = parts.next().unwrap_or("");
        let _orig = parts.next();
        let final_s = parts.next();
        if hash.len() >= 7
            && hash.chars().all(|c| c.is_ascii_hexdigit())
            && final_s.is_some_and(|s| s.chars().all(|c| c.is_ascii_digit()))
        {
            commit = hash.to_string();
            final_line = final_s.and_then(|s| s.parse().ok()).unwrap_or(final_line);
            continue;
        }

        if let Some(rest) = line.strip_prefix("author ") {
            author = rest.to_string();
        } else if let Some(rest) = line.strip_prefix("author-time ") {
            author_time = rest.parse().unwrap_or(0);
        } else if let Some(rest) = line.strip_prefix("summary ") {
            summary = rest.to_string();
        }
    }

    Ok(BlamePayload { commits, ranges })
}

/// 列出触及某文件（或行范围）的提交，供 Files 视图排查历史变更。
///
/// - 无行范围：`git log --follow -- <rel>`
/// - 有行范围：`git log -L start,end:rel`（与 `--follow` 互斥）
pub fn list_file_history(
    path: &Path,
    rel: &str,
    limit: usize,
    line_start: Option<u32>,
    line_end: Option<u32>,
) -> AppResult<Vec<CommitItem>> {
    let _ = resolve_under(path, rel)?;
    let rel = rel.trim().replace('\\', "/");
    if rel.is_empty() {
        return Err(AppError::msg("文件路径为空"));
    }
    let limit = limit.clamp(1, 500);
    let limit_arg = format!("-n{limit}");
    let fmt = "%H%x1f%h%x1f%s%x1f%an%x1f%ar%x1f%P";
    let format_arg = format!("--format={fmt}");

    let output = match (line_start, line_end) {
        (Some(start), Some(end)) => {
            let (lo, hi) = if start <= end {
                (start, end)
            } else {
                (end, start)
            };
            if lo == 0 {
                return Err(AppError::msg("行号无效"));
            }
            let range_arg = format!("-L{lo},{hi}:{rel}");
            // `-s` 只保留提交元数据；`-L` 与 `--follow` 不能同用
            run_git(
                path,
                &["log", "-s", &limit_arg, &format_arg, &range_arg],
            )?
        }
        _ => run_git(
            path,
            &[
                "log",
                &limit_arg,
                &format_arg,
                "--follow",
                "--",
                rel.as_str(),
            ],
        )?,
    };

    let mut items = Vec::new();
    for line in output.lines() {
        let parts: Vec<&str> = line.split('\u{1f}').collect();
        if parts.len() < 5 {
            continue;
        }
        let parents = if parts.len() >= 6 && !parts[5].is_empty() {
            parts[5]
                .split_whitespace()
                .map(|s| s.to_string())
                .collect()
        } else {
            Vec::new()
        };
        items.push(CommitItem {
            hash: parts[0].into(),
            short_hash: parts[1].into(),
            subject: parts[2].into(),
            author: parts[3].into(),
            relative_time: parts[4].into(),
            parents,
        });
    }
    Ok(items)
}

fn format_blame_time(ts: i64) -> String {
    if ts <= 0 {
        return String::new();
    }
    // YYYY-MM-DD — enough for JetBrains-like density; avoid chrono dep
    let days = ts / 86_400;
    // civil from days since 1970-01-01 (Howard Hinnant algorithm, simplified)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

#[cfg(test)]
mod tests {
    use super::{list_commits, rebase_done_line_is_message_stop, validate_remote_branch_delete};
    use std::path::Path;
    use std::process::Command;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TestRepo(std::path::PathBuf);

    impl Drop for TestRepo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn git(path: &Path, args: &[&str]) {
        let status = Command::new("git")
            .current_dir(path)
            .args(args)
            .status()
            .expect("git should start");
        assert!(status.success(), "git command failed: {args:?}");
    }

    fn repo_with_commits(count: usize) -> TestRepo {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock should be after epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "git-prism-pagination-{}-{nonce}",
            std::process::id()
        ));
        std::fs::create_dir_all(&path).expect("temp repo directory should be created");
        git(&path, &["init", "-q"]);
        git(&path, &["config", "user.name", "Git Prism Test"]);
        git(&path, &["config", "user.email", "git-prism@example.invalid"]);
        for index in 0..count {
            git(
                &path,
                &["commit", "-q", "--allow-empty", "-m", &format!("commit {index}")],
            );
        }
        TestRepo(path)
    }

    #[test]
    fn reword_preserves_tree_index_worktree_and_full_message() {
        let repo = repo_with_commits(2);
        let read = |args: &[&str]| crate::git_cli::run_git(&repo.0, args).unwrap();
        let head = read(&["rev-parse", "HEAD"]).trim().to_string();
        let branch = read(&["symbolic-ref", "--short", "HEAD"]).trim().to_string();
        let tree = read(&["rev-parse", "HEAD^{tree}"]);
        let metadata = read(&["log", "-1", "--format=%P%n%an%n%ae%n%aI"]);
        std::fs::write(repo.0.join("file.txt"), "staged content").unwrap();
        git(&repo.0, &["add", "file.txt"]);
        std::fs::write(repo.0.join("file.txt"), "unstaged content").unwrap();
        let index = read(&["ls-files", "--stage"]);
        let status = read(&["status", "--porcelain=v1"]);
        let message = "新的标题\n\n完整正文\n第二行";
        super::reword_head_commit(&repo.0, &head, &branch, message).unwrap();
        let new_head = read(&["rev-parse", "HEAD"]).trim().to_string();
        assert_ne!(head, new_head);
        assert_eq!(read(&["rev-parse", "HEAD^{tree}"]), tree);
        assert_eq!(read(&["log", "-1", "--format=%P%n%an%n%ae%n%aI"]), metadata);
        assert_eq!(read(&["ls-files", "--stage"]), index);
        assert_eq!(read(&["status", "--porcelain=v1"]), status);
        assert_eq!(std::fs::read_to_string(repo.0.join("file.txt")).unwrap(), "unstaged content");
        assert_eq!(super::head_commit_message(&repo.0, &new_head, &branch).unwrap().trim_end(), message);
    }

    #[test]
    fn unstage_files_without_head_keeps_worktree_files() {
        let repo = repo_with_commits(0);
        std::fs::write(repo.0.join("file.txt"), "staged content").unwrap();
        git(&repo.0, &["add", "file.txt"]);

        super::unstage_files(&repo.0, &["file.txt".into()]).unwrap();

        let status = crate::git_cli::run_git(&repo.0, &["status", "--porcelain=v1"]).unwrap();
        assert_eq!(status.trim(), "?? file.txt");
        assert_eq!(
            std::fs::read_to_string(repo.0.join("file.txt")).unwrap(),
            "staged content"
        );
        assert!(crate::git_cli::run_git(
            &repo.0,
            &["ls-files", "--error-unmatch", "file.txt"]
        )
        .is_err());
    }

    #[test]
    fn reword_rejects_empty_message_stale_head_and_changed_branch() {
        let repo = repo_with_commits(1);
        let head = crate::git_cli::run_git(&repo.0, &["rev-parse", "HEAD"]).unwrap();
        let branch = crate::git_cli::run_git(&repo.0, &["symbolic-ref", "--short", "HEAD"]).unwrap();
        assert!(super::reword_head_commit(&repo.0, head.trim(), branch.trim(), " \n ").is_err());
        git(&repo.0, &["checkout", "-q", "-b", "other"]);
        assert!(super::reword_head_commit(&repo.0, head.trim(), branch.trim(), "wrong branch").is_err());
        git(&repo.0, &["commit", "-q", "--allow-empty", "-m", "new tip"]);
        assert!(super::reword_head_commit(&repo.0, head.trim(), "other", "stale").is_err());
        assert_eq!(crate::git_cli::run_git(&repo.0, &["log", "-1", "--format=%s"]).unwrap().trim(), "new tip");
    }

    #[test]
    fn reword_rejects_detached_head_and_in_progress_merge() {
        let repo = repo_with_commits(1);
        let head = crate::git_cli::run_git(&repo.0, &["rev-parse", "HEAD"]).unwrap();
        let branch = crate::git_cli::run_git(&repo.0, &["symbolic-ref", "--short", "HEAD"]).unwrap();
        std::fs::write(repo.0.join(".git/MERGE_HEAD"), &head).unwrap();
        assert!(super::reword_head_commit(&repo.0, head.trim(), branch.trim(), "merge").is_err());
        std::fs::remove_file(repo.0.join(".git/MERGE_HEAD")).unwrap();
        git(&repo.0, &["checkout", "-q", "--detach"]);
        assert!(super::head_commit_message(&repo.0, head.trim(), branch.trim()).is_err());
    }

    #[test]
    fn list_commits_pages_with_offset_without_overlap() {
        let repo = repo_with_commits(12);
        let first = list_commits(&repo.0, 5, 0, Some("HEAD"), &[], &[]).unwrap();
        let second = list_commits(&repo.0, 5, 5, Some("HEAD"), &[], &[]).unwrap();

        assert_eq!(first.len(), 5);
        assert_eq!(second.len(), 5);
        assert_eq!(first[0].subject, "commit 11");
        assert_eq!(first[4].subject, "commit 7");
        assert_eq!(second[0].subject, "commit 6");
        assert!(first.iter().all(|a| second.iter().all(|b| a.hash != b.hash)));
    }

    #[test]
    fn validates_remote_branch_delete_targets() {
        assert!(validate_remote_branch_delete("origin", "feature/cleanup").is_ok());
        assert!(validate_remote_branch_delete("company-mirror", "fix/push-error").is_ok());
        assert!(validate_remote_branch_delete("", "feature/x").is_err());
        assert!(validate_remote_branch_delete("origin/team", "feature/x").is_err());
        assert!(validate_remote_branch_delete("-origin", "feature/x").is_err());
        assert!(validate_remote_branch_delete("origin", "-delete").is_err());
        assert!(validate_remote_branch_delete("origin", "feature/../main").is_err());
    }

    #[test]
    fn pick_and_edit_are_not_message_stops() {
        assert!(!rebase_done_line_is_message_stop("pick abc123 subject"));
        assert!(!rebase_done_line_is_message_stop("p abc123 subject"));
        assert!(!rebase_done_line_is_message_stop("edit abc123 subject"));
        assert!(!rebase_done_line_is_message_stop("fixup abc123 subject"));
    }

    #[test]
    fn reword_squash_and_fixup_c_are_message_stops() {
        assert!(rebase_done_line_is_message_stop("reword abc123 subject"));
        assert!(rebase_done_line_is_message_stop("r abc123 subject"));
        assert!(rebase_done_line_is_message_stop("squash abc123 subject"));
        assert!(rebase_done_line_is_message_stop("s abc123 subject"));
        assert!(rebase_done_line_is_message_stop("fixup -C abc123 subject"));
        assert!(rebase_done_line_is_message_stop("f -c abc123 subject"));
    }

    #[test]
    fn parses_todo_picks_and_skips_exec() {
        let text = "\
pick abcdef0 first
reword 1234567 second
exec echo hi
fixup -C 89abcde third
drop deadbeef gone
";
        let picks = super::parse_todo_picks(text);
        assert_eq!(
            picks,
            vec![
                ("abcdef0".into(), "first".into()),
                ("1234567".into(), "second".into()),
                ("89abcde".into(), "third".into()),
            ]
        );
    }

    #[test]
    fn parses_merge_tree_name_only() {
        let out = "0123456789abcdef0123456789abcdef01234567\nsrc/a.ts\nsrc/b.ts\n";
        let (tree, files) = super::parse_merge_tree_name_only(out).unwrap();
        assert_eq!(tree, "0123456789abcdef0123456789abcdef01234567");
        assert_eq!(files, vec!["src/a.ts", "src/b.ts"]);
    }
}
