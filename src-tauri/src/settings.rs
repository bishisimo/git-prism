use crate::error::AppResult;
use crate::models::{AppSettings, WorkspaceMeta, WorkspaceScan};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// 应用配置目录（`~/.config/git-prism` 等），不存在时创建。
pub fn config_dir() -> AppResult<PathBuf> {
    let dir = dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("git-prism");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn settings_path() -> AppResult<PathBuf> {
    Ok(config_dir()?.join("settings.json"))
}

/// 串行化 settings.json 的「读-改-写」。同步与异步命令可能并发修改设置，
/// 不加锁时后写入的一方会覆盖另一方的改动。
static WRITE_LOCK: Mutex<()> = Mutex::new(());

fn write_guard() -> std::sync::MutexGuard<'static, ()> {
    WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn load_settings() -> AppResult<AppSettings> {
    let path = settings_path()?;
    if !path.exists() {
        return Ok(AppSettings::default());
    }
    let raw = fs::read_to_string(path)?;
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

pub fn save_settings(settings: &AppSettings) -> AppResult<()> {
    let path = settings_path()?;
    let raw = serde_json::to_string_pretty(settings)?;
    fs::write(path, raw)?;
    Ok(())
}

/// 最近打开 Workspace 的持久化上限（超出时丢弃最旧项）。
const MAX_RECENT_WORKSPACES: usize = 100;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 记一次工作区状态。`touch` 为 true 表示用户刚用过它：移到最近列表最前并刷新时间；
/// 为 false（启动恢复、重新扫描）只更新名称与项目列表，不改顺序和时间。
fn apply_record(
    s: &mut AppSettings,
    path: &str,
    name: &str,
    project_names: Vec<String>,
    now: i64,
    touch: bool,
) {
    let known = s.recent_workspaces.iter().any(|p| p == path);
    if touch || !known {
        s.recent_workspaces.retain(|p| p != path);
        s.recent_workspaces.insert(0, path.to_string());
        s.recent_workspaces.truncate(MAX_RECENT_WORKSPACES);
    }
    let last_opened_at = match s.workspace_meta.get(path) {
        Some(m) if !touch => m.last_opened_at,
        _ => now,
    };
    s.workspace_meta.insert(
        path.to_string(),
        WorkspaceMeta {
            name: name.to_string(),
            last_opened_at,
            project_count: project_names.len() as u32,
            project_names,
        },
    );
    prune_meta(s);
}

fn apply_remember(s: &mut AppSettings, scan: &WorkspaceScan, now: i64, touch: bool) {
    let path = scan.root_path.as_str();
    if !s.open_workspaces.iter().any(|p| p == path) {
        s.open_workspaces.push(path.to_string());
    }
    let names = scan.projects.iter().map(|p| p.name.clone()).collect();
    apply_record(s, path, &scan.name, names, now, touch);
}

/// 只保留仍在最近列表或固定列表里的元数据，避免无限增长。
fn prune_meta(s: &mut AppSettings) {
    let recent = &s.recent_workspaces;
    let pinned = &s.pinned_workspaces;
    s.workspace_meta
        .retain(|k, _| recent.iter().any(|p| p == k) || pinned.iter().any(|p| p == k));
}

pub fn remember_workspace(scan: &WorkspaceScan, touch: bool) -> AppResult<AppSettings> {
    let _guard = write_guard();
    let mut s = load_settings()?;
    apply_remember(&mut s, scan, now_ms(), touch);
    save_settings(&s)?;
    Ok(s)
}

/// 关闭工作区时记下最后使用时间与当时的项目列表（期间增删的项目也会反映出来）。
pub fn record_workspace_used(
    path: &str,
    name: &str,
    project_names: Vec<String>,
) -> AppResult<AppSettings> {
    let _guard = write_guard();
    let mut s = load_settings()?;
    apply_record(&mut s, path, name, project_names, now_ms(), true);
    save_settings(&s)?;
    Ok(s)
}

/// 补齐缺失元数据：只写入仍在最近 / 固定列表里且还没有元数据的路径。
/// 最后使用时间未知，记为 0（前端不显示时间），也不改变最近列表顺序。
fn apply_backfill(s: &mut AppSettings, outlines: Vec<(String, String, Vec<String>)>) {
    for (path, name, project_names) in outlines {
        let listed = s.recent_workspaces.iter().any(|p| *p == path)
            || s.pinned_workspaces.iter().any(|p| *p == path);
        if !listed || s.workspace_meta.contains_key(&path) {
            continue;
        }
        s.workspace_meta.insert(
            path,
            WorkspaceMeta {
                name,
                last_opened_at: 0,
                project_count: project_names.len() as u32,
                project_names,
            },
        );
    }
}

/// 写入补扫结果。`outlines` 为 (请求路径, 名称, 项目名)。
pub fn backfill_workspace_meta(
    outlines: Vec<(String, String, Vec<String>)>,
) -> AppResult<AppSettings> {
    let _guard = write_guard();
    let mut s = load_settings()?;
    apply_backfill(&mut s, outlines);
    save_settings(&s)?;
    Ok(s)
}

/// 前端整份保存设置时，保留只由后端维护的字段，避免前端旧副本覆盖。
fn merge_backend_owned(incoming: &mut AppSettings, disk: AppSettings) {
    incoming.recent_workspaces = disk.recent_workspaces;
    incoming.open_workspaces = disk.open_workspaces;
    incoming.workspace_meta = disk.workspace_meta;
    incoming.pinned_workspaces = disk.pinned_workspaces;
    incoming.last_workspace_parent = disk.last_workspace_parent;
}

/// 保存前端提交的设置；最近、已打开、固定、元数据等字段以磁盘为准。
pub fn save_user_settings(mut incoming: AppSettings) -> AppResult<AppSettings> {
    let _guard = write_guard();
    merge_backend_owned(&mut incoming, load_settings()?);
    save_settings(&incoming)?;
    Ok(incoming)
}

fn apply_pin(s: &mut AppSettings, path: &str, pinned: bool) {
    s.pinned_workspaces.retain(|p| p != path);
    if pinned {
        s.pinned_workspaces.push(path.to_string());
    }
    prune_meta(s);
}

/// 固定或取消固定工作区。
pub fn pin_workspace(path: &str, pinned: bool) -> AppResult<AppSettings> {
    let _guard = write_guard();
    let mut s = load_settings()?;
    apply_pin(&mut s, path, pinned);
    save_settings(&s)?;
    Ok(s)
}

fn apply_forget(s: &mut AppSettings, path: &str) {
    s.recent_workspaces.retain(|p| p != path);
    s.pinned_workspaces.retain(|p| p != path);
    prune_meta(s);
}

/// 从最近列表与固定列表中移除工作区（不影响已打开的标签）。
pub fn forget_recent_workspace(path: &str) -> AppResult<AppSettings> {
    let _guard = write_guard();
    let mut s = load_settings()?;
    apply_forget(&mut s, path);
    save_settings(&s)?;
    Ok(s)
}

pub fn set_open_workspaces(paths: Vec<String>) -> AppResult<AppSettings> {
    let _guard = write_guard();
    let mut s = load_settings()?;
    s.open_workspaces = paths;
    save_settings(&s)?;
    Ok(s)
}

/// 记住新建 Workspace 时选用的父目录。
pub fn remember_workspace_parent(parent: &str) -> AppResult<AppSettings> {
    let _guard = write_guard();
    let mut s = load_settings()?;
    s.last_workspace_parent = parent.to_string();
    save_settings(&s)?;
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{ProjectGitSummary, ProjectRef};

    fn scan(path: &str, projects: &[&str]) -> WorkspaceScan {
        WorkspaceScan {
            id: path.into(),
            name: path.rsplit('/').next().unwrap_or(path).into(),
            root_path: path.into(),
            kind: "workspace".into(),
            is_git_root: false,
            projects: projects
                .iter()
                .map(|n| ProjectRef {
                    id: n.to_string(),
                    name: n.to_string(),
                    path: format!("{path}/{n}"),
                    is_worktree: false,
                    repo_key: n.to_string(),
                    branch: None,
                    summary: ProjectGitSummary::default(),
                    remote_key: None,
                    remote_label: None,
                })
                .collect(),
            workspace_files: vec![],
        }
    }

    #[test]
    fn remember_records_meta_and_moves_to_front() {
        let mut s = AppSettings::default();
        apply_remember(&mut s, &scan("/w/a", &["x", "y"]), 10, true);
        apply_remember(&mut s, &scan("/w/b", &[]), 20, true);
        apply_remember(&mut s, &scan("/w/a", &["x"]), 30, true);
        assert_eq!(s.recent_workspaces, vec!["/w/a", "/w/b"]);
        let meta = &s.workspace_meta["/w/a"];
        assert_eq!(meta.project_count, 1);
        assert_eq!(meta.last_opened_at, 30);
        assert_eq!(meta.project_names, vec!["x"]);
        assert_eq!(meta.name, "a");
    }

    #[test]
    fn meta_dropped_when_recent_truncated_but_kept_if_pinned() {
        let mut s = AppSettings::default();
        apply_remember(&mut s, &scan("/w/old", &[]), 0, true);
        apply_remember(&mut s, &scan("/w/pinned", &[]), 1, true);
        apply_pin(&mut s, "/w/pinned", true);
        for i in 0..MAX_RECENT_WORKSPACES {
            apply_remember(&mut s, &scan(&format!("/w/n{i}"), &[]), 2 + i as i64, true);
        }
        assert!(!s.workspace_meta.contains_key("/w/old"));
        assert!(s.workspace_meta.contains_key("/w/pinned"));
        assert_eq!(s.workspace_meta.len(), MAX_RECENT_WORKSPACES + 1);
    }

    #[test]
    fn pin_is_idempotent_and_ordered() {
        let mut s = AppSettings::default();
        apply_pin(&mut s, "/a", true);
        apply_pin(&mut s, "/b", true);
        apply_pin(&mut s, "/a", true);
        assert_eq!(s.pinned_workspaces, vec!["/b", "/a"]);
        apply_pin(&mut s, "/b", false);
        assert_eq!(s.pinned_workspaces, vec!["/a"]);
    }

    #[test]
    fn forget_removes_recent_pin_and_meta() {
        let mut s = AppSettings::default();
        apply_remember(&mut s, &scan("/w/a", &[]), 1, true);
        apply_pin(&mut s, "/w/a", true);
        apply_forget(&mut s, "/w/a");
        assert!(s.recent_workspaces.is_empty());
        assert!(s.pinned_workspaces.is_empty());
        assert!(s.workspace_meta.is_empty());
        assert_eq!(s.open_workspaces, vec!["/w/a"]);
    }

    #[test]
    fn legacy_settings_without_new_fields_deserialize() {
        let mut v = serde_json::to_value(AppSettings::default()).unwrap();
        let obj = v.as_object_mut().unwrap();
        obj.remove("workspaceMeta");
        obj.remove("pinnedWorkspaces");
        let s: AppSettings = serde_json::from_value(v).unwrap();
        assert!(s.workspace_meta.is_empty());
        assert!(s.pinned_workspaces.is_empty());
    }

    #[test]
    fn untouched_record_keeps_order_and_time_but_refreshes_projects() {
        let mut s = AppSettings::default();
        apply_remember(&mut s, &scan("/w/a", &["x"]), 10, true);
        apply_remember(&mut s, &scan("/w/b", &[]), 20, true);
        apply_remember(&mut s, &scan("/w/a", &["x", "y"]), 99, false);
        assert_eq!(s.recent_workspaces, vec!["/w/b", "/w/a"]);
        let meta = &s.workspace_meta["/w/a"];
        assert_eq!(meta.last_opened_at, 10);
        assert_eq!(meta.project_count, 2);
    }

    #[test]
    fn untouched_record_of_unknown_path_is_added() {
        let mut s = AppSettings::default();
        apply_remember(&mut s, &scan("/w/new", &[]), 5, false);
        assert_eq!(s.recent_workspaces, vec!["/w/new"]);
        assert_eq!(s.workspace_meta["/w/new"].last_opened_at, 5);
    }

    #[test]
    fn user_save_cannot_clobber_backend_owned_fields() {
        let mut disk = AppSettings::default();
        apply_remember(&mut disk, &scan("/w/a", &["x"]), 1, true);
        apply_pin(&mut disk, "/w/a", true);
        disk.last_workspace_parent = "/w".into();
        let mut stale = AppSettings::default();
        stale.scan_depth = 3;
        merge_backend_owned(&mut stale, disk);
        assert_eq!(stale.scan_depth, 3);
        assert_eq!(stale.recent_workspaces, vec!["/w/a"]);
        assert_eq!(stale.open_workspaces, vec!["/w/a"]);
        assert_eq!(stale.pinned_workspaces, vec!["/w/a"]);
        assert!(stale.workspace_meta.contains_key("/w/a"));
        assert_eq!(stale.last_workspace_parent, "/w");
    }

    #[test]
    fn backfill_only_fills_listed_paths_without_meta() {
        let mut s = AppSettings::default();
        apply_remember(&mut s, &scan("/w/known", &["a"]), 50, true);
        s.recent_workspaces.push("/w/old".into());
        apply_backfill(
            &mut s,
            vec![
                ("/w/known".into(), "known".into(), vec!["zzz".into()]),
                ("/w/old".into(), "old".into(), vec!["x".into(), "y".into()]),
                ("/w/unlisted".into(), "unlisted".into(), vec![]),
            ],
        );
        assert_eq!(s.workspace_meta["/w/known"].project_names, vec!["a"]);
        assert_eq!(s.workspace_meta["/w/known"].last_opened_at, 50);
        let old = &s.workspace_meta["/w/old"];
        assert_eq!(old.project_count, 2);
        assert_eq!(old.last_opened_at, 0);
        assert!(!s.workspace_meta.contains_key("/w/unlisted"));
        assert_eq!(s.recent_workspaces, vec!["/w/known", "/w/old"]);
    }
}
