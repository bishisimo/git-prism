//! 项目命令执行：子进程放进独立进程组，日志存在内存环形缓冲区并通过事件推送增量。
//!
//! 事件：
//! - `task-status`：`TaskRunInfo`，开始与结束时各发一次；
//! - `task-output`：`TaskOutputEvent`，约每 100ms 合并推送新日志行。
use crate::error::{AppError, AppResult};
use crate::models::{ProjectCommand, TaskLogChunk, TaskLogLine, TaskOutputEvent, TaskRunInfo};
use crate::project_commands;
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Runtime, State};
use uuid::Uuid;

/// 每次运行保留的最大日志行数，超出后丢弃最早的行。
const MAX_LINES: usize = 20_000;
/// 单行最大长度（字节），超出截断，避免压缩产物之类的超长行拖垮界面。
const MAX_LINE_LEN: usize = 8 * 1024;
const FLUSH_INTERVAL: Duration = Duration::from_millis(100);
/// 停止时先 SIGTERM，超过这段时间仍未退出再 SIGKILL。
const KILL_GRACE: Duration = Duration::from_secs(3);
/// 子进程退出后等待输出管道关闭的上限（后台孙进程可能一直占着管道）。
const DRAIN_TIMEOUT: Duration = Duration::from_secs(2);
const SHELL_ENV_TIMEOUT: Duration = Duration::from_secs(8);

struct RunEntry {
    info: TaskRunInfo,
    lines: VecDeque<TaskLogLine>,
    next_seq: u64,
    pending: Vec<TaskLogLine>,
    pid: Option<u32>,
    stop_requested: bool,
}

impl RunEntry {
    fn push(&mut self, stream: &'static str, text: String) {
        let line = TaskLogLine { seq: self.next_seq, stream, text };
        self.next_seq += 1;
        self.lines.push_back(line.clone());
        if self.lines.len() > MAX_LINES {
            self.lines.pop_front();
        }
        self.pending.push(line);
    }

    fn is_running(&self) -> bool {
        self.info.status == "running"
    }
}

#[derive(Default, Clone)]
pub struct TaskRunner(Arc<Mutex<HashMap<String, RunEntry>>>);

impl TaskRunner {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, RunEntry>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn with_run<R>(&self, run_id: &str, f: impl FnOnce(&mut RunEntry) -> R) -> Option<R> {
        self.lock().get_mut(run_id).map(f)
    }

    fn flush<R: Runtime>(&self, app: &AppHandle<R>, run_id: &str) {
        let lines = self
            .with_run(run_id, |e| std::mem::take(&mut e.pending))
            .unwrap_or_default();
        if !lines.is_empty() {
            let _ = app.emit("task-output", TaskOutputEvent { run_id: run_id.to_string(), lines });
        }
    }

    /// 应用退出时终止所有仍在运行的命令。
    pub fn kill_all(&self) {
        for entry in self.lock().values_mut().filter(|e| e.is_running()) {
            entry.stop_requested = true;
            if let Some(pid) = entry.pid {
                signal_group(pid, Signal::Term);
            }
        }
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Clone, Copy)]
enum Signal {
    Term,
    Kill,
}

#[cfg(unix)]
fn signal_group(pid: u32, sig: Signal) {
    let sig = match sig {
        Signal::Term => libc::SIGTERM,
        Signal::Kill => libc::SIGKILL,
    };
    // 子进程以 process_group(0) 启动，进程组号即其 pid。
    unsafe {
        libc::killpg(pid as libc::pid_t, sig);
    }
}

