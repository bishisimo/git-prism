use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceScan {
    pub id: String,
    pub name: String,
    pub root_path: String,
    pub kind: String,
    pub is_git_root: bool,
    pub projects: Vec<ProjectRef>,
    pub workspace_files: Vec<FileEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRef {
    pub id: String,
    pub name: String,
    pub path: String,
    pub is_worktree: bool,
    pub repo_key: String,
    pub branch: Option<String>,
    pub summary: ProjectGitSummary,
    /// 规范化远程 URL（跨 clone / worktree / workspace 对齐同一远程）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_key: Option<String>,
    /// 远程短名展示，如 `org/repo`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_label: Option<String>,
}

/// `git worktree list --porcelain` 中的一棵工作树。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInfo {
    pub path: String,
    /// HEAD OID；无法解析时为空。
    #[serde(default)]
    pub head: String,
    /// 检出的本地分支短名；detached 时为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    pub is_main: bool,
    /// 是否为调用方传入的当前项目路径。
    pub is_current: bool,
    pub locked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lock_reason: Option<String>,
    pub prunable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectGitSummary {
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub checked_at: Option<u64>,
    pub dirty: bool,
    pub staged_count: u32,
    pub unstaged_count: u32,
    pub conflicted: bool,
    pub ahead: u32,
    pub behind: u32,
    /// e.g. `origin/main`
    #[serde(default)]
    pub upstream: Option<String>,
    /// e.g. `origin`
    #[serde(default)]
    pub remote_short: Option<String>,
    /// `none` | `rebase` | `merge` | `cherry-pick`
    #[serde(default = "default_op_none")]
    pub op: String,
    /// HEAD 指向的提交；空仓库为 None。切换分支、提交、reset 都会改变它。
    #[serde(default)]
    pub head: Option<String>,
}

fn default_op_none() -> String {
    "none".into()
}

impl Default for ProjectGitSummary {
    fn default() -> Self {
        Self {
            error: None,
            checked_at: None,
            dirty: false,
            staged_count: 0,
            unstaged_count: 0,
            conflicted: false,
            ahead: 0,
            behind: 0,
            upstream: None,
            remote_short: None,
            op: "none".into(),
            head: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteInfo {
    pub name: String,
    pub fetch_url: String,
    pub push_url: Option<String>,
}

/// 切换分支前的工作区风险：仅当本地改动会被目标分支覆盖时才算有风险。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutRisk {
    /// 工作区是否有未提交改动（含未跟踪文件）。
    pub dirty: bool,
    /// 切换到目标分支时会被覆盖、因而有丢失风险的路径。
    pub overwrite_files: Vec<String>,
    /// 目标本地分支已在另一 worktree 检出时的路径。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub occupied_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PushOptions {
    pub remote: Option<String>,
    pub refspec: Option<String>,
    #[serde(default)]
    pub set_upstream: bool,
    #[serde(default)]
    pub tags: bool,
    #[serde(default)]
    pub force_with_lease: bool,
    #[serde(default)]
    pub force: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeFile {
    pub path: String,
    pub status: String,
    pub staged: bool,
    /// True when the entry is a directory (e.g. ignored `config/`).
    #[serde(default)]
    pub is_dir: bool,
    /// Unmerged / conflict path.
    #[serde(default)]
    pub conflicted: bool,
    /// Rename/copy source path.
    #[serde(default)]
    pub old_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangesPayload {
    pub files: Vec<ChangeFile>,
    /// Ignored untracked paths (from `git status --ignored`); empty unless requested.
    #[serde(default)]
    pub ignored: Vec<ChangeFile>,
    pub branch: Option<String>,
}

/// Structured file change for commit / range browsers.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeFileEntry {
    pub path: String,
    pub status: String,
    #[serde(default)]
    pub old_path: Option<String>,
    #[serde(default)]
    pub conflicted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RangeFilesPayload {
    pub files: Vec<ChangeFileEntry>,
    pub commit_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoOpState {
    /// `none` | `rebase` | `merge` | `cherry-pick`
    pub op: String,
    pub step_label: Option<String>,
    pub conflicted_files: Vec<String>,
    /// Rebase onto commit (short or name).
    #[serde(default)]
    pub onto: Option<String>,
    /// Branch being rebased (e.g. `feature/login`).
    #[serde(default)]
    pub head_name: Option<String>,
    /// Commit currently being applied / stopped on.
    #[serde(default)]
    pub current_hash: Option<String>,
    #[serde(default)]
    pub current_subject: Option<String>,
    /// `none` | `conflict` | `edit` | `message`
    #[serde(default)]
    pub stop_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebaseTodoItem {
    pub hash: String,
    pub subject: String,
    /// 该提交的冲突路径。
    #[serde(default)]
    pub files: Vec<String>,
    /// 是否为当前停住、正在处理的提交。
    #[serde(default)]
    pub current: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RebaseConflictScan {
    pub commits: Vec<RebaseTodoItem>,
}

/// Result of starting `git rebase`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebaseResult {
    /// `ok` | `conflict`
    pub status: String,
    pub message: String,
    pub conflict: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictStages {
    pub base: Option<String>,
    pub ours: Option<String>,
    pub theirs: Option<String>,
}

/// AI：单文件冲突说明（当前侧 / 基线侧 / 关注点）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictExplainResult {
    pub current_side: String,
    pub baseline_side: String,
    pub focus_points: Vec<String>,
}

/// AI：单 hunk 策略建议。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictHunkSuggestion {
    /// `take_current` | `take_baseline` | `take_both` | `manual`
    pub action: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddGitignoreResult {
    pub pattern: String,
    pub already_existed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchInfo {
    pub name: String,
    pub is_current: bool,
    pub is_remote: bool,
    pub upstream: Option<String>,
    /// 相对 upstream 待推送提交数；无 upstream 时为 0。
    #[serde(default)]
    pub ahead: u32,
    /// 相对 upstream 待拉取提交数；无 upstream 时为 0。
    #[serde(default)]
    pub behind: u32,
    /// 该本地分支被哪棵 worktree 检出；远程分支为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked_out_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitItem {
    pub hash: String,
    pub short_hash: String,
    pub subject: String,
    pub author: String,
    pub relative_time: String,
    /// Full parent hashes; empty for root commits.
    #[serde(default)]
    pub parents: Vec<String>,
}

/// 一条 `git reflog` 记录。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReflogEntry {
    pub hash: String,
    pub short_hash: String,
    /// 如 `HEAD@{3}`
    pub selector: String,
    /// 选择器中的序号（`HEAD@{3}` → 3）
    pub index: u32,
    /// reflog 动作说明，如 `commit: …` / `reset: moving to …`
    pub action: String,
    pub relative_time: String,
    /// 目标提交的 subject
    pub subject: String,
}

/// Result of cherry-picking one or more commits onto the current branch.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CherryPickResult {
    /// `ok` | `noop` | `conflict`
    pub status: String,
    pub message: String,
    pub applied: usize,
    pub skipped: usize,
    pub conflict: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeNode {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub git_status: Option<String>,
    pub children: Option<Vec<TreeNode>>,
}

/// 工作区文件指纹（mtime 毫秒 + size），用于条件写与外部变更检测。
/// 使用毫秒而非纳秒，以便在 JS Number 安全整数范围内传递。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeFileFingerprint {
    pub mtime_ms: u64,
    pub size: u64,
}

/// `read_file` 结果：正文 + 指纹；`truncated` 表示已达大小上限。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeFileRead {
    pub content: String,
    pub mtime_ms: u64,
    pub size: u64,
    pub truncated: bool,
}

/// 一次正文搜索命中（路径 + 行号 + 行文本）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrepHit {
    pub path: String,
    pub line: u32,
    pub text: String,
}

/// `git grep` 结果；`truncated` 表示已达命中上限。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrepPayload {
    pub hits: Vec<GrepHit>,
    pub truncated: bool,
    pub query: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameCommitInfo {
    pub author: String,
    pub time: String,
    pub summary: String,
    pub short_commit: String,
}

/// Inclusive line range attributed to one commit.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameRange {
    pub start: u32,
    pub end: u32,
    pub commit: String,
}

/// Compact blame result: commit metadata once, line attribution as ranges.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlamePayload {
    pub commits: std::collections::HashMap<String, BlameCommitInfo>,
    pub ranges: Vec<BlameRange>,
}

/// 外观偏好：主题 / 配色 / UI 字体 / 字号。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppearanceSettings {
    /// light | dark | system
    #[serde(default = "default_theme")]
    pub theme: String,
    /// sky | vermilion | bamboo
    #[serde(default = "default_color_scheme")]
    pub color_scheme: String,
    /// source-sans | jetbrains-mono | system
    #[serde(default = "default_ui_font")]
    pub ui_font: String,
    /// 12 | 13 | 14 | 15 | 16
    #[serde(default = "default_font_size")]
    pub font_size: u32,
}

fn default_theme() -> String {
    "dark".into()
}

fn default_color_scheme() -> String {
    "sky".into()
}

fn default_ui_font() -> String {
    "source-sans".into()
}

fn default_font_size() -> u32 {
    13
}

impl Default for AppearanceSettings {
    fn default() -> Self {
        Self {
            theme: default_theme(),
            color_scheme: default_color_scheme(),
            ui_font: default_ui_font(),
            font_size: default_font_size(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub restore_session: bool,
    pub scan_depth: u32,
    pub diff_mode: String,
    pub external_editor: String,
    pub recent_workspaces: Vec<String>,
    pub open_workspaces: Vec<String>,
    /// 新建 Workspace 的默认父目录（支持 `~`），可在设置中修改。
    #[serde(default = "default_workspace_parent")]
    pub default_workspace_parent: String,
    /// 最近一次新建时使用的父目录，优先于默认父目录预填。
    #[serde(default)]
    pub last_workspace_parent: String,
    #[serde(default)]
    pub git: GitSettings,
    pub ai: AiSettings,
    #[serde(default)]
    pub appearance: AppearanceSettings,
    /// 按仓库 common-dir（repoKey）持久化的收藏分支名
    #[serde(default)]
    pub favorite_branches: HashMap<String, Vec<String>>,
    /// 按仓库持久化的 Branches 对比分支名（用于提交图 tip 标注）
    #[serde(default)]
    pub compare_branches: HashMap<String, Vec<String>>,
    /// 按远程仓库订阅的开发基线分支（与 workspace / worktree 无关）。
    #[serde(default)]
    pub watched_baselines: Vec<BranchWatch>,
    /// `remoteKey::branch` → 上次探测到的 tip OID。
    #[serde(default)]
    pub watch_tips: HashMap<String, String>,
    /// 基线 tip 变更通知（跨会话保留未读）。
    #[serde(default)]
    pub watch_events: Vec<WatchEvent>,
    /// rootPath → 最近一次打开时记下的元数据，供工作区切换面板展示与搜索。
    #[serde(default)]
    pub workspace_meta: HashMap<String, WorkspaceMeta>,
    /// 固定在切换面板顶部的工作区 rootPath（保持用户固定的先后顺序）。
    #[serde(default)]
    pub pinned_workspaces: Vec<String>,
}

/// 工作区最近一次扫描时的轻量快照。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceMeta {
    pub name: String,
    /// 毫秒时间戳。
    pub last_opened_at: i64,
    pub project_count: u32,
    #[serde(default)]
    pub project_names: Vec<String>,
}

/// 订阅某远程仓库的基线分支（如 main / develop）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchWatch {
    pub remote_key: String,
    /// 探测用的 remote 名提示（通常 `origin`）。
    pub remote_name: String,
    pub branch: String,
    /// 展示名，如 `org/repo`。
    pub label: String,
    #[serde(default)]
    pub created_at: i64,
}

/// 基线变更区间内的单条提交摘要。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchCommitSummary {
    pub hash: String,
    pub author: String,
    pub subject: String,
}

/// 基线 tip 变更区间摘要（作者 / 近期提交）。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WatchRangeSummary {
    pub commit_count: u32,
    pub authors: Vec<String>,
    pub commits: Vec<WatchCommitSummary>,
}

