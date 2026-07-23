//! Task 层：各场景的 prompt 与结果解析；不关心 HTTP。

use super::provider;
use crate::error::{AppError, AppResult};
use crate::models::{AiSettings, ConflictExplainResult, ConflictHunkSuggestion};

/// 冲突类任务的操作上下文。
pub struct ConflictAiMeta<'a> {
    pub op: &'a str,
    pub direction: &'a str,
    pub step_label: Option<&'a str>,
    pub current_commit: Option<&'a str>,
    pub file: &'a str,
}

/// 根据 staged diff 生成 commit message。
pub async fn generate_commit_message(
    ai: &AiSettings,
    diff: &str,
    branch: Option<&str>,
) -> AppResult<String> {
    let system = build_commit_system_prompt(ai);
    let user = format!(
        "Branch: {}\n\nStaged diff:\n```\n{}\n```",
        branch.unwrap_or("(unknown)"),
        diff
    );
    provider::complete(ai, &system, &user).await
}

/// 用固定小 diff 探测连接是否可用。
pub async fn test_connection(ai: &AiSettings) -> AppResult<String> {
    let sample = "diff --git a/demo.txt b/demo.txt\n@@ -1 +1 @@\n-hello\n+hello world\n";
    generate_commit_message(ai, sample, Some("main")).await
}

/// 解释单文件冲突：当前侧 vs 基线侧含义与关注点。
pub async fn explain_conflict(
    ai: &AiSettings,
    meta: &ConflictAiMeta<'_>,
    current_label: &str,
    baseline_label: &str,
    current_excerpt: &str,
    baseline_excerpt: &str,
) -> AppResult<ConflictExplainResult> {
    ensure_assist(ai)?;
    let lang = lang_line(ai);
    let system = format!(
        "你是资深工程师，协助理解 Git 变基/合并冲突。\n\
         {lang}\n\
         只输出 JSON 对象，不要 Markdown，不要其它文字。字段：\n\
         {{\"currentSide\":\"...\",\"baselineSide\":\"...\",\"focusPoints\":[\"...\"]}}\n\
         规则：每侧说明 ≤2 句；focusPoints 1～4 条短句；不要编造 diff 中不存在的内容；不要给出可直接执行的完整补丁。"
    );
    let user = format!(
        "操作: {op}\n方向: {direction}\n进度: {step}\n正在应用: {current}\n文件: {file}\n\
         当前侧标签: {current_label}\n基线侧标签: {baseline_label}\n\n\
         当前侧摘录:\n```\n{current_excerpt}\n```\n\n基线侧摘录:\n```\n{baseline_excerpt}\n```",
        op = meta.op,
        direction = meta.direction,
        step = meta.step_label.unwrap_or("-"),
        current = meta.current_commit.unwrap_or("-"),
        file = meta.file,
        current_label = current_label,
        baseline_label = baseline_label,
        current_excerpt = current_excerpt,
        baseline_excerpt = baseline_excerpt,
    );
    let raw = provider::complete(ai, &system, &user).await?;
    Ok(parse_explain(&raw))
}

/// 单 hunk 策略建议。
pub async fn suggest_conflict_hunk(
    ai: &AiSettings,
    meta: &ConflictAiMeta<'_>,
    current_label: &str,
    baseline_label: &str,
    current_hunk: &str,
    baseline_hunk: &str,
) -> AppResult<ConflictHunkSuggestion> {
    ensure_assist(ai)?;
    let lang = lang_line(ai);
    let system = format!(
        "你是资深工程师，为单个冲突块给出合并策略建议。\n\
         {lang}\n\
         只输出 JSON：{{\"action\":\"take_current|take_baseline|take_both|manual\",\"reason\":\"...\"}}\n\
         action 含义：take_current=采用当前侧；take_baseline=采用基线侧；take_both=两侧都要；manual=需手改。\n\
         reason 一两句；不要输出补丁代码。"
    );
    let user = format!(
        "操作: {op}\n文件: {file}\n当前侧({current_label}):\n```\n{current_hunk}\n```\n\n\
         基线侧({baseline_label}):\n```\n{baseline_hunk}\n```",
        op = meta.op,
        file = meta.file,
        current_label = current_label,
        baseline_label = baseline_label,
        current_hunk = current_hunk,
        baseline_hunk = baseline_hunk,
    );
    let raw = provider::complete(ai, &system, &user).await?;
    Ok(parse_suggestion(&raw))
}