#[cfg(not(unix))]
fn signal_group(pid: u32, _sig: Signal) {
    let _ = Command::new("taskkill")
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// 只保留 SGR 颜色/样式序列（`ESC [ … m`），去掉光标移动、清屏、OSC 标题等其它控制序列。
fn sanitize_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        match chars.next() {
            // CSI：ESC [ 参数… 终止字节 0x40–0x7E
            Some('[') => {
                let mut params = String::new();
                for n in chars.by_ref() {
                    if ('\u{40}'..='\u{7e}').contains(&n) {
                        if n == 'm' && params.chars().all(|p| p.is_ascii_digit() || p == ';' || p == ':') {
                            out.push_str("\u{1b}[");
                            out.push_str(&params);
                            out.push('m');
                        }
                        break;
                    }
                    params.push(n);
                }
            }
            // OSC：ESC ] … BEL 或 ESC \
            Some(']') => {
                while let Some(n) = chars.next() {
                    if n == '\u{7}' {
                        break;
                    }
                    if n == '\u{1b}' && chars.peek() == Some(&'\\') {
                        chars.next();
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// 把一段原始输出整理成一行文本：去换行、按 `\r` 取最后一段（进度条覆盖写）、只留颜色序列、截断。
fn clean_line(raw: &[u8]) -> String {
    let text = String::from_utf8_lossy(raw);
    let text = text.trim_end_matches(['\n', '\r']);
    let text = text.rsplit('\r').next().unwrap_or(text);
    let mut text = sanitize_ansi(text);
    if text.len() > MAX_LINE_LEN {
        let mut cut = MAX_LINE_LEN;
        while !text.is_char_boundary(cut) {
            cut -= 1;
        }
        text.truncate(cut);
        text.push_str(" …（行过长已截断）");
    }
    text
}

fn default_shell() -> String {
    #[cfg(unix)]
    {
        std::env::var("SHELL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "/bin/zsh".to_string())
    }
    #[cfg(not(unix))]
    {
        "cmd".to_string()
    }
}

/// 从 Finder/Dock 启动的 GUI 应用拿不到终端里的 PATH 等变量。
/// 首次运行时用交互式登录 shell 导出一次完整环境并缓存；失败则沿用进程自身环境。
fn shell_env() -> Option<&'static HashMap<String, String>> {
    static ENV: OnceLock<Option<HashMap<String, String>>> = OnceLock::new();
    ENV.get_or_init(capture_shell_env).as_ref()
}

#[cfg(unix)]
fn capture_shell_env() -> Option<HashMap<String, String>> {
    use std::os::unix::process::CommandExt;

    const MARKER: &str = "__GIT_PRISM_ENV_BEGIN__";
    let mut child = Command::new(default_shell())
        .arg("-ilc")
        .arg(format!("printf '%s' {MARKER}; /usr/bin/env -0"))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        let _ = tx.send(buf);
    });
    let out = match rx.recv_timeout(SHELL_ENV_TIMEOUT) {
        Ok(buf) => buf,
        Err(_) => {
            signal_group(child.id(), Signal::Kill);
            let _ = child.wait();
            return None;
        }
    };
    let _ = child.wait();

    let text = String::from_utf8_lossy(&out);
    let body = &text[text.find(MARKER)? + MARKER.len()..];
    let env: HashMap<String, String> = body
        .split('\0')
        .filter_map(|kv| kv.split_once('='))
        .filter(|(k, _)| !k.is_empty() && !k.contains('\n'))
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
    env.contains_key("PATH").then_some(env)
}

#[cfg(not(unix))]
fn capture_shell_env() -> Option<HashMap<String, String>> {
    None
}

fn spawn_reader(
    runner: TaskRunner,
    run_id: String,
    stream: &'static str,
    source: impl Read + Send + 'static,
    done: mpsc::Sender<()>,
) {
    thread::spawn(move || {
        let mut reader = BufReader::new(source);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let text = clean_line(&buf);
                    runner.with_run(&run_id, |e| e.push(stream, text));
                }
            }
        }
        let _ = done.send(());
    });
}

fn start_run<R: Runtime>(
    app: AppHandle<R>,
    runner: TaskRunner,
    repo_key: &str,
    project_path: &str,
    command_id: &str,
) -> AppResult<TaskRunInfo> {
    let cmd = project_commands::get_command(repo_key, command_id)?;
    spawn_run(app, runner, project_path, cmd)
}