/// 基线分支远程 tip 变更事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchEvent {
    pub id: String,
    pub remote_key: String,
    pub label: String,
    pub branch: String,
    pub old_tip: String,
    pub new_tip: String,
    pub detected_at: i64,
    #[serde(default)]
    pub read: bool,
    /// `old..new` 提交数；无法解析时为 0。
    #[serde(default)]
    pub commit_count: u32,
    /// 区间内提交作者（去重，有上限）。
    #[serde(default)]
    pub authors: Vec<String>,
    /// 区间内最近若干提交（用于展示谁改了什么）。
    #[serde(default)]
    pub commits: Vec<WatchCommitSummary>,
}

/// 仓库主远程身份（用于订阅对齐）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteIdentity {
    pub remote_key: String,
    pub remote_name: String,
    pub label: String,
    pub fetch_url: String,
}

/// App-level Git defaults (not per-repo remote URLs).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitSettings {
    /// Hint when repo has no push.default: simple | current | upstream
    pub push_default: String,
    pub push_tags_by_default: bool,
    pub allow_force_with_lease: bool,
    pub allow_force: bool,
    pub fetch_before_push: bool,
    /// fetch / push / pull 等远程操作超时（秒）；超时后中止子进程。
    #[serde(default = "default_remote_timeout_secs")]
    pub remote_timeout_secs: u64,
}

