//! GPT 이미지: 이 PC의 Codex 로그인(~/.codex/auth.json)으로 ChatGPT에 그림을 요청한다.
//! Atelier 0.3.0(GPL-3.0)의 GPT 이미지 전송부를 Rust로 옮긴 것이다.
//! 요청 본문은 화면 쪽(src/lib/gpt-image.ts)에서 만들고, 여기서는 로그인·전송·응답 해석만 한다.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use tauri::Manager;

const CLIENT_ID: &str = "app_EMoamEEZ73f0CkXaXp7hrann";
const TOKEN_URL: &str = "https://auth.openai.com/oauth/token";
const ENDPOINT: &str = "https://chatgpt.com/backend-api/codex/responses";
const CLIENT_VERSION: &str = "0.163.0";
const REFRESH_MARGIN_SECS: i64 = 5 * 60;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GptAuthStatus {
    ready: bool,
    email: Option<String>,
    plan: Option<String>,
    reason: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GptImageResult {
    image_base64: String,
    revised_prompt: Option<String>,
}

/// kind: "auth"(로그인 문제) | "http"(서버가 거절) | "noImage"(그림 없이 끝남) | "network" | "cancelled"
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GptImageError {
    kind: String,
    message: String,
    status: Option<u16>,
    retry_after_ms: u64,
}

impl GptImageError {
    fn auth(message: impl Into<String>) -> Self {
        Self { kind: "auth".into(), message: message.into(), status: None, retry_after_ms: 0 }
    }
    fn network(message: impl Into<String>) -> Self {
        Self { kind: "network".into(), message: message.into(), status: None, retry_after_ms: 0 }
    }
}

struct Credentials {
    access_token: String,
    account_id: String,
    email: Option<String>,
    plan: Option<String>,
}

fn auth_file_candidates(app: &tauri::AppHandle) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(home) = std::env::var("CODEX_HOME") {
        if !home.trim().is_empty() {
            out.push(PathBuf::from(home).join("auth.json"));
        }
    }
    if let Ok(home) = app.path().home_dir() {
        let path = home.join(".codex").join("auth.json");
        if !out.contains(&path) {
            out.push(path);
        }
    }
    out
}

pub(crate) fn jwt_claims(token: Option<&str>) -> Value {
    token
        .and_then(|token| token.split('.').nth(1))
        .and_then(|part| URL_SAFE_NO_PAD.decode(part.trim_end_matches('=')).ok())
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .unwrap_or(Value::Null)
}

fn token_str<'a>(data: &'a Value, key: &str) -> Option<&'a str> {
    data.get("tokens")?.get(key)?.as_str().filter(|value| !value.is_empty())
}

async fn read_auth(app: &tauri::AppHandle) -> Option<(PathBuf, Value)> {
    for path in auth_file_candidates(app) {
        let Ok(text) = tokio::fs::read_to_string(&path).await else { continue };
        let Ok(data) = serde_json::from_str::<Value>(&text) else { continue };
        if token_str(&data, "access_token").is_some() || token_str(&data, "refresh_token").is_some() {
            return Some((path, data));
        }
    }
    None
}

