//! 读写全局 Git 配置入口 `~/.gitconfig`。
//!
//! 入口文件包含三块：`user.name` / `user.email`、目录 `includeIf`，以及其余键
//!（如 `init.defaultBranch`、`commit.template`）。被引用文件只提供自己的姓名和邮箱，其中的 include 不再展开。

use crate::error::{AppError, AppResult};
use crate::git_cli;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

/// 设置页展示的全局 Git 配置快照。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitConfigSnapshot {
    /// 固定为 `~/.gitconfig`。
    pub entry_path: String,
    pub entry_exists: bool,
    pub name: String,
    pub email: String,
    pub includes: Vec<GitIncludeRule>,
    /// 入口文件里除身份和 include 以外的键，如 `init.defaultbranch`。
    pub entries: Vec<GitConfigEntry>,
    /// 入口里还有本页不编辑的 include / 非目录 includeIf 时大于 0。
    pub unmanaged_include_count: u32,
    /// 当前仓库经 Git 解析后的生效身份；没有打开仓库时为 `None`。
    pub effective: Option<GitEffectiveIdentity>,
    /// 仓库本地 config 另有姓名或邮箱时给出，这些值会盖过全局。
    pub local_override: Option<GitLocalIdentity>,
}

/// 入口文件中的一条普通配置，不含身份和 include。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitConfigEntry {
    pub key: String,
    pub value: String,
}

/// 入口文件中的一条目录条件引用。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitIncludeRule {
    /// 写入 `includeIf` 的条件，如 `gitdir:~/work/`。
    pub condition: String,
    /// 配置文件路径，按入口文件中的原文（可含 `~`）。
    pub config_path: String,
    pub resolved_path: String,
    pub exists: bool,
    pub name: String,
    pub email: String,
    /// 被引用文件自身含 include / includeIf。本页不展开这些引用。
    pub nested_includes_ignored: bool,
}

/// `git config --show-origin` 给出的当前仓库生效身份。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitEffectiveIdentity {
    pub name: String,
    pub email: String,
    pub name_origin: String,
    pub email_origin: String,
}

/// 仓库本地 config 中的身份覆盖。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitLocalIdentity {
    pub name: Option<String>,
    pub email: Option<String>,
}

/// 读取 `~/.gitconfig` 与它的目录 includeIf。`repo_path` 用于询问当前仓库的生效身份。
pub fn snapshot(repo_path: Option<&str>) -> AppResult<GitConfigSnapshot> {
    let entry = global_gitconfig()?;
    let repo = repo_path
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    read_snapshot(&entry, repo.as_deref())
}

/// 把姓名和邮箱写入 `~/.gitconfig` 自身，不改 includeIf。
pub fn set_entry(name: &str, email: &str) -> AppResult<()> {
    let entry = global_gitconfig()?;
    write_user_identity(&entry, name, email)
}

/// 在入口写入或更新一条 `includeIf`，并写入目标文件自己的姓名和邮箱。
///
/// `previous_condition` 是改条件之前文件里的那条；与新条件不同时会先去掉旧键。
/// 不删除被引用的文件。
pub fn upsert_include(
    condition: &str,
    file_path: &str,
    name: &str,
    email: &str,
    previous_condition: Option<&str>,
) -> AppResult<()> {
    let entry = global_gitconfig()?;
    write_include(
        &entry,
        condition,
        file_path,
        name,
        email,
        previous_condition,
    )
}

/// 从 `~/.gitconfig` 去掉一条 includeIf。不删除它指向的文件。
pub fn remove_include(condition: &str) -> AppResult<()> {
    let entry = global_gitconfig()?;
    unset_include(&entry, condition)
}

/// 写入或更新入口文件里的一条普通配置。姓名、邮箱和 include 不走这里。
///
/// `previous_key` 是改键名之前的那条；不同时会先去掉旧键。
pub fn set_entry_key(key: &str, value: &str, previous_key: Option<&str>) -> AppResult<()> {
    let entry = global_gitconfig()?;
    write_entry_key(&entry, key, value, previous_key)
}

