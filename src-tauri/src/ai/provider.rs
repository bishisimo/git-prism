//! Provider 层：按配置调用 OpenAI 兼容 / Anthropic / Ollama，返回纯文本。

use crate::error::{AppError, AppResult};
use crate::models::AiSettings;
use serde_json::json;
use std::time::Duration;

/// 发送 system + user，返回模型正文（已去围栏）。
pub async fn complete(ai: &AiSettings, system: &str, user: &str) -> AppResult<String> {
    match ai.provider.as_str() {
        "anthropic_compatible" => call_anthropic(ai, system, user).await,
        "ollama" => call_openai_compatible(ai, system, user, true).await,
        _ => call_openai_compatible(ai, system, user, false).await,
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
    finalize_content(extract_message_text(&value))
}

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
    finalize_content(extract_message_text(&value))
}

/// 兼容 OpenAI / Anthropic / 部分网关的 content 形态（string | text blocks | null）。
fn extract_message_text(value: &serde_json::Value) -> String {
    // Anthropic：顶层 content 数组
    if let Some(arr) = value["content"].as_array() {
        let text = arr
            .iter()
            .filter(|block| block["type"].as_str() == Some("text"))
            .filter_map(|block| block["text"].as_str())
            .collect::<Vec<_>>()
            .join("");
        if !text.trim().is_empty() {
            return text.trim().to_string();
        }
    }

    let content = &value["choices"][0]["message"]["content"];
    if let Some(s) = content.as_str() {
        return s.trim().to_string();
    }
    // 部分模型返回 content 为 [{type,text}]
    if let Some(arr) = content.as_array() {
        let text = arr
            .iter()
            .filter_map(|block| {
                block["text"]
                    .as_str()
                    .or_else(|| block.as_str())
            })
            .collect::<Vec<_>>()
            .join("");
        return text.trim().to_string();
    }

    // reasoning 模型偶发只填 reasoning_content
    if let Some(s) = value["choices"][0]["message"]["reasoning_content"].as_str() {
        return s.trim().to_string();
    }

    String::new()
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
        let rest = rest
            .strip_prefix("json")
            .or_else(|| rest.strip_prefix("text"))
            .unwrap_or(rest);
        let rest = rest.trim_start_matches('\n');
        if let Some(end) = rest.rfind("```") {
            return rest[..end].trim().to_string();
        }
    }
    s.to_string()
}