fn default_remote_timeout_secs() -> u64 {
    120
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSettings {
    pub provider: String,
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub format: String,
    pub custom_template: String,
    pub language: String,
    pub verbosity: String,
    pub max_diff_chars: usize,
    /// AI 请求超时（秒）；缺省 60，范围建议 5–600。
    #[serde(default = "default_ai_timeout_secs")]
    pub timeout_secs: u64,
    /// 是否允许 AI 辅助冲突说明/建议（变基等）。
    #[serde(default = "default_true")]
    pub assist_conflicts: bool,
}

fn default_ai_timeout_secs() -> u64 {
    60
}

fn default_true() -> bool {
    true
}

fn default_workspace_parent() -> String {
    "~/workspaces".into()
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            restore_session: true,
            scan_depth: 1,
            diff_mode: "unified".into(),
            external_editor: String::new(),
            recent_workspaces: vec![],
            open_workspaces: vec![],
            default_workspace_parent: default_workspace_parent(),
            last_workspace_parent: String::new(),
            git: GitSettings::default(),
            ai: AiSettings::default(),
            appearance: AppearanceSettings::default(),
            favorite_branches: HashMap::new(),
            compare_branches: HashMap::new(),
            watched_baselines: Vec::new(),
            watch_tips: HashMap::new(),
            watch_events: Vec::new(),
            workspace_meta: HashMap::new(),
            pinned_workspaces: Vec::new(),
        }
    }
}