/// 从 `~/.gitconfig` 去掉一条普通配置。
pub fn unset_entry_key(key: &str) -> AppResult<()> {
    let entry = global_gitconfig()?;
    let key = key.trim();
    if key.is_empty() {
        return Err(AppError::msg("请指定要删除的配置键"));
    }
    validate_general_key(key)?;
    unset_config_key(&entry, key, false)
}

fn global_gitconfig() -> AppResult<PathBuf> {
    let home = dirs::home_dir().ok_or_else(|| AppError::msg("无法定位用户主目录"))?;
    Ok(home.join(".gitconfig"))
}

fn read_snapshot(entry: &Path, repo: Option<&Path>) -> AppResult<GitConfigSnapshot> {
    let home = dirs::home_dir();
    let pairs = list_config_file(entry)?;
    let mut includes = Vec::new();
    let mut entries = Vec::new();
    let mut unmanaged_include_count = 0u32;
    for (key, value) in &pairs {
        if let Some(condition) = include_if_condition(key) {
            if is_directory_include(&condition) {
                includes.push(read_include_rule(entry, &condition, value)?);
            } else {
                unmanaged_include_count += 1;
            }
        } else if is_include_directive(key) {
            unmanaged_include_count += 1;
        } else if is_general_entry(key) {
            entries.push(GitConfigEntry {
                key: key.clone(),
                value: value.clone(),
            });
        }
    }

    let (effective, local_override) = match repo.filter(|p| git_cli::is_git_toplevel(p)) {
        Some(repo) => (read_effective(repo), read_local_override(repo)),
        None => (None, None),
    };

    Ok(GitConfigSnapshot {
        entry_path: display_entry(entry, home.as_deref()),
        entry_exists: entry.exists(),
        name: last_value(&pairs, "user.name"),
        email: last_value(&pairs, "user.email"),
        includes,
        entries,
        unmanaged_include_count,
        effective,
        local_override,
    })
}

fn read_include_rule(
    entry: &Path,
    condition: &str,
    config_path: &str,
) -> AppResult<GitIncludeRule> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let resolved = expand_include_path(config_path, entry, &home);
    let leaf_pairs = list_config_file(&resolved)?;
    Ok(GitIncludeRule {
        condition: condition.to_string(),
        config_path: config_path.trim().to_string(),
        resolved_path: resolved.display().to_string(),
        exists: resolved.is_file(),
        name: last_value(&leaf_pairs, "user.name"),
        email: last_value(&leaf_pairs, "user.email"),
        nested_includes_ignored: leaf_pairs.iter().any(|(k, _)| is_include_directive(k)),
    })
}

fn write_user_identity(file: &Path, name: &str, email: &str) -> AppResult<()> {
    require_single_line("姓名", name)?;
    require_single_line("邮箱", email)?;
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent)?;
    }
    set_key(file, "user.name", name)?;
    set_key(file, "user.email", email)?;
    Ok(())
}

fn write_include(
    entry: &Path,
    condition: &str,
    file_path: &str,
    name: &str,
    email: &str,
    previous_condition: Option<&str>,
) -> AppResult<()> {
    let condition = normalize_include_condition(condition)?;
    let file_path = file_path.trim();
    if file_path.is_empty() {
        return Err(AppError::msg("请填写配置文件路径"));
    }
    require_single_line("配置文件路径", file_path)?;
    require_single_line("姓名", name)?;
    require_single_line("邮箱", email)?;

    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let resolved = expand_include_path(file_path, entry, &home);
    if same_file(&resolved, entry) {
        return Err(AppError::msg("条件配置不能引用入口文件本身"));
    }
    if let Some(parent) = resolved.parent() {
        fs::create_dir_all(parent)?;
    }

    if let Some(previous) = previous_condition.map(str::trim).filter(|s| !s.is_empty()) {
        if previous != condition {
            unset_include_key(entry, previous, true)?;
        }
    }
    set_key(entry, &include_config_key(&condition), file_path)?;
    write_user_identity(&resolved, name, email)?;
    Ok(())
}

fn write_entry_key(
    entry: &Path,
    key: &str,
    value: &str,
    previous_key: Option<&str>,
) -> AppResult<()> {
    let key = key.trim();
    let value = value.trim();
    validate_general_key(key)?;
    require_single_line("配置值", value)?;
    if let Some(parent) = entry.parent() {
        fs::create_dir_all(parent)?;
    }
    if let Some(previous) = previous_key.map(str::trim).filter(|s| !s.is_empty()) {
        if previous != key {
            validate_general_key(previous)?;
            unset_config_key(entry, previous, true)?;
        }
    }
    set_key(entry, key, value)
}

