use crate::error::AppResult;
use crate::models::AppSettings;
use std::fs;
use std::path::PathBuf;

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

pub fn remember_workspace(path: &str) -> AppResult<AppSettings> {
    let mut s = load_settings()?;
    s.recent_workspaces.retain(|p| p != path);
    s.recent_workspaces.insert(0, path.to_string());
    s.recent_workspaces.truncate(MAX_RECENT_WORKSPACES);
    if !s.open_workspaces.iter().any(|p| p == path) {
        s.open_workspaces.push(path.to_string());
    }
    save_settings(&s)?;
    Ok(s)
}

pub fn set_open_workspaces(paths: Vec<String>) -> AppResult<AppSettings> {
    let mut s = load_settings()?;
    s.open_workspaces = paths;
    save_settings(&s)?;
    Ok(s)
}

/// 记住新建 Workspace 时选用的父目录。
pub fn remember_workspace_parent(parent: &str) -> AppResult<AppSettings> {
    let mut s = load_settings()?;
    s.last_workspace_parent = parent.to_string();
    save_settings(&s)?;
    Ok(s)
}
