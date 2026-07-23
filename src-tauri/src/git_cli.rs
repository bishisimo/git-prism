use crate::error::{AppError, AppResult};
use std::path::Path;
use std::process::Command;

pub fn run_git(cwd: &Path, args: &[&str]) -> AppResult<String> {
    run_git_ok_codes(cwd, args, &[0])
}

/// 执行 git；退出码落在 `ok_codes` 内视为成功（如 `git grep` 无匹配时为 1）。
pub fn run_git_ok_codes(cwd: &Path, args: &[&str], ok_codes: &[i32]) -> AppResult<String> {
    let output = Command::new("git")
        .args(["--no-pager"])
        .args(args)
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat")
        .output()
        .map_err(|e| AppError::msg(format!("无法执行 git：{e}")))?;

    let code = output.status.code().unwrap_or(-1);
    if ok_codes.contains(&code) {
        return Ok(String::from_utf8_lossy(&output.stdout).trim_end().to_string());
    }

    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    Err(AppError::msg(if stderr.is_empty() {
        format!("git {:?} 失败 (exit {code})", args)
    } else {
        stderr
    }))
}

/// 向 git 标准输入写入内容（如 `git apply`）。
pub fn run_git_with_stdin(cwd: &Path, args: &[&str], stdin: &str) -> AppResult<String> {
    use std::io::Write;
    use std::process::Stdio;
    let mut child = Command::new("git")
        .args(["--no-pager"])
        .args(args)
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::msg(format!("无法执行 git：{e}")))?;
    if let Some(mut inp) = child.stdin.take() {
        inp.write_all(stdin.as_bytes())
            .map_err(|e| AppError::msg(format!("写入 git stdin 失败：{e}")))?;
    }
    let output = child
        .wait_with_output()
        .map_err(|e| AppError::msg(format!("等待 git 失败：{e}")))?;
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).trim_end().to_string());
    }
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    Err(AppError::msg(if stderr.is_empty() {
        format!("git {:?} 失败", args)
    } else {
        stderr
    }))
}

/// 该路径是否为独立的 Git 工作树根（主工作树或 worktree），而非仓库内的普通子目录。
pub fn is_git_toplevel(path: &Path) -> bool {
    // 工作树根必有 `.git`（目录或 worktree 的 gitfile）；普通子目录没有，可跳过 git 调用
    if !path.join(".git").exists() {
        return false;
    }
    let Ok(toplevel) = run_git(path, &["rev-parse", "--path-format=absolute", "--show-toplevel"]) else {
        return false;
    };
    let top = Path::new(&toplevel);
    let top = top.canonicalize().unwrap_or_else(|_| top.to_path_buf());
    let here = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    top == here
}

pub fn git_common_dir(path: &Path) -> Option<String> {
    run_git(path, &["rev-parse", "--path-format=absolute", "--git-common-dir"]).ok()
}

pub fn current_branch(path: &Path) -> Option<String> {
    if let Ok(b) = run_git(path, &["branch", "--show-current"]) {
        if !b.is_empty() {
            return Some(b);
        }
    }
    run_git(path, &["rev-parse", "--short", "HEAD"]).ok()
}

pub fn is_worktree(path: &Path) -> bool {
    let Ok(git_dir) = run_git(path, &["rev-parse", "--path-format=absolute", "--git-dir"]) else {
        return false;
    };
    let p = Path::new(&git_dir);
    p.components().any(|c| c.as_os_str() == "worktrees") || path.join(".git").is_file()
}
