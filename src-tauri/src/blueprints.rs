use crate::error::{AppError, AppResult};
use crate::git_cli::{is_git_toplevel, run_git};
use crate::models::{
    Blueprint, BlueprintInstantiateError, BlueprintInstantiateMember, BlueprintInstantiateResult,
    BlueprintMember, BlueprintMemberPreview, BlueprintProjectInput, ProjectRef,
};
use crate::settings;
use crate::workspace;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

fn blueprints_path() -> AppResult<PathBuf> {
    Ok(settings::config_dir()?.join("blueprints.json"))
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn list_blueprints() -> AppResult<Vec<Blueprint>> {
    let path = blueprints_path()?;
    if !path.exists() {
        return Ok(vec![]);
    }
    let raw = fs::read_to_string(&path)?;
    let mut list: Vec<Blueprint> = serde_json::from_str(&raw).unwrap_or_default();
    list.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(list)
}

fn save_all(list: &[Blueprint]) -> AppResult<()> {
    let path = blueprints_path()?;
    let raw = serde_json::to_string_pretty(list)?;
    fs::write(path, raw)?;
    Ok(())
}

pub fn get_blueprint(id: &str) -> AppResult<Blueprint> {
    list_blueprints()?
        .into_iter()
        .find(|b| b.id == id)
        .ok_or_else(|| AppError::msg("未找到该蓝图"))
}

/// 新建或按 id 覆盖保存蓝图。
pub fn upsert_blueprint(mut bp: Blueprint) -> AppResult<Blueprint> {
    let name = bp.name.trim();
    if name.is_empty() {
        return Err(AppError::msg("请填写蓝图名称"));
    }
    if bp.members.is_empty() {
        return Err(AppError::msg("蓝图至少需要一个项目"));
    }
    bp.name = name.to_string();
    let ts = now_secs();
    let mut list = list_blueprints()?;
    if bp.id.is_empty() {
        bp.id = Uuid::new_v4().to_string();
        bp.created_at = ts;
        bp.updated_at = ts;
        for m in &mut bp.members {
            if m.id.is_empty() {
                m.id = Uuid::new_v4().to_string();
            }
        }
        list.push(bp.clone());
    } else {
        let Some(idx) = list.iter().position(|b| b.id == bp.id) else {
            return Err(AppError::msg("未找到该蓝图"));
        };
        bp.created_at = list[idx].created_at;
        bp.updated_at = ts;
        for m in &mut bp.members {
            if m.id.is_empty() {
                m.id = Uuid::new_v4().to_string();
            }
        }
        list[idx] = bp.clone();
    }
    save_all(&list)?;
    Ok(bp)
}

pub fn delete_blueprint(id: &str) -> AppResult<()> {
    let mut list = list_blueprints()?;
    let before = list.len();
    list.retain(|b| b.id != id);
    if list.len() == before {
        return Err(AppError::msg("未找到该蓝图"));
    }
    save_all(&list)?;
    Ok(())
}

/// 解析适合作为蓝图「源/起点」的分支（开发中的 feat 分支不应用作起点）。
/// 优先 origin 默认分支，其次本地 main → master → develop，最后才回退到当前分支。
fn resolve_source_branch(path: &Path, current: Option<&str>) -> Option<String> {
    if let Ok(head) = run_git(path, &["rev-parse", "--abbrev-ref", "origin/HEAD"]) {
        let name = head.trim();
        if !name.is_empty() && name != "origin/HEAD" {
            // origin/main → main
            let short = name.strip_prefix("origin/").unwrap_or(name);
            if !short.is_empty() {
                return Some(short.to_string());
            }
        }
    }

    for candidate in ["main", "master", "develop"] {
        if run_git(path, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{candidate}")])
            .is_ok()
        {
            return Some(candidate.to_string());
        }
        if run_git(
            path,
            &[
                "show-ref",
                "--verify",
                "--quiet",
                &format!("refs/remotes/origin/{candidate}"),
            ],
        )
        .is_ok()
        {
            return Some(candidate.to_string());
        }
    }

    current.map(|s| s.to_string()).filter(|s| !s.is_empty())
}

/// 由当前 Workspace 的项目列表生成并保存蓝图。
pub fn save_from_projects(name: &str, projects: Vec<BlueprintProjectInput>) -> AppResult<Blueprint> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::msg("请填写蓝图名称"));
    }
    if projects.is_empty() {
        return Err(AppError::msg("当前 Workspace 没有可保存的项目"));
    }

    let members: Vec<BlueprintMember> = projects
        .into_iter()
        .map(|p| {
            let folder = p.name.trim();
            let folder = if folder.is_empty() {
                Path::new(&p.path)
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| "project".into())
            } else {
                folder.to_string()
            };
            let source_branch =
                resolve_source_branch(Path::new(&p.path), p.branch.as_deref());
            BlueprintMember {
                id: Uuid::new_v4().to_string(),
                name: p.name,
                repo_key: p.repo_key,
                source_path: p.path,
                default_folder_name: folder,
                branch_policy: "suggested".into(),
                default_branch: source_branch,
                create_new_branch: false,
            }
        })
        .collect();

    upsert_blueprint(Blueprint {
        id: String::new(),
        name: name.to_string(),
        created_at: 0,
        updated_at: 0,
        members,
    })
}