/// 当前查看分支相对某条对比分支的位置。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareRefInfo {
    pub name: String,
    /// 对比分支 tip 的完整哈希
    pub tip: String,
    /// 当前分支有、对比分支没有的提交数
    pub ahead: u32,
    /// 对比分支有、当前分支没有的提交数
    pub behind: u32,
    /// 两分支最近共同祖先；无法解析时为 `None`
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merge_base: Option<String>,
    /// 仅在当前分支上的提交哈希（相对本对比分支，有上限）
    #[serde(default)]
    pub ahead_hashes: Vec<String>,
    /// 仅在对比分支上的提交哈希（相对当前分支，有上限）
    #[serde(default)]
    pub behind_hashes: Vec<String>,
}

/// 对比摘要：当前分支 tip + 各对比分支相对位置。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchComparePayload {
    pub head_tip: String,
    pub refs: Vec<CompareRefInfo>,
}

impl Default for GitSettings {
    fn default() -> Self {
        Self {
            push_default: "simple".into(),
            push_tags_by_default: false,
            allow_force_with_lease: true,
            allow_force: false,
            fetch_before_push: false,
            remote_timeout_secs: default_remote_timeout_secs(),
        }
    }
}

impl Default for AiSettings {
    fn default() -> Self {
        Self {
            provider: "openai_compatible".into(),
            base_url: "https://api.openai.com/v1".into(),
            api_key: String::new(),
            model: "gpt-4.1-mini".into(),
            format: "conventional".into(),
            custom_template: "{type}({scope}): {subject}\n\n{body}".into(),
            language: "zh-CN".into(),
            verbosity: "concise".into(),
            max_diff_chars: 12_000,
            timeout_secs: default_ai_timeout_secs(),
            assist_conflicts: true,
        }
    }
}

