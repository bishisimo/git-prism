use crate::error::{AppError, AppResult};
use crate::models::AiSettings;
use serde_json::json;
use std::time::Duration;

pub async fn generate_commit_message(ai: &AiSettings, diff: &str, branch: Option<&str>) -> AppResult<String> {
    let system = build_system_prompt(ai);
    let user = format!(
        "Branch: {}\n\nStaged diff:\n```\n{}\n```",
        branch.unwrap_or("(unknown)"),
        diff
    );

    match ai.provider.as_str() {
        "anthropic_compatible" => call_anthropic(ai, &system, &user).await,
        "ollama" => call_openai_compatible(ai, &system, &user, true).await,
        _ => call_openai_compatible(ai, &system, &user, false).await,
    }
}

fn request_timeout(ai: &AiSettings) -> Duration {
    let secs = match ai.timeout_secs {
        0 => 60,
        n => n.clamp(5, 600),
    };
    Duration::from_secs(secs)
}

fn http_client(ai: &AiSettings) -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(request_timeout(ai))
        .build()
        .map_err(|e| AppError::msg(format!("创建 HTTP 客户端失败：{e}")))
}

fn map_http_err(ai: &AiSettings, err: reqwest::Error) -> AppError {
    if err.is_timeout() {
        let secs = request_timeout(ai).as_secs();
        AppError::msg(format!("AI 请求超时（{secs} 秒），可在设置中调整超时时间"))
    } else {
        AppError::from(err)
    }
}

async fn call_openai_compatible(
    ai: &AiSettings,
    system: &str,
    user: &str,
    is_ollama: bool,
) -> AppResult<String> {
    let (base_url, model) = if is_ollama {
        let base = if ai.base_url.is_empty() {
            "http://127.0.0.1:11434/v1".into()
        } else {
            ai.base_url.trim_end_matches('/').to_string()
        };
        let model = if ai.model.is_empty() {
            "llama3.2".into()
        } else {
            ai.model.clone()
        };
        (base, model)
    } else {
        if ai.api_key.is_empty() {
            return Err(AppError::msg("请先在设置中配置 API Key"));
        }
        let base = if ai.base_url.is_empty() {
            "https://api.openai.com/v1".into()
        } else {
            ai.base_url.trim_end_matches('/').to_string()
        };
        (base, ai.model.clone())
    };

    let url = format!("{base_url}/chat/completions");
    let client = http_client(ai)?;
    let mut req = client.post(&url).json(&json!({
        "model": model,
        "temperature": 0.2,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user}
        ]
    }));

    if !is_ollama {
        req = req.bearer_auth(&ai.api_key);
    }

    let resp = req.send().await.map_err(|e| map_http_err(ai, e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::msg(format!("AI 请求失败 ({status}): {body}")));
    }

    let value: serde_json::Value = resp.json().await.map_err(|e| map_http_err(ai, e))?;
    let content = value["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string();
    finalize_content(content)
}

/// Anthropic Messages API（及兼容网关）：`POST {base}/messages`，`x-api-key` 鉴权。
async fn call_anthropic(ai: &AiSettings, system: &str, user: &str) -> AppResult<String> {
    if ai.api_key.is_empty() {
        return Err(AppError::msg("请先在设置中配置 API Key"));
    }

    let base_url = if ai.base_url.is_empty() {
        "https://api.anthropic.com/v1".into()
    } else {
        ai.base_url.trim_end_matches('/').to_string()
    };
    let model = if ai.model.is_empty() {
        "claude-sonnet-4-20250514".into()
    } else {
        ai.model.clone()
    };

    let url = format!("{base_url}/messages");
    let client = http_client(ai)?;
    let resp = client
        .post(&url)
        .header("x-api-key", &ai.api_key)
        .header("anthropic-version", "2023-06-01")
        .json(&json!({
            "model": model,
            "max_tokens": 1024,
            "temperature": 0.2,
            "system": system,
            "messages": [
                {"role": "user", "content": user}
            ]
        }))
        .send()
        .await
        .map_err(|e| map_http_err(ai, e))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::msg(format!("AI 请求失败 ({status}): {body}")));
    }

    let value: serde_json::Value = resp.json().await.map_err(|e| map_http_err(ai, e))?;
    let content = extract_anthropic_text(&value);
    finalize_content(content)
}

fn extract_anthropic_text(value: &serde_json::Value) -> String {
    if let Some(arr) = value["content"].as_array() {
        let text = arr
            .iter()
            .filter(|block| block["type"].as_str() == Some("text"))
            .filter_map(|block| block["text"].as_str())
            .collect::<Vec<_>>()
            .join("");
        return text.trim().to_string();
    }
    // 少数兼容网关仍回包 OpenAI 形态
    value["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string()
}

fn finalize_content(content: String) -> AppResult<String> {
    let content = strip_code_fence(&content);
    if content.is_empty() {
        return Err(AppError::msg("AI 返回空内容"));
    }
    Ok(content)
}

fn strip_code_fence(s: &str) -> String {
    let s = s.trim();
    if let Some(rest) = s.strip_prefix("```") {
        let rest = rest.strip_prefix("text").unwrap_or(rest);
        let rest = rest.trim_start_matches('\n');
        if let Some(end) = rest.rfind("```") {
            return rest[..end].trim().to_string();
        }
    }
    s.to_string()
}

fn build_system_prompt(ai: &AiSettings) -> String {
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
