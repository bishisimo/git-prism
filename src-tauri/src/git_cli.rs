use crate::error::{AppError, AppResult};
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

pub fn run_git(cwd: &Path, args: &[&str]) -> AppResult<String> {
    run_git_ok_codes(cwd, args, &[0])
}

/// 执行可能访问远程的 git 命令；读取设置中的超时并在超时后杀掉进程。
pub fn run_git_network(cwd: &Path, args: &[&str]) -> AppResult<String> {
    let secs = crate::settings::load_settings()
        .map(|s| s.git.remote_timeout_secs)
        .unwrap_or(120)
        .clamp(5, 600);
    run_git_timeout(cwd, args, &[0], secs)
}

/// 执行 git；退出码落在 `ok_codes` 内视为成功（如 `git grep` 无匹配时为 1）。
pub fn run_git_ok_codes(cwd: &Path, args: &[&str], ok_codes: &[i32]) -> AppResult<String> {
    run_git_env(cwd, args, ok_codes, &[])
}

/// 执行 git 且不打开编辑器（`rebase`/`cherry-pick --continue`、`commit --no-edit`）。
/// 通过 `GIT_EDITOR` / `GIT_SEQUENCE_EDITOR` 生效，避免继承到交互式编辑器。
pub fn run_git_no_editor(cwd: &Path, args: &[&str]) -> AppResult<String> {
    run_git_env(
        cwd,
        args,
        &[0],
        &[("GIT_EDITOR", "true"), ("GIT_SEQUENCE_EDITOR", "true")],
    )
}

fn run_git_env(
    cwd: &Path,
    args: &[&str],
    ok_codes: &[i32],
    extra_env: &[(&str, &str)],
) -> AppResult<String> {
    let mut cmd = Command::new("git");
    cmd.args(["-c", "core.quotepath=false", "--no-pager"])
        .args(args)
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat")
        .stdin(Stdio::null());
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    let output = cmd
        .output()
        .map_err(|e| AppError::msg(format!("无法执行 git：{e}")))?;

    finish_git_output(args, ok_codes, output.status.code(), &output.stdout, &output.stderr)
}

/// 带硬超时的 git 执行：超时则 `kill` 子进程，避免远程卡住拖死 UI。
pub fn run_git_timeout(
    cwd: &Path,
    args: &[&str],
    ok_codes: &[i32],
    timeout_secs: u64,
) -> AppResult<String> {
    let timeout_secs = timeout_secs.clamp(5, 600);
    let mut child = Command::new("git")
        .args(["-c", "core.quotepath=false", "--no-pager"])
        .args(args)
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat")
        // HTTP：长时间几乎无进度时由 git 自行中止（秒）
        .env("GIT_HTTP_LOW_SPEED_LIMIT", "1000")
        .env("GIT_HTTP_LOW_SPEED_TIME", timeout_secs.to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::msg(format!("无法执行 git：{e}")))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let (tx_out, rx_out) = mpsc::channel::<Vec<u8>>();
    let (tx_err, rx_err) = mpsc::channel::<Vec<u8>>();
    if let Some(mut out) = stdout {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = out.read_to_end(&mut buf);
            let _ = tx_out.send(buf);
        });
    } else {
        let _ = tx_out.send(Vec::new());
    }
    if let Some(mut err) = stderr {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = err.read_to_end(&mut buf);
            let _ = tx_err.send(buf);
        });
    } else {
        let _ = tx_err.send(Vec::new());
    }

    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let out_buf = rx_out.recv().unwrap_or_default();
                let err_buf = rx_err.recv().unwrap_or_default();
                return finish_git_output(args, ok_codes, status.code(), &out_buf, &err_buf);
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let summary = args.iter().take(4).cloned().collect::<Vec<_>>().join(" ");
                    return Err(AppError::msg(format!(
                        "远程操作超时（{timeout_secs} 秒），已中止：git {summary}"
                    )));
                }
                thread::sleep(Duration::from_millis(40));
            }
            Err(e) => {
                let _ = child.kill();
                return Err(AppError::msg(format!("等待 git 失败：{e}")));
            }
        }
    }
}