fn to_credentials(data: &Value) -> Result<Credentials, GptImageError> {
    let id = jwt_claims(token_str(data, "id_token"));
    let auth = id.get("https://api.openai.com/auth").cloned().unwrap_or(Value::Null);
    let account_id = token_str(data, "account_id")
        .map(str::to_string)
        .or_else(|| auth.get("chatgpt_account_id").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default();
    let access_token = token_str(data, "access_token").unwrap_or_default().to_string();
    if access_token.is_empty() || account_id.is_empty() {
        return Err(GptImageError::auth(
            "ChatGPT 로그인 정보가 완전하지 않아요. Codex에서 다시 로그인해 주세요.",
        ));
    }
    Ok(Credentials {
        access_token,
        account_id,
        email: id.get("email").and_then(Value::as_str).map(str::to_string),
        plan: auth.get("chatgpt_plan_type").and_then(Value::as_str).map(str::to_string),
    })
}

async fn refresh(path: &PathBuf, data: &Value) -> Result<Credentials, GptImageError> {
    let Some(refresh_token) = token_str(data, "refresh_token").map(str::to_string) else {
        return Err(GptImageError::auth("ChatGPT 로그인이 만료됐어요. Codex에서 다시 로그인해 주세요."));
    };
    let response = reqwest::Client::new()
        .post(TOKEN_URL)
        .json(&serde_json::json!({
            "grant_type": "refresh_token",
            "refresh_token": refresh_token,
            "client_id": CLIENT_ID,
            "scope": "openid profile email offline_access",
        }))
        .send()
        .await
        .map_err(|error| GptImageError::network(format!("ChatGPT 로그인 갱신 요청 실패: {error}")))?;
    let status = response.status();
    if !status.is_success() {
        return Err(GptImageError::auth(format!(
            "ChatGPT 로그인을 갱신하지 못했어요 ({}). Codex에서 다시 로그인해 주세요.",
            status.as_u16()
        )));
    }
    let body: Value = response
        .json()
        .await
        .map_err(|error| GptImageError::auth(format!("ChatGPT 로그인 갱신 응답을 읽지 못했어요: {error}")))?;
    let Some(access_token) = body.get("access_token").and_then(Value::as_str).filter(|v| !v.is_empty()) else {
        return Err(GptImageError::auth("ChatGPT 로그인 갱신 응답이 비어 있어요"));
    };

    // 그 사이 Codex가 파일을 고쳤을 수 있으니 다시 읽어 토큰 칸만 바꾼다. 다른 칸은 그대로 둔다.
    let mut latest = match tokio::fs::read_to_string(path).await {
        Ok(text) => serde_json::from_str::<Value>(&text).unwrap_or_else(|_| data.clone()),
        Err(_) => data.clone(),
    };
    if !latest.is_object() {
        latest = data.clone();
    }
    {
        let root = latest.as_object_mut().expect("auth file root is an object");
        let tokens = root.entry("tokens").or_insert_with(|| Value::Object(Default::default()));
        if !tokens.is_object() {
            *tokens = Value::Object(Default::default());
        }
        let tokens = tokens.as_object_mut().expect("tokens is an object");
        tokens.insert("access_token".into(), Value::String(access_token.to_string()));
        if let Some(id_token) = body.get("id_token").and_then(Value::as_str) {
            tokens.insert("id_token".into(), Value::String(id_token.to_string()));
        }
        let next_refresh = body.get("refresh_token").and_then(Value::as_str).unwrap_or(&refresh_token);
        tokens.insert("refresh_token".into(), Value::String(next_refresh.to_string()));
        root.insert(
            "last_refresh".into(),
            Value::String(chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)),
        );
    }
    let text = serde_json::to_string_pretty(&latest).unwrap_or_default();
    let tmp = PathBuf::from(format!("{}.nightmare-tmp", path.display()));
    let written = match tokio::fs::write(&tmp, &text).await {
        Ok(()) => tokio::fs::rename(&tmp, path).await.is_ok(),
        Err(_) => false,
    };
    if !written {
        let _ = tokio::fs::remove_file(&tmp).await;
        if let Err(error) = tokio::fs::write(path, &text).await {
            log::error!("ChatGPT 로그인 파일을 고쳐 쓰지 못했어요: {error}");
        }
    }
    to_credentials(&latest)
}

fn refresh_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

async fn get_credentials(app: &tauri::AppHandle, force: bool) -> Result<Credentials, GptImageError> {
    // 동시에 여러 장을 요청해도 갱신은 한 번만 하도록 차례로 들어간다.
    let _guard = refresh_lock().lock().await;
    let Some((path, data)) = read_auth(app).await else {
        return Err(GptImageError::auth(
            "ChatGPT 로그인 파일(~/.codex/auth.json)을 찾지 못했어요. 명령 창에서 codex login을 먼저 해 주세요.",
        ));
    };
    let expires_at = jwt_claims(token_str(&data, "access_token")).get("exp").and_then(Value::as_i64);
    let fresh = expires_at.is_some_and(|exp| exp - chrono::Utc::now().timestamp() > REFRESH_MARGIN_SECS);
    if fresh && !force {
        return to_credentials(&data);
    }
    refresh(&path, &data).await
}