fn unset_config_key(file: &Path, key: &str, missing_ok: bool) -> AppResult<()> {
    let cwd = config_cwd(file);
    let result = git_at(
        &cwd,
        vec![
            "config".into(),
            "--file".into(),
            path_arg(file),
            "--unset-all".into(),
            key.into(),
        ],
        &[0],
    );
    match result {
        Ok(_) => Ok(()),
        Err(err) if missing_ok && is_missing_key(&err) => Ok(()),
        Err(err) if is_missing_key(&err) => Err(AppError::msg("没有找到这条配置")),
        Err(err) => Err(err),
    }
}

fn validate_general_key(key: &str) -> AppResult<()> {
    require_single_line("配置键", key)?;
    if key.is_empty() || key.contains(' ') || !key.contains('.') {
        return Err(AppError::msg("配置键形如 init.defaultBranch"));
    }
    if is_include_directive(key) {
        return Err(AppError::msg("include 写在按目录引用里"));
    }
    if !is_general_entry(key) {
        return Err(AppError::msg("姓名和邮箱写在入口里"));
    }
    Ok(())
}

/// 入口文件里可由「其他配置」编辑的键。身份和 include 各自有入口。
fn is_general_entry(key: &str) -> bool {
    if is_include_directive(key) {
        return false;
    }
    let key = key.to_ascii_lowercase();
    key != "user.name" && key != "user.email"
}

fn unset_include(entry: &Path, condition: &str) -> AppResult<()> {
    let condition = condition.trim();
    if condition.is_empty() {
        return Err(AppError::msg("请指定要删除的 includeIf"));
    }
    require_single_line("条件", condition)?;
    unset_include_key(entry, condition, false)
}

fn unset_include_key(entry: &Path, condition: &str, missing_ok: bool) -> AppResult<()> {
    let cwd = config_cwd(entry);
    let key = include_config_key(condition);
    let result = git_at(
        &cwd,
        vec![
            "config".into(),
            "--file".into(),
            path_arg(entry),
            "--unset".into(),
            key,
        ],
        &[0],
    );
    match result {
        Ok(_) => Ok(()),
        Err(err) if missing_ok && is_missing_key(&err) => Ok(()),
        Err(err) if is_missing_key(&err) => Err(AppError::msg("没有找到这条 includeIf")),
        Err(err) => Err(err),
    }
}

fn set_key(file: &Path, key: &str, value: &str) -> AppResult<()> {
    let cwd = config_cwd(file);
    git_at(
        &cwd,
        vec![
            "config".into(),
            "--file".into(),
            path_arg(file),
            "--replace-all".into(),
            key.into(),
            value.into(),
        ],
        &[0],
    )?;
    Ok(())
}

/// 列出单个配置文件自身的键值，不展开 include。文件不存在时为空。
fn list_config_file(file: &Path) -> AppResult<Vec<(String, String)>> {
    if !file.is_file() {
        return Ok(Vec::new());
    }
    let cwd = config_cwd(file);
    let out = git_at(
        &cwd,
        vec![
            "config".into(),
            "--file".into(),
            path_arg(file),
            "--null".into(),
            "--list".into(),
        ],
        &[0],
    )?;
    Ok(parse_null_list(&out))
}

fn read_effective(repo: &Path) -> Option<GitEffectiveIdentity> {
    let name = read_origin_get(repo, "user.name")?;
    let email = read_origin_get(repo, "user.email")?;
    if name.1.is_empty() && email.1.is_empty() {
        return None;
    }
    Some(GitEffectiveIdentity {
        name: name.1,
        email: email.1,
        name_origin: name.0,
        email_origin: email.0,
    })
}

fn read_origin_get(repo: &Path, key: &str) -> Option<(String, String)> {
    let out = git_at(
        repo,
        vec![
            "config".into(),
            "--show-origin".into(),
            "--get".into(),
            key.into(),
        ],
        &[0, 1],
    )
    .ok()?;
    if out.is_empty() {
        return Some((String::new(), String::new()));
    }
    let home = dirs::home_dir();
    match out.split_once('\t') {
        Some((origin, value)) => Some((shorten_origin(origin, home.as_deref()), value.to_string())),
        None => Some((String::new(), out)),
    }
}