/// 可复用的多仓 Workspace 模板。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Blueprint {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub members: Vec<BlueprintMember>,
}

/// 蓝图中的单个组成仓配方。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlueprintMember {
    pub id: String,
    pub name: String,
    pub repo_key: String,
    /// 本机可作为 `git worktree add` 源的路径（主仓或同仓 worktree）。
    pub source_path: String,
    pub default_folder_name: String,
    /// 保留兼容；创建时固定以 default_branch 为起点并跟踪 origin/<该分支>
    pub branch_policy: String,
    pub default_branch: Option<String>,
    #[serde(default)]
    pub create_new_branch: bool,
}

/// 从当前 Workspace 项目生成蓝图成员时的输入。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlueprintProjectInput {
    pub name: String,
    pub path: String,
    pub repo_key: String,
    pub branch: Option<String>,
}

/// 实例化前对某个成员的预检结果。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlueprintMemberPreview {
    pub member_id: String,
    pub name: String,
    pub folder_name: String,
    pub source_path: String,
    pub source_ok: bool,
    pub source_error: Option<String>,
    pub folder_exists: bool,
    pub suggested_branch: Option<String>,
    pub branch_policy: String,
}

/// 前端解析后的成员实例化规格（分支选择在 UI 完成）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlueprintInstantiateMember {
    pub source_path: String,
    pub folder_name: String,
    pub branch: Option<String>,
    #[serde(default)]
    pub branch_is_remote: bool,
    pub new_branch: Option<String>,
    pub start_point: Option<String>,
    /// 跳过该成员。
    #[serde(default)]
    pub skip: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlueprintInstantiateError {
    pub folder_name: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlueprintInstantiateResult {
    pub workspace_root: String,
    pub created: Vec<ProjectRef>,
    pub errors: Vec<BlueprintInstantiateError>,
}

/// 项目自定义命令（repo 级配置，按 `repo_key` 共享给所有 worktree）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCommand {
    pub id: String,
    pub name: String,
    /// 交给用户 shell 执行的脚本，可多行。
    pub command: String,
    /// 相对 worktree 根目录的工作目录；空表示根目录。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    /// 执行前是否二次确认。
    #[serde(default)]
    pub confirm: bool,
}

/// 一次命令运行的状态快照。`status`：running / success / failed / stopped。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRunInfo {
    pub run_id: String,
    pub project_path: String,
    pub command_id: String,
    pub command_name: String,
    pub command: String,
    pub cwd: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// 毫秒时间戳。
    pub started_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<i64>,
}

/// 一行日志；`stream`：out / err / sys。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskLogLine {
    pub seq: u64,
    pub stream: &'static str,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskLogChunk {
    pub run: TaskRunInfo,
    pub lines: Vec<TaskLogLine>,
    /// 缓冲区内最早一行的序号；大于 1 表示更早的日志已被丢弃。
    pub first_seq: u64,
}

/// `task-output` 事件载荷。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskOutputEvent {
    pub run_id: String,
    pub lines: Vec<TaskLogLine>,
}