#[tauri::command]
pub async fn gpt_auth_status(app: tauri::AppHandle) -> GptAuthStatus {
    match get_credentials(&app, false).await {
        Ok(credentials) => GptAuthStatus {
            ready: true,
            email: credentials.email,
            plan: credentials.plan,
            reason: None,
        },
        Err(error) => GptAuthStatus { ready: false, email: None, plan: None, reason: Some(error.message) },
    }
}

/// SSE 한 줄씩 읽어 그림(base64) · 고쳐 쓴 프롬프트 · 글 응답 · 오류를 모은다.
#[derive(Default)]
pub(crate) struct SseReader {
    buffer: Vec<u8>,
    pub image: Option<String>,
    pub revised_prompt: Option<String>,
    pub text: String,
    pub error: Option<String>,
}

impl SseReader {
    pub fn push(&mut self, chunk: &[u8]) {
        self.buffer.extend_from_slice(chunk);
        while let Some(index) = self.buffer.iter().position(|&byte| byte == b'\n') {
            let line: Vec<u8> = self.buffer.drain(..=index).collect();
            self.line(&line);
        }
    }

    pub fn end(&mut self) {
        let rest = std::mem::take(&mut self.buffer);
        self.line(&rest);
    }

    fn line(&mut self, raw: &[u8]) {
        let line = String::from_utf8_lossy(raw);
        let line = line.trim();
        let Some(data) = line.strip_prefix("data:") else { return };
        let data = data.trim();
        if data.is_empty() || data == "[DONE]" {
            return;
        }
        let Ok(event) = serde_json::from_str::<Value>(data) else { return };
        match event.get("type").and_then(Value::as_str).unwrap_or_default() {
            "response.output_item.done" => {
                let Some(item) = event.get("item") else { return };
                if item.get("type").and_then(Value::as_str) != Some("image_generation_call") {
                    return;
                }
                if let Some(result) = item.get("result").and_then(Value::as_str).filter(|v| !v.is_empty()) {
                    self.image = Some(result.to_string());
                    if let Some(revised) = item.get("revised_prompt").and_then(Value::as_str) {
                        self.revised_prompt = Some(revised.to_string());
                    }
                }
            }
            "response.output_text.done" => {
                if let Some(text) = event.get("text").and_then(Value::as_str) {
                    self.text.push_str(text);
                }
            }
            "error" | "response.failed" => {
                let message = event
                    .pointer("/error/message")
                    .or_else(|| event.pointer("/response/error/message"))
                    .or_else(|| event.get("message"))
                    .and_then(Value::as_str)
                    .unwrap_or("생성 실패");
                self.error = Some(message.to_string());
            }
            _ => {}
        }
    }
}

fn cancel_map() -> &'static Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>> {
    static MAP: OnceLock<Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn retry_after_ms(response: &reqwest::Response) -> u64 {
    let Some(value) = response.headers().get("retry-after").and_then(|value| value.to_str().ok()) else {
        return 0;
    };
    if let Ok(seconds) = value.trim().parse::<f64>() {
        return (seconds.max(0.0) * 1000.0) as u64;
    }
    chrono::DateTime::parse_from_rfc2822(value)
        .map(|at| (at.timestamp_millis() - chrono::Utc::now().timestamp_millis()).max(0) as u64)
        .unwrap_or(0)
}