/// 单 hunk 合并文本草案（纯文本）。
pub async fn draft_conflict_hunk(
    ai: &AiSettings,
    meta: &ConflictAiMeta<'_>,
    current_label: &str,
    baseline_label: &str,
    current_hunk: &str,
    baseline_hunk: &str,
) -> AppResult<String> {
    ensure_assist(ai)?;
    let lang = lang_line(ai);
    let system = format!(
        "你是资深工程师，根据冲突两侧生成合并后的代码/文本草案。\n\
         {lang}\n\
         只输出合并后的正文，不要解释、不要 Markdown 围栏、不要冲突标记。"
    );
    let user = format!(
        "文件: {file}\n操作: {op}\n当前侧({current_label}):\n```\n{current_hunk}\n```\n\n\
         基线侧({baseline_label}):\n```\n{baseline_hunk}\n```",
        file = meta.file,
        op = meta.op,
        current_label = current_label,
        baseline_label = baseline_label,
        current_hunk = current_hunk,
        baseline_hunk = baseline_hunk,
    );
    provider::complete(ai, &system, &user).await
}

/// 截断过长摘录，避免撑爆上下文。
pub fn truncate_for_ai(s: &str, max_chars: usize) -> String {
    if s.len() <= max_chars {
        return s.to_string();
    }
    let mut end = max_chars.min(s.len());
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n\n…(truncated)", &s[..end])
}

fn ensure_assist(ai: &AiSettings) -> AppResult<()> {
    if !ai.assist_conflicts {
        return Err(AppError::msg("已在设置中关闭「AI 辅助冲突」"));
    }
    Ok(())
}

fn lang_line(ai: &AiSettings) -> &'static str {
    match ai.language.as_str() {
        "en" => "Respond in English.",
        _ => "用简体中文回答。",
    }
}

fn build_commit_system_prompt(ai: &AiSettings) -> String {
    let lang = match ai.language.as_str() {
        "en" => "Write the commit message in English.",
        _ => "用简体中文撰写 commit message。",
    };
    let verbosity = match ai.verbosity.as_str() {
        "detailed" => "详细：标题一行 + 空行 + 3-6 条要点正文。",
        "standard" => "标准：标题一行，必要时加一行简短说明。",
        _ => "简洁：只输出一行标题，不超过 72 字符。",
    };
    let format = match ai.format.as_str() {
        "free" => "自由格式，不要强制 type(scope)。".to_string(),
        "custom" => format!("严格按此模板输出（可省略空字段）：\n{}", ai.custom_template),
        _ => "使用 Conventional Commits：type(scope): subject。type 取 feat|fix|refactor|docs|chore|test|perf 之一。".into(),
    };

    format!(
        "你是资深工程师，根据 staged diff 生成 Git commit message。\n\
         规则：\n\
         - 只输出 commit message 正文，不要解释、不要引号包裹整段。\n\
         - {lang}\n\
         - {verbosity}\n\
         - {format}\n\
         - 准确反映 diff，不要编造未出现的改动。"
    )
}

fn extract_json_object(s: &str) -> Option<&str> {
    let start = s.find('{')?;
    let end = s.rfind('}')?;
    if end <= start {
        return None;
    }
    Some(&s[start..=end])
}

fn parse_explain(raw: &str) -> ConflictExplainResult {
    let json_str = extract_json_object(raw).unwrap_or(raw);
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(json_str) {
        let current = v["currentSide"]
            .as_str()
            .or_else(|| v["current_side"].as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let baseline = v["baselineSide"]
            .as_str()
            .or_else(|| v["baseline_side"].as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let focus = v["focusPoints"]
            .as_array()
            .or_else(|| v["focus_points"].as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        if !current.is_empty() || !baseline.is_empty() {
            return ConflictExplainResult {
                current_side: current,
                baseline_side: baseline,
                focus_points: focus,
            };
        }
    }
    ConflictExplainResult {
        current_side: raw.trim().to_string(),
        baseline_side: String::new(),
        focus_points: Vec::new(),
    }
}

fn parse_suggestion(raw: &str) -> ConflictHunkSuggestion {
    let json_str = extract_json_object(raw).unwrap_or(raw);
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(json_str) {
        let action = v["action"].as_str().unwrap_or("manual").trim().to_string();
        let action = match action.as_str() {
            "take_current" | "take_baseline" | "take_both" | "manual" => action,
            _ => "manual".into(),
        };
        let reason = v["reason"].as_str().unwrap_or("").trim().to_string();
        return ConflictHunkSuggestion { action, reason };
    }
    ConflictHunkSuggestion {
        action: "manual".into(),
        reason: raw.trim().to_string(),
    }
}