fn read_local_override(repo: &Path) -> Option<GitLocalIdentity> {
    let name = read_local_get(repo, "user.name").filter(|s| !s.is_empty());
    let email = read_local_get(repo, "user.email").filter(|s| !s.is_empty());
    if name.is_none() && email.is_none() {
        return None;
    }
    Some(GitLocalIdentity { name, email })
}

fn read_local_get(repo: &Path, key: &str) -> Option<String> {
    let out = git_at(
        repo,
        vec![
            "config".into(),
            "--local".into(),
            "--get".into(),
            key.into(),
        ],
        &[0, 1],
    )
    .ok()?;
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn git_at(cwd: &Path, args: Vec<String>, ok_codes: &[i32]) -> AppResult<String> {
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    git_cli::run_git_ok_codes(cwd, &refs, ok_codes)
}

fn config_cwd(file: &Path) -> PathBuf {
    file.parent()
        .filter(|p| p.is_dir())
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn path_arg(path: &Path) -> String {
    path.display().to_string()
}

fn include_config_key(condition: &str) -> String {
    format!("includeIf.{condition}.path")
}

fn last_value(pairs: &[(String, String)], key: &str) -> String {
    pairs
        .iter()
        .rev()
        .find(|(k, _)| k.eq_ignore_ascii_case(key))
        .map(|(_, v)| v.clone())
        .unwrap_or_default()
}

fn is_missing_key(err: &AppError) -> bool {
    err.to_string().contains("exit 5")
}

fn require_single_line(label: &str, value: &str) -> AppResult<()> {
    if value.contains('\n') || value.contains('\0') {
        return Err(AppError::msg(format!("{label}不能包含换行")));
    }
    Ok(())
}

fn same_file(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

fn display_entry(entry: &Path, home: Option<&Path>) -> String {
    if home.is_some_and(|home| entry == home.join(".gitconfig")) {
        return "~/.gitconfig".into();
    }
    entry.display().to_string()
}

/// 从 `git config --null --list` 的输出取出键值。每条记录是 `key\nvalue`，以 NUL 结尾。
pub fn parse_null_list(raw: &str) -> Vec<(String, String)> {
    raw.split('\0')
        .filter(|record| !record.is_empty())
        .filter_map(|record| {
            let (key, value) = record.split_once('\n')?;
            if key.is_empty() {
                return None;
            }
            Some((key.to_string(), value.to_string()))
        })
        .collect()
}

/// `includeif.<subsection>.path` 的 subsection。subsection 里的点保留，例如 `gitdir:~/foo.bar/`。
pub fn include_if_condition(key: &str) -> Option<String> {
    const PREFIX: &str = "includeif.";
    if !key.to_ascii_lowercase().starts_with(PREFIX) {
        return None;
    }
    let rest = key.get(PREFIX.len()..)?;
    let (subsection, name) = rest.rsplit_once('.')?;
    if subsection.is_empty() || !name.eq_ignore_ascii_case("path") {
        return None;
    }
    Some(subsection.to_string())
}

/// 本页管理的目录条件：`gitdir:` 与 `gitdir/i:`。
pub fn is_directory_include(condition: &str) -> bool {
    let c = condition.to_ascii_lowercase();
    c.starts_with("gitdir/i:") || c.starts_with("gitdir:")
}

fn is_include_directive(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    key.starts_with("include.") || key.starts_with("includeif.")
}

/// 把 include 的 path 解析成绝对路径。`~/` 相对用户主目录，其余相对路径相对包含它的配置文件。
pub fn expand_include_path(raw: &str, including_file: &Path, home: &Path) -> PathBuf {
    let raw = raw.trim();
    if raw == "~" {
        return home.to_path_buf();
    }
    if let Some(rest) = raw.strip_prefix("~/") {
        return home.join(rest);
    }
    let path = Path::new(raw);
    if path.is_absolute() {
        return path.to_path_buf();
    }
    match including_file.parent() {
        Some(dir) => dir.join(path),
        None => path.to_path_buf(),
    }
}

/// 把用户输入收成 Git 的目录 includeIf。
///
/// `~/work` 写成 `gitdir:~/work/`。已含 `*` 或已以 `/` 结尾的模式保持原样。
pub fn normalize_include_condition(raw: &str) -> AppResult<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err(AppError::msg("请填写匹配目录"));
    }
    require_single_line("匹配目录", raw)?;
    let lower = raw.to_ascii_lowercase();
    let (prefix, pattern) = if let Some(rest) = strip_ascii_prefix(raw, &lower, "gitdir/i:") {
        ("gitdir/i:", rest)
    } else if let Some(rest) = strip_ascii_prefix(raw, &lower, "gitdir:") {
        ("gitdir:", rest)
    } else if raw.contains(':') {
        return Err(AppError::msg("只支持 gitdir 与 gitdir/i 条件"));
    } else {
        ("gitdir:", raw)
    };
    let pattern = pattern.trim();
    if pattern.is_empty() {
        return Err(AppError::msg("请填写匹配目录"));
    }
    let pattern = if pattern.contains('*') || pattern.ends_with('/') {
        pattern.to_string()
    } else {
        format!("{pattern}/")
    };
    Ok(format!("{prefix}{pattern}"))
}

fn strip_ascii_prefix<'a>(raw: &'a str, lower: &str, prefix: &str) -> Option<&'a str> {
    if lower.starts_with(prefix) {
        raw.get(prefix.len()..)
    } else {
        None
    }
}