fn spawn_run<R: Runtime>(
    app: AppHandle<R>,
    runner: TaskRunner,
    project_path: &str,
    cmd: ProjectCommand,
) -> AppResult<TaskRunInfo> {
    let root = Path::new(project_path)
        .canonicalize()
        .map_err(|e| AppError::msg(format!("项目目录不可用：{e}")))?;
    let cwd_rel = project_commands::normalize_cwd(cmd.cwd.as_deref())?;
    let dir = match &cwd_rel {
        Some(rel) => root
            .join(rel)
            .canonicalize()
            .map_err(|_| AppError::msg(format!("工作目录不存在：{rel}")))?,
        None => root.clone(),
    };
    if !dir.starts_with(&root) || !dir.is_dir() {
        return Err(AppError::msg("工作目录必须位于项目目录内"));
    }

    let run_id = Uuid::new_v4().to_string();
    let info = TaskRunInfo {
        run_id: run_id.clone(),
        project_path: project_path.to_string(),
        command_id: cmd.id.clone(),
        command_name: cmd.name.clone(),
        command: cmd.command.clone(),
        cwd: dir.to_string_lossy().to_string(),
        status: "running".into(),
        exit_code: None,
        error: None,
        started_at: now_ms(),
        finished_at: None,
    };

    // 先占位再启动进程，防止连点重复运行；同一命令只保留最近一次运行记录。
    {
        let mut runs = runner.lock();
        let same = |e: &RunEntry| e.info.project_path == project_path && e.info.command_id == cmd.id;
        if runs.values().any(|e| same(e) && e.is_running()) {
            return Err(AppError::msg(format!("「{}」正在运行", cmd.name)));
        }
        runs.retain(|_, e| !same(e));
        let mut entry = RunEntry {
            info: info.clone(),
            lines: VecDeque::new(),
            next_seq: 1,
            pending: Vec::new(),
            pid: None,
            stop_requested: false,
        };
        entry.push("sys", format!("$ {}", cmd.command.replace('\n', "\n  ")));
        entry.push("sys", format!("工作目录：{}", info.cwd));
        runs.insert(run_id.clone(), entry);
    }

    let mut command = Command::new(default_shell());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.arg("-c").arg(&cmd.command).process_group(0);
    }
    #[cfg(not(unix))]
    command.arg("/C").arg(&cmd.command);
    if let Some(env) = shell_env() {
        command.env_clear().envs(env);
    }
    command
        .current_dir(&dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        // 输出走管道，多数工具会关闭颜色；FORCE_COLOR 让 node/chalk、rich 等仍输出颜色。
        // 不设 CLICOLOR_FORCE：它会让 ls 等在管道里也带颜色码，容易破坏脚本里的文本处理。
        .env("FORCE_COLOR", "1")
        .env("PAGER", "cat")
        .env("GIT_PAGER", "cat")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(e) => {
            let msg = format!("无法启动命令：{e}");
            let info = runner
                .with_run(&run_id, |entry| {
                    entry.push("sys", msg.clone());
                    entry.info.status = "failed".into();
                    entry.info.error = Some(msg.clone());
                    entry.info.finished_at = Some(now_ms());
                    entry.info.clone()
                })
                .unwrap_or(info);
            runner.flush(&app, &run_id);
            let _ = app.emit("task-status", &info);
            return Ok(info);
        }
    };
    runner.with_run(&run_id, |e| e.pid = Some(child.id()));
    let _ = app.emit("task-status", &info);

    let (done_tx, done_rx) = mpsc::channel();
    let mut readers = 0;
    if let Some(out) = child.stdout.take() {
        spawn_reader(runner.clone(), run_id.clone(), "out", out, done_tx.clone());
        readers += 1;
    }
    if let Some(err) = child.stderr.take() {
        spawn_reader(runner.clone(), run_id.clone(), "err", err, done_tx.clone());
        readers += 1;
    }
    drop(done_tx);

    thread::spawn(move || {
        let started = Instant::now();
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status),
                Ok(None) => {}
                Err(e) => break Err(e),
            }
            runner.flush(&app, &run_id);
            thread::sleep(FLUSH_INTERVAL);
        };
        let deadline = Instant::now() + DRAIN_TIMEOUT;
        for _ in 0..readers {
            let left = deadline.saturating_duration_since(Instant::now());
            if done_rx.recv_timeout(left).is_err() {
                break;
            }
        }

        let elapsed = started.elapsed().as_secs_f64();
        let info = runner.with_run(&run_id, |entry| {
            let (state, code, note) = match &status {
                Ok(s) => {
                    let code = s.code();
                    #[cfg(unix)]
                    let signal = std::os::unix::process::ExitStatusExt::signal(s);
                    #[cfg(not(unix))]
                    let signal: Option<i32> = None;
                    let state = if entry.stop_requested {
                        "stopped"
                    } else if code == Some(0) {
                        "success"
                    } else {
                        "failed"
                    };
                    let note = match (code, signal) {
                        (Some(c), _) => format!("退出码 {c}"),
                        (None, Some(sig)) => format!("被信号 {sig} 终止"),
                        _ => "已退出".to_string(),
                    };
                    (state, code, note)
                }
                Err(e) => ("failed", None, format!("等待进程失败：{e}")),
            };
            let label = match state {
                "success" => "完成",
                "stopped" => "已停止",
                _ => "失败",
            };
            entry.push("sys", format!("{label}：{note}，耗时 {elapsed:.1}s"));
            entry.info.status = state.into();
            entry.info.exit_code = code;
            entry.info.finished_at = Some(now_ms());
            entry.pid = None;
            entry.info.clone()
        });
        runner.flush(&app, &run_id);
        if let Some(info) = info {
            let _ = app.emit("task-status", &info);
        }
    });

    Ok(info)
}

#[tauri::command]
pub async fn run_project_command(
    app: AppHandle,
    runner: State<'_, TaskRunner>,
    repo_key: String,
    project_path: String,
    command_id: String,
) -> Result<TaskRunInfo, String> {
    let runner = runner.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        start_run(app, runner, &repo_key, &project_path, &command_id).map_err(String::from)
    })
    .await
    .map_err(|e| format!("启动命令失败：{e}"))?
}

