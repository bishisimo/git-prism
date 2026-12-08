//! Native filesystem invalidation. Git remains the source of truth; callbacks never run Git.
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::{collections::{HashMap, HashSet}, path::{Path, PathBuf}, sync::{Arc, Mutex, mpsc}, thread, time::{Duration, Instant}};
use tauri::Emitter;

#[derive(Default)]
pub struct ProjectWatch(pub Arc<Mutex<HashMap<String, Subscription>>>);

pub struct Subscription {
    _watcher: RecommendedWatcher,
    stop: mpsc::SyncSender<()>,
    disposed: Arc<std::sync::atomic::AtomicBool>,
    failed: Arc<std::sync::atomic::AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
}
impl Drop for Subscription {
    fn drop(&mut self) {
        self.disposed.store(true, std::sync::atomic::Ordering::Relaxed);
        let _ = self.stop.try_send(());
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
        let (stop, rx) = mpsc::sync_channel(1);
        let wake = stop.clone();
        let disposed = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let worker_disposed = disposed.clone();
        let pending = Arc::new(Mutex::new(HashSet::<String>::new()));
        let failed = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let callback_failed = failed.clone();
        let callback_pending = pending.clone();
        let callback_roots = roots.clone();
        let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
            if result.is_err() { callback_failed.store(true, std::sync::atomic::Ordering::Relaxed); }
            let mut dirty = callback_pending.lock().unwrap();
            for root in &callback_roots {
                if result.as_ref().map_or(true, |event| affected(root, event)) { dirty.insert(root.project.clone()); }
            }
            if !dirty.is_empty() { let _ = wake.try_send(()); }
        }).map_err(|e| e.to_string())?;
        let mut watched = HashSet::new();
        for root in &roots {
            for path in std::iter::once(&root.worktree).chain(root.metadata.iter()) {
                if path != &root.worktree && path.starts_with(&root.worktree) { continue; }
                if watched.insert(path.clone()) {
                    watcher.watch(path, RecursiveMode::Recursive).map_err(|e| e.to_string())?;
                }
            }
        }
        let worker = thread::spawn(move || {
            let mut batch = HashSet::new();
            let mut first = Instant::now();
            let mut last = Instant::now();
            loop {
                let received = if batch.is_empty() {
                    rx.recv().map_err(|_| mpsc::RecvTimeoutError::Disconnected)
                } else {
                    let deadline = std::cmp::min(last + Duration::from_millis(350), first + Duration::from_secs(2));
                    rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))
                };
                if worker_disposed.load(std::sync::atomic::Ordering::Relaxed) || matches!(received, Err(mpsc::RecvTimeoutError::Disconnected)) { break; }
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
        Ok(Self { _watcher: watcher, stop, disposed, failed, worker: Some(worker) })
    }
}

#[tauri::command]
pub async fn watch_projects(app: tauri::AppHandle, state: tauri::State<'_, ProjectWatch>, paths: Vec<String>) -> Result<Vec<String>, String> {
    let subscriptions = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut subscriptions = subscriptions.lock().map_err(|e| e.to_string())?;
        let wanted: HashSet<_> = paths.into_iter().collect();
        subscriptions.retain(|path, subscription| wanted.contains(path) && !subscription.failed.load(std::sync::atomic::Ordering::Relaxed));
        let mut failed = Vec::new();
        for path in wanted {
            if subscriptions.contains_key(&path) { continue; }
            let handle = app.clone();
            match Subscription::start(vec![path.clone()], move |paths| { let _ = handle.emit("project-files-changed", paths); }) {
                Ok(subscription) => { subscriptions.insert(path, subscription); }
                Err(error) => { eprintln!("Cannot watch {path}: {error}"); failed.push(path); }
            }
        }
        Ok(failed)
    }).await.map_err(|e| e.to_string())?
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