fn shorten_origin(origin: &str, home: Option<&Path>) -> String {
    let Some(path) = origin.strip_prefix("file:") else {
        return origin.to_string();
    };
    let Some(home) = home else {
        return path.to_string();
    };
    let path_buf = Path::new(path);
    if let Ok(rest) = path_buf.strip_prefix(home) {
        let rel = rest.to_string_lossy().replace('\\', "/");
        if rel.is_empty() {
            return "~".into();
        }
        return format!("~/{rel}");
    }
    path.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn parses_null_list_and_keeps_dots_in_gitdir() {
        let raw = "user.name\nAda\0includeif.gitdir:~/foo.bar/.path\n~/.gitconfig-work\0include.path\n~/other\0";
        let pairs = parse_null_list(raw);
        assert_eq!(pairs.len(), 3);
        assert_eq!(
            include_if_condition(&pairs[1].0).as_deref(),
            Some("gitdir:~/foo.bar/")
        );
        assert_eq!(include_if_condition("include.path"), None);
        assert_eq!(include_if_condition("user.name"), None);
        assert!(is_directory_include("gitdir:~/foo.bar/"));
        assert!(is_directory_include("gitdir/i:~/Work/"));
        assert!(!is_directory_include("onbranch:main"));
        assert!(is_general_entry("init.defaultbranch"));
        assert!(is_general_entry("commit.template"));
        assert!(is_general_entry("core.autocrlf"));
        assert!(is_general_entry("filter.lfs.clean"));
        assert!(!is_general_entry("user.name"));
        assert!(!is_general_entry("user.email"));
        assert!(!is_general_entry("include.path"));
        assert!(!is_general_entry("includeif.gitdir:~/a/.path"));
    }

    #[test]
    fn expands_tilde_and_relative_include_paths() {
        let home = Path::new("/Users/aiden");
        let entry = Path::new("/Users/aiden/.gitconfig");
        assert_eq!(
            expand_include_path("~/.gitconfig_alauda", entry, home),
            PathBuf::from("/Users/aiden/.gitconfig_alauda")
        );
        assert_eq!(
            expand_include_path("leaf.gitconfig", entry, home),
            PathBuf::from("/Users/aiden/leaf.gitconfig")
        );
        assert_eq!(
            expand_include_path("/tmp/leaf", entry, home),
            PathBuf::from("/tmp/leaf")
        );
        assert_eq!(expand_include_path("~", entry, home), home);
    }

    #[test]
    fn normalizes_directory_patterns() {
        assert_eq!(
            normalize_include_condition("~/work").unwrap(),
            "gitdir:~/work/"
        );
        assert_eq!(
            normalize_include_condition("gitdir:~/work/").unwrap(),
            "gitdir:~/work/"
        );
        assert_eq!(
            normalize_include_condition("gitdir/i:~/Work").unwrap(),
            "gitdir/i:~/Work/"
        );
        assert_eq!(
            normalize_include_condition("~/src/**").unwrap(),
            "gitdir:~/src/**"
        );
        assert_eq!(
            normalize_include_condition("gitdir:~/foo.bar").unwrap(),
            "gitdir:~/foo.bar/"
        );
        assert!(normalize_include_condition("onbranch:main").is_err());
        assert!(normalize_include_condition("  ").is_err());
    }

    #[test]
    fn shortens_file_origin_under_home() {
        let home = Path::new("/Users/aiden");
        assert_eq!(
            shorten_origin("file:/Users/aiden/.gitconfig", Some(home)),
            "~/.gitconfig"
        );
        assert_eq!(
            shorten_origin("file:/tmp/repo/.git/config", Some(home)),
            "/tmp/repo/.git/config"
        );
    }

    #[test]
    fn round_trip_stops_at_the_included_file() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis();
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("git-config-test-{stamp}"));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let entry = dir.join("entry");
        let leaf = dir.join("leaf");
        let nested = dir.join("nested");

        write_user_identity(&entry, "Default", "d@example.com").unwrap();
        write_include(
            &entry,
            "~/work",
            &leaf.display().to_string(),
            "Work",
            "w@example.com",
            None,
        )
        .unwrap();
        write_user_identity(&nested, "Nested", "n@example.com").unwrap();
        set_key(&leaf, "include.path", &nested.display().to_string()).unwrap();
        set_key(&entry, "include.path", &nested.display().to_string()).unwrap();
        set_key(
            &entry,
            "includeIf.onbranch:main.path",
            &nested.display().to_string(),
        )
        .unwrap();

        let snap = read_snapshot(&entry, None).unwrap();
        assert_eq!(snap.name, "Default");
        assert_eq!(snap.email, "d@example.com");
        assert_eq!(snap.includes.len(), 1);
        assert_eq!(snap.includes[0].condition, "gitdir:~/work/");
        assert_eq!(snap.includes[0].name, "Work");
        assert_eq!(snap.includes[0].email, "w@example.com");
        assert!(snap.includes[0].exists);
        assert!(snap.includes[0].nested_includes_ignored);
        assert_eq!(snap.unmanaged_include_count, 2);
        assert!(snap.effective.is_none());
        assert!(snap.entries.iter().all(|e| e.key != "user.name"));

        write_entry_key(&entry, "init.defaultBranch", "main", None).unwrap();
        write_entry_key(&entry, "filter.lfs.required", "true", None).unwrap();
        let snap = read_snapshot(&entry, None).unwrap();
        assert!(snap
            .entries
            .iter()
            .any(|e| e.key == "init.defaultbranch" && e.value == "main"));
        assert!(snap
            .entries
            .iter()
            .any(|e| e.key == "filter.lfs.required" && e.value == "true"));
        write_entry_key(&entry, "init.defaultBranch", "trunk", Some("init.defaultbranch")).unwrap();
        let snap = read_snapshot(&entry, None).unwrap();
        assert_eq!(
            snap.entries
                .iter()
                .filter(|e| e.key == "init.defaultbranch")
                .count(),
            1
        );
        assert_eq!(
            snap.entries
                .iter()
                .find(|e| e.key == "init.defaultbranch")
                .map(|e| e.value.as_str()),
            Some("trunk")
        );
        unset_config_key(&entry, "init.defaultbranch", false).unwrap();
        unset_config_key(&entry, "filter.lfs.required", false).unwrap();

        write_include(
            &entry,
            "gitdir:~/src/",
            &leaf.display().to_string(),
            "Work",
            "w@example.com",
            Some("gitdir:~/work/"),
        )
        .unwrap();
        let snap = read_snapshot(&entry, None).unwrap();
        assert_eq!(snap.includes.len(), 1);
        assert_eq!(snap.includes[0].condition, "gitdir:~/src/");

        unset_include(&entry, "gitdir:~/src/").unwrap();
        let snap = read_snapshot(&entry, None).unwrap();
        assert!(snap.includes.is_empty());
        assert!(leaf.is_file());

        let _ = fs::remove_dir_all(&dir);
    }
}