async fn request_image(credentials: &Credentials, body: &Value) -> Result<GptImageResult, GptImageError> {
    let mut response = reqwest::Client::new()
        .post(ENDPOINT)
        .header("Authorization", format!("Bearer {}", credentials.access_token))
        .header("chatgpt-account-id", &credentials.account_id)
        .header("OpenAI-Beta", "responses=experimental")
        .header("originator", "codex_cli_rs")
        .header("version", CLIENT_VERSION)
        .header("Content-Type", "application/json")
        .header("Accept", "text/event-stream")
        .json(body)
        .send()
        .await
        .map_err(|error| GptImageError::network(format!("ChatGPT 요청 실패: {error}")))?;
    let status = response.status();
    if !status.is_success() {
        let retry_after_ms = retry_after_ms(&response);
        let text = response.text().await.unwrap_or_default();
        let message = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|json| {
                json.pointer("/error/message")
                    .or_else(|| json.get("detail"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .unwrap_or_else(|| text.chars().take(300).collect());
        return Err(GptImageError {
            kind: "http".into(),
            message: if message.is_empty() { format!("HTTP {}", status.as_u16()) } else { message },
            status: Some(status.as_u16()),
            retry_after_ms,
        });
    }

    let mut reader = SseReader::default();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => reader.push(&chunk),
            Ok(None) => break,
            Err(error) => return Err(GptImageError::network(format!("ChatGPT 응답을 읽다가 끊겼어요: {error}"))),
        }
    }
    reader.end();
    if let Some(message) = reader.error {
        return Err(GptImageError { kind: "http".into(), message, status: Some(500), retry_after_ms: 0 });
    }
    let Some(image_base64) = reader.image else {
        let text = reader.text.trim().to_string();
        return Err(GptImageError {
            kind: "noImage".into(),
            message: if text.is_empty() { "그림 없이 응답이 끝났어요".into() } else { text },
            status: None,
            retry_after_ms: 0,
        });
    };
    Ok(GptImageResult { image_base64, revised_prompt: reader.revised_prompt })
}

/// 한 번 요청한다. 다시 시도할지는 화면 쪽 대기열이 정한다.
#[tauri::command]
pub async fn gpt_generate_image(
    app: tauri::AppHandle,
    id: String,
    body: Value,
    force_refresh: bool,
) -> Result<GptImageResult, GptImageError> {
    let (cancel_sender, cancel_receiver) = tokio::sync::oneshot::channel::<()>();
    cancel_map().lock().unwrap().insert(id.clone(), cancel_sender);
    let work = async {
        let credentials = get_credentials(&app, force_refresh).await?;
        request_image(&credentials, &body).await
    };
    let result = tokio::select! {
        result = work => result,
        _ = cancel_receiver => Err(GptImageError {
            kind: "cancelled".into(),
            message: "취소했어요".into(),
            status: None,
            retry_after_ms: 0,
        }),
    };
    cancel_map().lock().unwrap().remove(&id);
    result
}

#[tauri::command]
pub fn gpt_cancel_image(id: String) {
    if let Some(sender) = cancel_map().lock().unwrap().remove(&id) {
        let _ = sender.send(());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gpt_native_reads_image_from_split_sse_chunks() {
        let mut reader = SseReader::default();
        let event = r#"data: {"type":"response.output_item.done","item":{"type":"image_generation_call","result":"QUJD","revised_prompt":"a cat"}}"#;
        let (left, right) = event.split_at(40);
        reader.push(b"event: something\n");
        reader.push(left.as_bytes());
        reader.push(right.as_bytes());
        reader.push(b"\n\ndata: [DONE]\n");
        reader.end();
        assert_eq!(reader.image.as_deref(), Some("QUJD"));
        assert_eq!(reader.revised_prompt.as_deref(), Some("a cat"));
        assert!(reader.error.is_none());
    }

    #[test]
    fn gpt_native_collects_text_and_errors() {
        let mut reader = SseReader::default();
        reader.push(b"data: {\"type\":\"response.output_text.done\",\"text\":\"no image\"}\n");
        reader.push(b"data: {\"type\":\"response.failed\",\"response\":{\"error\":{\"message\":\"blocked\"}}}");
        reader.end();
        assert!(reader.image.is_none());
        assert_eq!(reader.text, "no image");
        assert_eq!(reader.error.as_deref(), Some("blocked"));
    }

    #[test]
    fn gpt_native_decodes_jwt_claims() {
        let payload = URL_SAFE_NO_PAD.encode(br#"{"exp":123,"email":"a@b.c"}"#);
        let token = format!("x.{payload}.y");
        let claims = jwt_claims(Some(&token));
        assert_eq!(claims.get("exp").and_then(Value::as_i64), Some(123));
        assert_eq!(jwt_claims(Some("broken")), Value::Null);
        assert_eq!(jwt_claims(None), Value::Null);
    }
}