fn suggested_branch(member: &BlueprintMember) -> Option<String> {
    member.default_branch.clone().filter(|s| !s.trim().is_empty())
}

/// 预检蓝图成员：源仓可达性与目标文件夹是否已存在。
pub fn preview_instantiate(
    blueprint_id: &str,
    workspace_root: &Path,
) -> AppResult<Vec<BlueprintMemberPreview>> {
    let bp = get_blueprint(blueprint_id)?;
    let root = workspace_root
        .canonicalize()
        .unwrap_or_else(|_| workspace_root.to_path_buf());

    let mut out = Vec::with_capacity(bp.members.len());
    for m in &bp.members {
        let source = PathBuf::from(&m.source_path);
        let (source_ok, source_error) = if !source.exists() {
            (false, Some("源路径不存在".into()))
        } else if !is_git_toplevel(&source) {
            (false, Some("源路径不是 Git 工作树根".into()))
        } else {
            (true, None)
        };
        let folder = m.default_folder_name.trim();
        let target = root.join(folder);
        out.push(BlueprintMemberPreview {
            member_id: m.id.clone(),
            name: m.name.clone(),
            folder_name: folder.to_string(),
            source_path: m.source_path.clone(),
            source_ok,
            source_error,
            folder_exists: target.exists(),
            suggested_branch: suggested_branch(m),
            branch_policy: m.branch_policy.clone(),
        });
    }
    Ok(out)
}

/// 将蓝图中的源分支短名解析为 worktree 起点。
/// 优先 `origin/<名>`，这样获取远程之后新分支落在远程尖端；没有该远程跟踪引用时再用本地同名分支。
fn resolve_start_ref(source: &Path, branch: &str) -> String {
    let b = branch.trim();
    if b.is_empty() {
        return b.to_string();
    }
    if b.contains('/') {
        return b.to_string();
    }
    let remote_ref = format!("refs/remotes/origin/{b}");
    if run_git(source, &["show-ref", "--verify", "--quiet", &remote_ref]).is_ok() {
        return format!("origin/{b}");
    }
    let local_ref = format!("refs/heads/{b}");
    if run_git(source, &["show-ref", "--verify", "--quiet", &local_ref]).is_ok() {
        return b.to_string();
    }
    b.to_string()
}

fn try_set_upstream_to_source(worktree: &Path, new_branch: &str, source_branch: &str) {
    let short = source_branch
        .trim()
        .strip_prefix("origin/")
        .unwrap_or(source_branch.trim());
    if short.is_empty() || new_branch.trim().is_empty() {
        return;
    }
    let upstream = format!("origin/{short}");
    let remote_ref = format!("refs/remotes/{upstream}");
    if run_git(worktree, &["show-ref", "--verify", "--quiet", &remote_ref]).is_err() {
        return;
    }
    let _ = crate::git_ops::set_upstream(worktree, new_branch.trim(), &upstream);
}

/// 在目标目录下按解析后的规格批量创建 worktree；失败项跳过并汇总。
pub fn instantiate(
    workspace_root: &Path,
    members: Vec<BlueprintInstantiateMember>,
) -> AppResult<BlueprintInstantiateResult> {
    if !workspace_root.exists() {
        fs::create_dir_all(workspace_root)?;
    }
    let root = workspace_root
        .canonicalize()
        .unwrap_or_else(|_| workspace_root.to_path_buf());

    let mut created: Vec<ProjectRef> = Vec::new();
    let mut errors: Vec<BlueprintInstantiateError> = Vec::new();

    for spec in members {
        if spec.skip {
            continue;
        }
        let folder = spec.folder_name.trim();
        if folder.is_empty() {
            errors.push(BlueprintInstantiateError {
                folder_name: String::new(),
                message: "文件夹名为空".into(),
            });
            continue;
        }

        let source = PathBuf::from(&spec.source_path);
        let start = spec
            .start_point
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| resolve_start_ref(&source, s));
        let new_branch = spec
            .new_branch
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());

        match workspace::add_worktree_project(
            &root,
            &source,
            folder,
            spec.branch.as_deref(),
            spec.branch_is_remote,
            new_branch.as_deref(),
            start.as_deref(),
        ) {
            Ok(project) => {
                if let (Some(nb), Some(st)) = (new_branch.as_deref(), start.as_deref()) {
                    try_set_upstream_to_source(Path::new(&project.path), nb, st);
                }
                created.push(project);
            }
            Err(e) => errors.push(BlueprintInstantiateError {
                folder_name: folder.to_string(),
                message: e.to_string(),
            }),
        }
    }

    Ok(BlueprintInstantiateResult {
        workspace_root: root.to_string_lossy().to_string(),
        created,
        errors,
    })
}
