//! 项目自定义命令配置：存于 `config_dir()/project_commands.json`，按 `repo_key` 分组。
use crate::error::{AppError, AppResult};
use crate::models::ProjectCommand;
use crate::settings;
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

type Store = HashMap<String, Vec<ProjectCommand>>;

/// 串行化读改写，避免并发保存互相覆盖。
static LOCK: Mutex<()> = Mutex::new(());

fn store_path() -> AppResult<PathBuf> {
    Ok(settings::config_dir()?.join("project_commands.json"))
}

fn load_store() -> AppResult<Store> {
    let path = store_path()?;
    if !path.exists() {
        return Ok(Store::new());
    }
    let raw = fs::read_to_string(path)?;
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

fn save_store(store: &Store) -> AppResult<()> {
    let path = store_path()?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_string_pretty(store)?)?;
    fs::rename(tmp, path)?;
    Ok(())
}

pub fn list_commands(repo_key: &str) -> AppResult<Vec<ProjectCommand>> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    Ok(load_store()?.remove(repo_key).unwrap_or_default())
}

pub fn get_command(repo_key: &str, command_id: &str) -> AppResult<ProjectCommand> {
    list_commands(repo_key)?
        .into_iter()
        .find(|c| c.id == command_id)
        .ok_or_else(|| AppError::msg("命令不存在或已被删除"))
}

/// 校验相对工作目录：不能是绝对路径，也不能用 `..` 跳出 worktree。
pub fn normalize_cwd(cwd: Option<&str>) -> AppResult<Option<String>> {
    let Some(raw) = cwd.map(str::trim).filter(|s| !s.is_empty() && *s != ".") else {
        return Ok(None);
    };
    let path = Path::new(raw);
    for comp in path.components() {
        match comp {
            Component::Normal(_) | Component::CurDir => {}
            _ => return Err(AppError::msg(format!("工作目录需为项目内的相对路径：{raw}"))),
        }
    }
    Ok(Some(raw.trim_end_matches('/').to_string()))
}

/// 整体替换某个仓库的命令列表（保持前端给出的顺序）。
pub fn save_commands(repo_key: &str, commands: Vec<ProjectCommand>) -> AppResult<Vec<ProjectCommand>> {
    if repo_key.trim().is_empty() {
        return Err(AppError::msg("缺少仓库标识"));
    }
    let mut cleaned = Vec::with_capacity(commands.len());
    for mut c in commands {
        c.name = c.name.trim().to_string();
        c.command = c.command.trim_end().to_string();
        if c.name.is_empty() {
            return Err(AppError::msg("命令名称不能为空"));
        }
        if c.command.trim().is_empty() {
            return Err(AppError::msg(format!("命令「{}」的内容不能为空", c.name)));
        }
        c.cwd = normalize_cwd(c.cwd.as_deref())?;
        if c.id.trim().is_empty() {
            c.id = Uuid::new_v4().to_string();
        }
        cleaned.push(c);
    }

    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_store()?;
    if cleaned.is_empty() {
        store.remove(repo_key);
    } else {
        store.insert(repo_key.to_string(), cleaned.clone());
    }
    save_store(&store)?;
    Ok(cleaned)
}

#[tauri::command]
pub fn list_project_commands(repo_key: String) -> Result<Vec<ProjectCommand>, String> {
    list_commands(&repo_key).map_err(String::from)
}

#[tauri::command]
pub fn save_project_commands(
    repo_key: String,
    commands: Vec<ProjectCommand>,
) -> Result<Vec<ProjectCommand>, String> {
    save_commands(&repo_key, commands).map_err(String::from)
}

#[cfg(test)]
mod tests {
    use super::normalize_cwd;

    #[test]
    fn cwd_must_stay_inside_project() {
        assert_eq!(normalize_cwd(None).unwrap(), None);
        assert_eq!(normalize_cwd(Some(" . ")).unwrap(), None);
        assert_eq!(normalize_cwd(Some("deploy/")).unwrap(), Some("deploy".into()));
        assert!(normalize_cwd(Some("../other")).is_err());
        assert!(normalize_cwd(Some("/etc")).is_err());
        assert!(normalize_cwd(Some("a/../../b")).is_err());
    }
}