fn finish_git_output(
    args: &[&str],
    ok_codes: &[i32],
    code: Option<i32>,
    stdout: &[u8],
    stderr: &[u8],
) -> AppResult<String> {
    let code = code.unwrap_or(-1);
    if ok_codes.contains(&code) {
        return Ok(String::from_utf8_lossy(stdout).trim_end().to_string());
    }
    let stderr = String::from_utf8_lossy(stderr).trim().to_string();
    let stdout = String::from_utf8_lossy(stdout).trim().to_string();
    Err(AppError::msg(if !stderr.is_empty() {
        stderr
    } else if !stdout.is_empty() {
        stdout
    } else {
        format!("git {:?} 失败 (exit {code})", args)
    }))
}

/// 可取消的 git 执行结果。
pub enum Cancellable {
    Done(AppResult<String>),
    /// 被 `cancelled` 中止；携带中止前已读到的标准输出，便于调用方保留已完成的部分。
    Cancelled(String),
}

/// 执行 git，期间轮询 `cancelled`，返回 true 时杀掉子进程。
/// `stdin` 在独立线程写入，避免大输入与输出管道互相阻塞。
pub fn run_git_cancellable(
    cwd: &Path,
    args: &[&str],
    stdin: Option<String>,
    cancelled: &dyn Fn() -> bool,
) -> Cancellable {
    use std::io::Write;
    let spawned = Command::new("git")
        .args(["-c", "core.quotepath=false", "--no-pager"])
        .args(args)
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat")
        .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match spawned {
        Ok(c) => c,
        Err(e) => return Cancellable::Done(Err(AppError::msg(format!("无法执行 git：{e}")))),
    };

    if let (Some(input), Some(mut pipe)) = (stdin, child.stdin.take()) {
        // 子进程被杀时写入会失败（EPIPE），忽略即可。
        thread::spawn(move || {
            let _ = pipe.write_all(input.as_bytes());
        });
    }
    let (tx_out, rx_out) = mpsc::channel::<Vec<u8>>();
    let (tx_err, rx_err) = mpsc::channel::<Vec<u8>>();
    match child.stdout.take() {
        Some(mut out) => {
            thread::spawn(move || {
                let mut buf = Vec::new();
                let _ = out.read_to_end(&mut buf);
                let _ = tx_out.send(buf);
            });
        }
        None => {
            let _ = tx_out.send(Vec::new());
        }
    }
    match child.stderr.take() {
        Some(mut err) => {
            thread::spawn(move || {
                let mut buf = Vec::new();
                let _ = err.read_to_end(&mut buf);
                let _ = tx_err.send(buf);
            });
        }
        None => {
            let _ = tx_err.send(Vec::new());
        }
    }

    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let out = rx_out.recv().unwrap_or_default();
                let err = rx_err.recv().unwrap_or_default();
                return Cancellable::Done(finish_git_output(args, &[0], status.code(), &out, &err));
            }
            Ok(None) => {
                if cancelled() {
                    let _ = child.kill();
                    let _ = child.wait();
                    let out = rx_out.recv().unwrap_or_default();
                    return Cancellable::Cancelled(String::from_utf8_lossy(&out).into_owned());
                }
                thread::sleep(Duration::from_millis(25));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Cancellable::Done(Err(AppError::msg(format!("等待 git 失败：{e}"))));
            }
        }
    }
}

/// 向 git 标准输入写入内容（如 `git apply`）。
pub fn run_git_with_stdin(cwd: &Path, args: &[&str], stdin: &str) -> AppResult<String> {
    use std::io::Write;
    let mut child = Command::new("git")
        .args(["-c", "core.quotepath=false", "--no-pager"])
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
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    Err(AppError::msg(if !stderr.is_empty() {
        stderr
    } else if !stdout.is_empty() {
        stdout
    } else {
        format!("git {:?} 失败", args)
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
