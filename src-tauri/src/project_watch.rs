//! Native filesystem invalidation. Git remains the source of truth; callbacks never run Git.
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::{collections::HashSet, path::{Path, PathBuf}, sync::{Arc, Mutex, mpsc}, thread, time::{Duration, Instant}};
use tauri::Emitter;

#[derive(Default)]
pub struct ProjectWatch(pub Mutex<Option<Subscription>>);

pub struct Subscription {
    _watcher: RecommendedWatcher,
    stop: mpsc::Sender<()>,
    worker: Option<thread::JoinHandle<()>>,
}
impl Drop for Subscription {
    fn drop(&mut self) {
        let _ = self.stop.send(());
        if let Some(worker) = self.worker.take() { let _ = worker.join(); }
    }
}

#[derive(Clone)]
struct Root { project: String, worktree: PathBuf, metadata: Vec<PathBuf> }

fn affected(root: &Root, event: &Event) -> bool {
    if matches!(event.kind, EventKind::Access(_)) { return false; }
    if event.need_rescan() || event.paths.is_empty() { return true; }
    event.paths.iter().any(|path| {
        // git status may refresh index stat information. Optional locks are disabled
        // on summary reads as well, avoiding a self-triggered refresh loop.
        if path.file_name().is_some_and(|name| name == "index.lock") { return false; }
        if let Some(relative) = root.metadata.iter().find_map(|dir| path.strip_prefix(dir).ok()) {
            // Object writes/log churn do not change status until refs/index move.
            let first = relative.components().next().map(|c| c.as_os_str());
            return !matches!(first.and_then(|s| s.to_str()), Some("objects" | "logs"));
        }
        path.starts_with(&root.worktree)
    })
}

impl Subscription {
    fn start(paths: Vec<String>, emit: impl Fn(Vec<String>) + Send + 'static) -> Result<Self, String> {
        let mut roots = Vec::new();
        for project in paths {
            let worktree = Path::new(&project).canonicalize().map_err(|e| e.to_string())?;
            let mut metadata = Vec::new();
            for arg in ["--absolute-git-dir", "--git-common-dir"] {
                let value = crate::git_cli::run_git(&worktree, &["rev-parse", arg]).map_err(|e| e.to_string())?;
                let path = PathBuf::from(value.trim());
                metadata.push(if path.is_absolute() { path } else { worktree.join(path) }.canonicalize().map_err(|e| e.to_string())?);
            }
            roots.push(Root { project, worktree, metadata });
        }
        let pending = Arc::new(Mutex::new(HashSet::<String>::new()));
        let callback_pending = pending.clone();
        let callback_roots = roots.clone();
        let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
            let mut dirty = callback_pending.lock().unwrap();
            for root in &callback_roots {
                if result.as_ref().map_or(true, |event| affected(root, event)) { dirty.insert(root.project.clone()); }
            }
        }).map_err(|e| e.to_string())?;
        let mut watched = HashSet::new();
        for root in &roots {
            for path in std::iter::once(&root.worktree).chain(root.metadata.iter()) {
                if watched.insert(path.clone()) {
                    watcher.watch(path, RecursiveMode::Recursive).map_err(|e| e.to_string())?;
                }
            }
        }
        let (stop, rx) = mpsc::channel();
        let worker = thread::spawn(move || {
            let mut batch = HashSet::new();
            let mut first = Instant::now();
            let mut last = Instant::now();
            loop {
                match rx.recv_timeout(Duration::from_millis(100)) {
                    Ok(_) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                }
                let changes: Vec<_> = pending.lock().unwrap().drain().collect();
                if !changes.is_empty() {
                    if batch.is_empty() { first = Instant::now(); }
                    last = Instant::now();
                    batch.extend(changes);
                }
                // Trailing debounce plus a maximum latency under continuous builds.
                if !batch.is_empty() && (last.elapsed() >= Duration::from_millis(350) || first.elapsed() >= Duration::from_secs(2)) {
                    emit(batch.drain().collect());
                }
            }
        });
        Ok(Self { _watcher: watcher, stop, worker: Some(worker) })
    }
}

#[tauri::command]
pub async fn watch_projects(app: tauri::AppHandle, state: tauri::State<'_, ProjectWatch>, paths: Vec<String>) -> Result<(), String> {
    // Release obsolete subscriptions even when the new workspace cannot be watched.
    *state.0.lock().map_err(|e| e.to_string())? = None;
    // Build outside the UI thread.
    let next = tauri::async_runtime::spawn_blocking(move || {
        if paths.is_empty() { Ok(None) } else {
            Subscription::start(paths, move |paths| { let _ = app.emit("project-files-changed", paths); }).map(Some)
        }
    }).await.map_err(|e| e.to_string())??;
    *state.0.lock().map_err(|e| e.to_string())? = next;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_watcher_reports_external_writes_and_stops() {
        let path = std::env::temp_dir().join(format!("prism-watch-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        crate::git_cli::run_git(&path, &["init"]).unwrap();
        let (tx, rx) = mpsc::channel();
        let subscription = Subscription::start(vec![path.to_string_lossy().into_owned()], move |paths| { let _ = tx.send(paths); }).unwrap();
        std::fs::write(path.join("external.txt"), "modified").unwrap();
        let paths = rx.recv_timeout(Duration::from_secs(8)).unwrap();
        assert_eq!(paths, vec![path.to_string_lossy().into_owned()]);
        drop(subscription);
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn linked_worktree_watches_shared_refs() {
        let root = std::env::temp_dir().join(format!("prism-worktree-watch-{}", uuid::Uuid::new_v4()));
        let main = root.join("main");
        let linked = root.join("linked");
        std::fs::create_dir_all(&main).unwrap();
        let git = |args: &[&str]| crate::git_cli::run_git(&main, args).unwrap();
        git(&["init"]);
        git(&["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "initial"]);
        git(&["worktree", "add", "-b", "linked", linked.to_str().unwrap()]);
        let (tx, rx) = mpsc::channel();
        let subscription = Subscription::start(vec![linked.to_string_lossy().into_owned()], move |paths| { let _ = tx.send(paths); }).unwrap();
        git(&["update-ref", "refs/heads/external", "HEAD"]);
        assert_eq!(rx.recv_timeout(Duration::from_secs(8)).unwrap(), vec![linked.to_string_lossy().into_owned()]);
        drop(subscription);
        std::fs::remove_dir_all(root).unwrap();
    }

}