#[tauri::command]
pub fn stop_task(runner: State<'_, TaskRunner>, run_id: String) -> Result<(), String> {
    let runner = runner.inner().clone();
    let pid = runner
        .with_run(&run_id, |e| {
            if !e.is_running() {
                return None;
            }
            e.stop_requested = true;
            e.push("sys", "正在停止…".into());
            e.pid
        })
        .ok_or_else(|| "运行记录不存在".to_string())?;
    let Some(pid) = pid else { return Ok(()) };
    signal_group(pid, Signal::Term);
    thread::spawn(move || {
        thread::sleep(KILL_GRACE);
        // 只在仍是同一次运行且未退出时强杀，避免误伤复用的 pid。
        let still = runner
            .with_run(&run_id, |e| e.is_running() && e.pid == Some(pid))
            .unwrap_or(false);
        if still {
            signal_group(pid, Signal::Kill);
        }
    });
    Ok(())
}

#[tauri::command]
pub fn get_task_log(
    runner: State<'_, TaskRunner>,
    run_id: String,
    since_seq: Option<u64>,
) -> Result<TaskLogChunk, String> {
    let since = since_seq.unwrap_or(0);
    runner
        .with_run(&run_id, |e| TaskLogChunk {
            run: e.info.clone(),
            lines: e.lines.iter().filter(|l| l.seq > since).cloned().collect(),
            first_seq: e.lines.front().map(|l| l.seq).unwrap_or(e.next_seq),
        })
        .ok_or_else(|| "运行记录不存在".to_string())
}

#[tauri::command]
pub fn list_tasks(runner: State<'_, TaskRunner>) -> Vec<TaskRunInfo> {
    runner.lock().values().map(|e| e.info.clone()).collect()
}

#[cfg(all(test, unix))]
mod process_tests {
    use super::{spawn_run, TaskRunner};
    use crate::models::ProjectCommand;
    use std::time::{Duration, Instant};

    /// 运行一条命令并等待结束，返回 (状态, 耗时, 日志)。
    fn run(script: &str) -> (String, Duration, Vec<String>) {
        let app = tauri::test::mock_app();
        let runner = TaskRunner::default();
        let cmd = ProjectCommand {
            id: "t".into(),
            name: "t".into(),
            command: script.into(),
            cwd: None,
            confirm: false,
        };
        let dir = std::env::temp_dir();
        let started = Instant::now();
        let info = spawn_run(app.handle().clone(), runner.clone(), dir.to_str().unwrap(), cmd).unwrap();
        loop {
            let (status, lines) = runner
                .with_run(&info.run_id, |e| {
                    (e.info.status.clone(), e.lines.iter().map(|l| l.text.clone()).collect::<Vec<_>>())
                })
                .unwrap();
            if status != "running" || started.elapsed() > Duration::from_secs(15) {
                return (status, started.elapsed(), lines);
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    #[test]
    fn simple_command_finishes() {
        let (status, elapsed, lines) = run("echo hi");
        assert_eq!(status, "success", "{lines:?}");
        assert!(lines.iter().any(|l| l == "hi"));
        assert!(elapsed < Duration::from_secs(3), "{elapsed:?}");
    }

    #[test]
    fn failing_command_reports_failed() {
        let (status, _, _) = run("exit 3");
        assert_eq!(status, "failed");
    }

    #[test]
    fn background_child_holding_pipes_does_not_block() {
        let (status, elapsed, lines) = run("echo start; sleep 30 & echo end");
        assert_eq!(status, "success", "{lines:?}");
        assert!(elapsed < Duration::from_secs(5), "{elapsed:?}");
    }
}

#[cfg(test)]
mod tests {
    use super::{clean_line, sanitize_ansi};

    #[test]
    fn keeps_colors_and_drops_other_controls() {
        assert_eq!(sanitize_ansi("\u{1b}[1;32mok\u{1b}[0m done"), "\u{1b}[1;32mok\u{1b}[0m done");
        assert_eq!(sanitize_ansi("\u{1b}[38;2;1;2;3mx\u{1b}[m"), "\u{1b}[38;2;1;2;3mx\u{1b}[m");
        assert_eq!(sanitize_ansi("\u{1b}[2K\u{1b}[1Gtext"), "text");
        assert_eq!(sanitize_ansi("\u{1b}[?25lhidden"), "hidden");
        assert_eq!(sanitize_ansi("\u{1b}]0;title\u{7}text"), "text");
        assert_eq!(sanitize_ansi("plain"), "plain");
    }

    /// 依赖本机登录 shell，默认跳过：`cargo test -- --ignored shell_env`。
    #[test]
    #[ignore]
    #[cfg(unix)]
    fn captures_login_shell_path() {
        let env = super::capture_shell_env().expect("shell env");
        assert!(env.get("PATH").is_some_and(|p| p.contains("/usr/bin")));
    }

    #[test]
    fn keeps_last_carriage_return_segment() {
        assert_eq!(clean_line(b"10%\r50%\r100%\r\n"), "100%");
        assert_eq!(clean_line(b"line\n"), "line");
    }
}
