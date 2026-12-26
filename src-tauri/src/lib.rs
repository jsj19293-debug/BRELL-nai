#[cfg(any(target_os = "windows", target_os = "linux", target_os = "macos"))]
mod bureau;
mod app_data_migration;
mod gpt_image;
mod inbox_native;
mod rell_native;
mod restore_native;
mod reference_paths;

use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
pub struct VerifyTokenResult {
    pub valid: bool,
    pub tier: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct AnlasResult {
    pub success: bool,
    pub fixed: Option<i64>,
    pub purchased: Option<i64>,
    #[serde(rename = "unlimitedImageGeneration")]
    pub unlimited_image_generation: Option<bool>,
    #[serde(rename = "imageGenerationUsage")]
    pub image_generation_usage: Option<UsageLimit>,
    pub tier: Option<i32>,
    pub active: Option<bool>,
    #[serde(rename = "isGracePeriod")]
    pub is_grace_period: Option<bool>,
    /// 구독 만료 시각 (Unix 초). NovelAI `/user/subscription`의 `expiresAt`.
    #[serde(rename = "expiresAt")]
    pub expires_at: Option<i64>,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SubscriptionResponse {
    tier: Option<i32>,
    active: Option<bool>,
    #[serde(rename = "isGracePeriod")]
    is_grace_period: Option<bool>,
    #[serde(rename = "trainingStepsLeft")]
    training_steps_left: Option<TrainingSteps>,
    usage: Option<UsageLimit>,
    // 숫자가 아닌 형태로 와도 잔액 조회 전체가 실패하지 않도록 느슨하게 받는다.
    #[serde(rename = "expiresAt")]
    expires_at: Option<serde_json::Value>,
}

/// `expiresAt`을 Unix 초로 읽는다. 숫자·실수·숫자 문자열을 받고, 밀리초 값은 초로 맞춘다.
fn subscription_expiry_seconds(value: &Option<serde_json::Value>) -> Option<i64> {
    let value = value.as_ref()?;
    let seconds = value
        .as_i64()
        .or_else(|| value.as_f64().map(|number| number as i64))
        .or_else(|| value.as_str().and_then(|text| text.trim().parse::<i64>().ok()))?;
    if seconds <= 0 {
        return None;
    }
    Some(if seconds > 100_000_000_000 {
        seconds / 1000
    } else {
        seconds
    })
}

#[derive(Debug, Deserialize)]
struct TrainingSteps {
    #[serde(rename = "fixedTrainingStepsLeft")]
    fixed_training_steps_left: Option<i64>,
    #[serde(rename = "purchasedTrainingSteps")]
    purchased_training_steps: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct UsageLimit {
    percent: Option<i64>,
    #[serde(rename = "isNegative")]
    is_negative: Option<bool>,
    #[serde(rename = "timeUntilNextPercent")]
    time_until_next_percent: Option<i64>,
    /// 결제한 부스터(Opus Usage Boost) 잔량 %. 없는 계정은 값이 오지 않는다.
    #[serde(rename = "purchasedPercent", default, skip_serializing_if = "Option::is_none")]
    purchased_percent: Option<f64>,
}

#[tauri::command]
async fn verify_token(token: String) -> VerifyTokenResult {
    let client = reqwest::Client::new();

    let trimmed_token = token.trim();
    // Remove "Bearer " prefix if user pasted it
    let clean_token = if trimmed_token.to_lowercase().starts_with("bearer ") {
        &trimmed_token[7..]
    } else {
        trimmed_token
    };

    println!(
        "[VerifyToken] Checking token (length: {})",
        clean_token.len()
    );
    println!("[VerifyToken] Token start: {:.5}...", clean_token);

    let result = client
        .get("https://image.novelai.net/user/subscription")
        .header("Authorization", format!("Bearer {}", clean_token))
        .header("Content-Type", "application/json")
        .send()
        .await;

    match result {
        Ok(response) => {
            let status = response.status();
            println!("[VerifyToken] API Response Status: {}", status);

            if status.is_success() {
                match response.json::<SubscriptionResponse>().await {
                    Ok(data) => {
                        println!("[VerifyToken] Success! Tier data: {:?}", data.tier);
                        let tier_name = match data.tier {
                            Some(3) => Some("opus".to_string()),
                            Some(2) => Some("scroll".to_string()),
                            Some(1) => Some("tablet".to_string()),
                            _ => Some("paper".to_string()),
                        };
                        VerifyTokenResult {
                            valid: true,
                            tier: tier_name,
                            error: None,
                        }
                    }
                    Err(e) => {
                        println!("[VerifyToken] JSON Parse Error: {}", e);
                        VerifyTokenResult {
                            valid: false,
                            tier: None,
                            error: Some(format!("JSON 파싱 오류: {}", e)),
                        }
                    }
                }
            } else if status.as_u16() == 401 {
                println!("[VerifyToken] 401 Unauthorized");
                VerifyTokenResult {
                    valid: false,
                    tier: None,
                    error: Some("유효하지 않은 API 토큰".to_string()),
                }
            } else {
                let error_text = response.text().await.unwrap_or_default();
                println!("[VerifyToken] API Error: {} - {}", status, error_text);
                VerifyTokenResult {
                    valid: false,
                    tier: None,
                    error: Some(format!("API 오류: {} ({})", status.as_u16(), error_text)),
                }
            }
        }
        Err(e) => {
            println!("[VerifyToken] Network Error: {}", e);
            VerifyTokenResult {
                valid: false,
                tier: None,
                error: Some(format!("네트워크 오류: {}", e)),
            }
        }
    }
}

/// 결제 정보 칸은 이름(키)과 숫자만 남기고 글자 값은 가린다 (원본 응답을 화면에 보여 줄 때 쓴다).
fn mask_payment_strings(value: &mut serde_json::Value, inside_payment: bool) {
    match value {
        serde_json::Value::Object(map) => {
            for (key, child) in map.iter_mut() {
                let lower = key.to_lowercase();
                let hide = inside_payment || lower.contains("payment") || lower.contains("email");
                mask_payment_strings(child, hide);
            }
        }
        serde_json::Value::Array(items) => {
            for child in items.iter_mut() {
                mask_payment_strings(child, inside_payment);
            }
        }
        serde_json::Value::String(text) if inside_payment => {
            *text = "(가림)".to_string();
        }
        _ => {}
    }
}

/// NovelAI `/user/subscription` 응답 원본. 부스터처럼 아직 읽지 않는 값의 이름을 확인하는 용도.
#[tauri::command]
async fn nai_subscription_raw(token: String) -> Result<String, String> {
    let response = reqwest::Client::new()
        .get("https://image.novelai.net/user/subscription")
        .header("Authorization", format!("Bearer {}", token.trim()))
        .header("Content-Type", "application/json")
        .send()
        .await
        .map_err(|e| format!("네트워크 오류: {}", e))?;
    let status = response.status();
    let text = response.text().await.map_err(|e| format!("응답 읽기 실패: {}", e))?;
    if !status.is_success() {
        return Err(format!("HTTP {}: {}", status.as_u16(), text.chars().take(300).collect::<String>()));
    }
    match serde_json::from_str::<serde_json::Value>(&text) {
        Ok(mut value) => {
            mask_payment_strings(&mut value, false);
            serde_json::to_string_pretty(&value).map_err(|e| e.to_string())
        }
        Err(_) => Ok(text),
    }
}

#[cfg(test)]
mod subscription_raw_tests {
    use super::mask_payment_strings;

    #[test]
    fn raw_native_masks_payment_strings_only() {
        let mut value = serde_json::json!({
            "usage": { "percent": 42, "label": "keep" },
            "paymentProcessorData": { "c": "cus_123", "n": 7, "o": { "x": "y" } },
            "accountEmail": "a@b.c"
        });
        mask_payment_strings(&mut value, false);
        assert_eq!(value["usage"]["label"], "keep");
        assert_eq!(value["usage"]["percent"], 42);
        assert_eq!(value["paymentProcessorData"]["c"], "(가림)");
        assert_eq!(value["paymentProcessorData"]["n"], 7);
        assert_eq!(value["paymentProcessorData"]["o"]["x"], "(가림)");
        assert_eq!(value["accountEmail"], "(가림)");
    }
}

#[tauri::command]
async fn get_anlas_balance(token: String) -> AnlasResult {
    let client = reqwest::Client::new();

    let result = client
        .get("https://image.novelai.net/user/subscription")
        .header("Authorization", format!("Bearer {}", token.trim()))
        .header("Content-Type", "application/json")
        .send()
        .await;

    match result {
        Ok(response) => {
            if response.status().is_success() {
                match response.json::<SubscriptionResponse>().await {
                    Ok(data) => {
                        let fixed = data
                            .training_steps_left
                            .as_ref()
                            .and_then(|t| t.fixed_training_steps_left);
                        let purchased = data
                            .training_steps_left
                            .as_ref()
                            .and_then(|t| t.purchased_training_steps);
                        let unlimited_image_generation = data.tier == Some(3)
                            && (data.active.unwrap_or(false) || data.is_grace_period.unwrap_or(false));
                        let expires_at = subscription_expiry_seconds(&data.expires_at);
                        AnlasResult {
                            success: true,
                            fixed,
                            purchased,
                            unlimited_image_generation: Some(unlimited_image_generation),
                            image_generation_usage: data.usage,
                            tier: data.tier,
                            active: data.active,
                            is_grace_period: data.is_grace_period,
                            expires_at,
                            error: None,
                        }
                    }
                    Err(e) => AnlasResult {
                        success: false,
                        fixed: None,
                        purchased: None,
                        unlimited_image_generation: None,
                        image_generation_usage: None,
                        tier: None,
                        active: None,
                        is_grace_period: None,
                        expires_at: None,
                        error: Some(format!("JSON 파싱 오류: {}", e)),
                    },
                }
            } else {
                AnlasResult {
                    success: false,
                    fixed: None,
                    purchased: None,
                    unlimited_image_generation: None,
                    image_generation_usage: None,
                    tier: None,
                    active: None,
                    is_grace_period: None,
                    expires_at: None,
                    error: Some(format!("API 오류: {}", response.status().as_u16())),
                }
            }
        }
        Err(e) => AnlasResult {
            success: false,
            fixed: None,
            purchased: None,
            unlimited_image_generation: None,
            image_generation_usage: None,
            tier: None,
            active: None,
            is_grace_period: None,
            expires_at: None,
            error: Some(format!("네트워크 오류: {}", e)),
        },
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct UpscaleResult {
    pub success: bool,
    pub image_data: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
struct UpscalePayload {
    image: String,
    width: i32,
    height: i32,
    scale: i32,
}

#[tauri::command]
async fn upscale_image(
    token: String,
    image: String,
    width: i32,
    height: i32,
    scale: i32,
) -> UpscaleResult {
    let client = reqwest::Client::new();

    let payload = UpscalePayload {
        image,
        width,
        height,
        scale,
    };

    let result = client
        .post("https://image.novelai.net/ai/upscale")
        .header("Authorization", format!("Bearer {}", token.trim()))
        .header("Content-Type", "application/json")
        .json(&payload)
        .send()
        .await;

    match result {
        Ok(response) => {
            if response.status().is_success() {
                // Response is a ZIP file containing the image
                match response.bytes().await {
                    Ok(bytes) => {
                        // Use zip crate to extract
                        match extract_image_from_zip(&bytes) {
                            Ok(base64_image) => UpscaleResult {
                                success: true,
                                image_data: Some(base64_image),
                                error: None,
                            },
                            Err(e) => UpscaleResult {
                                success: false,
                                image_data: None,
                                error: Some(format!("ZIP 처리 오류: {}", e)),
                            },
                        }
                    }
                    Err(e) => UpscaleResult {
                        success: false,
                        image_data: None,
                        error: Some(format!("응답 읽기 오류: {}", e)),
                    },
                }
            } else {
                let status = response.status().as_u16();
                let error_text = response.text().await.unwrap_or_default();
                UpscaleResult {
                    success: false,
                    image_data: None,
                    error: Some(format!("API 오류 {}: {}", status, error_text)),
                }
            }
        }
        Err(e) => UpscaleResult {
            success: false,
            image_data: None,
            error: Some(format!("네트워크 오류: {}", e)),
        },
    }
}

#[derive(Debug, Serialize)]
struct AugmentPayload {
    image: String,
    width: i32,
    height: i32,
    req_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    defry: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt: Option<String>,
}

#[tauri::command]
async fn augment_image(
    token: String,
    image: String,
    width: i32,
    height: i32,
    #[allow(non_snake_case)] reqType: String,
    defry: Option<i32>,
    prompt: Option<String>,
) -> UpscaleResult {
    let client = reqwest::Client::new();

    let payload = AugmentPayload {
        image,
        width,
        height,
        req_type: reqType,
        defry,
        prompt,
    };

    let result = client
        .post("https://image.novelai.net/ai/augment-image")
        .header("Authorization", format!("Bearer {}", token.trim()))
        .header("Content-Type", "application/json")
        .timeout(std::time::Duration::from_secs(120))
        .json(&payload)
        .send()
        .await;

    match result {
        Ok(response) => {
            if response.status().is_success() {
                match response.bytes().await {
                    Ok(bytes) => match extract_image_from_zip(&bytes) {
                        Ok(base64_image) => UpscaleResult {
                            success: true,
                            image_data: Some(base64_image),
                            error: None,
                        },
                        Err(e) => UpscaleResult {
                            success: false,
                            image_data: None,
                            error: Some(format!("ZIP 처리 오류: {}", e)),
                        },
                    },
                    Err(e) => UpscaleResult {
                        success: false,
                        image_data: None,
                        error: Some(format!("응답 읽기 오류: {}", e)),
                    },
                }
            } else {
                let status = response.status().as_u16();
                let error_text = response.text().await.unwrap_or_default();
                UpscaleResult {
                    success: false,
                    image_data: None,
                    error: Some(format!("API 오류 {}: {}", status, error_text)),
                }
            }
        }
        Err(e) => UpscaleResult {
            success: false,
            image_data: None,
            error: Some(format!("네트워크 오류: {}", e)),
        },
    }
}

fn extract_image_from_zip(zip_bytes: &[u8]) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use std::io::{Cursor, Read};
    use zip::ZipArchive;

    let cursor = Cursor::new(zip_bytes);
    let mut archive = ZipArchive::new(cursor).map_err(|e| e.to_string())?;

    if archive.is_empty() {
        return Err("ZIP 파일이 비어있습니다".to_string());
    }

    let mut file = archive.by_index(0).map_err(|e| e.to_string())?;
    let mut contents = Vec::new();
    file.read_to_end(&mut contents).map_err(|e| e.to_string())?;

    Ok(STANDARD.encode(&contents))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SceneZipEntry {
    source: String,
    file_name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneZipExportResult {
    exported_count: usize,
    skipped_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneZipProgress {
    export_id: String,
    completed: usize,
    total: usize,
}

#[tauri::command]
async fn export_scene_images_zip(
    app: tauri::AppHandle,
    output_path: String,
    entries: Vec<SceneZipEntry>,
    format: String,
    quality: u8,
    export_id: String,
) -> Result<SceneZipExportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        export_scene_images_zip_to_file(app, output_path, entries, format, quality, export_id)
    })
    .await
    .map_err(|error| format!("ZIP export task failed: {error}"))?
}

fn export_scene_images_zip_to_file(
    app: tauri::AppHandle,
    output_path: String,
    entries: Vec<SceneZipEntry>,
    format: String,
    quality: u8,
    export_id: String,
) -> Result<SceneZipExportResult, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use image::ImageEncoder;
    use std::{
        fs::{self, File},
        io::{self, Write},
        path::PathBuf,
    };
    use tauri::Emitter;
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    let output = PathBuf::from(&output_path);
    let file_name = output
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "Invalid ZIP output path".to_string())?;
    let temporary = output.with_file_name(format!("{file_name}.partial"));
    let _ = fs::remove_file(&temporary);

    let result = (|| -> Result<SceneZipExportResult, String> {
        let file = File::create(&temporary).map_err(|error| error.to_string())?;
        let mut zip = ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let total = entries.len();
        let mut exported_count = 0;
        let mut skipped_count = 0;

        for (index, entry) in entries.into_iter().enumerate() {
            let entry_result = (|| -> Result<(), String> {
                let is_png_source = entry.source.starts_with("data:image/png")
                    || entry.source.to_lowercase().ends_with(".png");

                if format == "png" && is_png_source {
                    if entry.source.starts_with("data:") {
                        let encoded = entry
                            .source
                            .split_once(',')
                            .map(|(_, data)| data)
                            .ok_or_else(|| "Invalid image data URL".to_string())?;
                        let bytes = STANDARD.decode(encoded).map_err(|error| error.to_string())?;
                        zip.start_file(&entry.file_name, options)
                            .map_err(|error| error.to_string())?;
                        zip.write_all(&bytes).map_err(|error| error.to_string())?;
                    } else {
                        let mut input = File::open(&entry.source).map_err(|error| error.to_string())?;
                        zip.start_file(&entry.file_name, options)
                            .map_err(|error| error.to_string())?;
                        io::copy(&mut input, &mut zip).map_err(|error| error.to_string())?;
                    }
                    return Ok(());
                }

                let source_bytes = if entry.source.starts_with("data:") {
                    let encoded = entry
                        .source
                        .split_once(',')
                        .map(|(_, data)| data)
                        .ok_or_else(|| "Invalid image data URL".to_string())?;
                    STANDARD.decode(encoded).map_err(|error| error.to_string())?
                } else {
                    fs::read(&entry.source).map_err(|error| error.to_string())?
                };
                let decoded = image::load_from_memory(&source_bytes).map_err(|error| error.to_string())?;
                zip.start_file(&entry.file_name, options)
                    .map_err(|error| error.to_string())?;

                match format.as_str() {
                    "jpeg" => image::codecs::jpeg::JpegEncoder::new_with_quality(&mut zip, quality)
                        .encode_image(&decoded)
                        .map_err(|error| error.to_string()),
                    "webp" => {
                        let rgba = decoded.to_rgba8();
                        let encoded = webp::Encoder::from_rgba(
                            rgba.as_raw(),
                            rgba.width(),
                            rgba.height(),
                        )
                        .encode(quality as f32);
                        zip.write_all(&encoded).map_err(|error| error.to_string())
                    }
                    "png" => {
                        let rgba = decoded.to_rgba8();
                        image::codecs::png::PngEncoder::new(&mut zip)
                            .write_image(
                                rgba.as_raw(),
                                rgba.width(),
                                rgba.height(),
                                image::ExtendedColorType::Rgba8,
                            )
                            .map_err(|error| error.to_string())
                    }
                    _ => Err("Unsupported ZIP image format".to_string()),
                }
            })();

            match entry_result {
                Ok(()) => exported_count += 1,
                Err(error) => {
                    skipped_count += 1;
                    log::warn!("Skipping scene ZIP entry '{}': {error}", entry.file_name);
                }
            }
            let _ = app.emit(
                "scene-zip-progress",
                SceneZipProgress {
                    export_id: export_id.clone(),
                    completed: index + 1,
                    total,
                },
            );
        }

        zip.finish().map_err(|error| error.to_string())?;
        Ok(SceneZipExportResult {
            exported_count,
            skipped_count,
        })
    })();

    match result {
        Ok(result) if result.exported_count > 0 => {
            if output.exists() {
                fs::remove_file(&output).map_err(|error| error.to_string())?;
            }
            fs::rename(&temporary, &output).map_err(|error| error.to_string())?;
            Ok(result)
        }
        Ok(result) => {
            let _ = fs::remove_file(&temporary);
            Ok(result)
        }
        Err(error) => {
            let _ = fs::remove_file(&temporary);
            Err(error)
        }
    }
}

// ---------------------------------------------------------------------------
// Nightmare 4: 씬 이미지 WebP 폴더 내보내기, 폴더 관리자, 씬 폴더 새로고침
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneFolderExportResult {
    exported_count: usize,
    skipped_count: usize,
    skipped: Vec<String>,
    bytes_before: u64,
    bytes_after: u64,
}

/// 그림의 픽셀만 다시 WebP로 써서 메타데이터(EXIF·PNG 텍스트·알파에 숨은 프롬프트)를 남기지 않는다.
fn encode_clean_webp(source_bytes: &[u8], lossless: bool, quality: u8) -> Result<Vec<u8>, String> {
    let decoded = image::load_from_memory(source_bytes).map_err(|error| error.to_string())?;
    let mut rgba = decoded.to_rgba8();
    let (width, height) = (rgba.width(), rgba.height());
    let quality = quality.clamp(1, 100) as f32;

    let encoded = if rell_native::is_opaque_rgba(rgba.as_raw()) {
        let rgb = rell_native::rgba_to_rgb(rgba.as_raw());
        let encoder = webp::Encoder::from_rgb(&rgb, width, height);
        if lossless {
            encoder.encode_lossless().to_vec()
        } else {
            encoder.encode(quality).to_vec()
        }
    } else {
        rell_native::clear_alpha_payload(&mut rgba);
        let encoder = webp::Encoder::from_rgba(rgba.as_raw(), width, height);
        if lossless {
            encoder.encode_lossless().to_vec()
        } else {
            encoder.encode(quality).to_vec()
        }
    };
    if encoded.is_empty() {
        return Err("WebP encoding produced no data".to_string());
    }
    Ok(encoded)
}

fn export_scene_images_folder_blocking(
    app: tauri::AppHandle,
    output_dir: String,
    entries: Vec<SceneZipEntry>,
    lossless: bool,
    quality: u8,
    export_id: String,
) -> Result<SceneFolderExportResult, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use std::{fs, path::PathBuf};
    use tauri::Emitter;

    let directory = PathBuf::from(&output_dir);
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;

    let total = entries.len();
    let mut result = SceneFolderExportResult {
        exported_count: 0,
        skipped_count: 0,
        skipped: Vec::new(),
        bytes_before: 0,
        bytes_after: 0,
    };

    for (index, entry) in entries.into_iter().enumerate() {
        let entry_result = (|| -> Result<(u64, u64), String> {
            if !rell_native::is_safe_file_name(&entry.file_name) {
                return Err("Invalid output file name".to_string());
            }
            let source_bytes = if entry.source.starts_with("data:") {
                let encoded = entry
                    .source
                    .split_once(',')
                    .map(|(_, data)| data)
                    .ok_or_else(|| "Invalid image data URL".to_string())?;
                STANDARD.decode(encoded).map_err(|error| error.to_string())?
            } else {
                fs::read(&entry.source).map_err(|error| error.to_string())?
            };
            let encoded = encode_clean_webp(&source_bytes, lossless, quality)?;

            // 쓰다가 끊겨도 반쯤 쓴 파일이 남지 않게 임시 이름으로 쓰고 바꾼다.
            let target = directory.join(&entry.file_name);
            let temporary = directory.join(format!("{}.partial", entry.file_name));
            fs::write(&temporary, &encoded).map_err(|error| error.to_string())?;
            if target.exists() {
                fs::remove_file(&target).map_err(|error| error.to_string())?;
            }
            fs::rename(&temporary, &target).map_err(|error| {
                let _ = fs::remove_file(&temporary);
                error.to_string()
            })?;
            Ok((source_bytes.len() as u64, encoded.len() as u64))
        })();

        match entry_result {
            Ok((before, after)) => {
                result.exported_count += 1;
                result.bytes_before += before;
                result.bytes_after += after;
            }
            Err(error) => {
                result.skipped_count += 1;
                log::warn!("Skipping scene folder export '{}': {error}", entry.file_name);
                result.skipped.push(entry.file_name);
            }
        }
        let _ = app.emit(
            "scene-zip-progress",
            SceneZipProgress {
                export_id: export_id.clone(),
                completed: index + 1,
                total,
            },
        );
    }

    Ok(result)
}

#[tauri::command]
async fn export_scene_images_folder(
    app: tauri::AppHandle,
    output_dir: String,
    entries: Vec<SceneZipEntry>,
    lossless: bool,
    quality: u8,
    export_id: String,
) -> Result<SceneFolderExportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        export_scene_images_folder_blocking(app, output_dir, entries, lossless, quality, export_id)
    })
    .await
    .map_err(|error| format!("Folder export task failed: {error}"))?
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RellImageFile {
    path: String,
    name: String,
    modified_ms: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RellFolderImages {
    folder: String,
    exists: bool,
    files: Vec<RellImageFile>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RellSubfolder {
    name: String,
    path: String,
    image_count: usize,
    modified_ms: u64,
}

/// 이미지에서 복원: 저장 폴더의 이미지 메타데이터와 폴더 구조를 읽는다 (읽기만 한다).
#[tauri::command]
async fn restore_scan_images(root: String) -> Result<restore_native::RestoreScan, String> {
    tokio::task::spawn_blocking(move || restore_native::scan(&root))
        .await
        .map_err(|error| format!("Restore scan task failed: {error}"))
}

#[tauri::command]
async fn rell_list_image_files(folders: Vec<String>) -> Result<Vec<RellFolderImages>, String> {
    tokio::task::spawn_blocking(move || {
        folders
            .iter()
            .map(|folder| {
                let listed = rell_native::list_image_files(folder);
                RellFolderImages {
                    folder: listed.folder,
                    exists: listed.exists,
                    files: listed
                        .files
                        .into_iter()
                        .map(|file| RellImageFile {
                            path: file.path,
                            name: file.name,
                            modified_ms: file.modified_ms,
                        })
                        .collect(),
                }
            })
            .collect()
    })
    .await
    .map_err(|error| format!("Folder listing worker failed: {error}"))
}

#[tauri::command]
async fn rell_list_subfolders(root: String) -> Result<Vec<RellSubfolder>, String> {
    tokio::task::spawn_blocking(move || {
        rell_native::list_subfolders(&root).map(|folders| {
            folders
                .into_iter()
                .map(|folder| RellSubfolder {
                    name: folder.name,
                    path: folder.path,
                    image_count: folder.image_count,
                    modified_ms: folder.modified_ms,
                })
                .collect()
        })
    })
    .await
    .map_err(|error| format!("Folder listing worker failed: {error}"))?
}

/// 한국어 글 한 조각을 옮긴다 (MyMemory 무료 번역, 키 없음). 응답 JSON을 그대로 돌려준다.
/// 보내는 것은 사용자가 번역해 달라고 한 그 글뿐이다.
#[tauri::command]
async fn rell_translate_free(text: String, target: String) -> Result<String, String> {
    let text = text.trim();
    // 서비스 한도: 요청 하나에 UTF-8 500바이트
    if text.is_empty() || text.len() > 500 {
        return Err("INVALID_TEXT".to_string());
    }
    if !["en", "ja", "zh-CN", "zh-TW"].contains(&target.as_str()) {
        return Err("INVALID_TARGET".to_string());
    }
    let langpair = format!("ko|{target}");
    let url = Url::parse_with_params(
        "https://api.mymemory.translated.net/get",
        &[("q", text), ("langpair", langpair.as_str())],
    )
    .map_err(|_| "INVALID_URL".to_string())?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|error| format!("NETWORK_ERROR: {error}"))?;
    let response = client
        .get(url.as_str())
        .send()
        .await
        .map_err(|error| format!("NETWORK_ERROR: {error}"))?;
    if !response.status().is_success() {
        return Err(format!("HTTP_{}", response.status().as_u16()));
    }
    response
        .text()
        .await
        .map_err(|error| format!("NETWORK_ERROR: {error}"))
}

/// DeepL로 한국어 글 여러 조각을 한 번에 옮긴다. 키는 사용자가 설정에 넣은 것이고 DeepL로만 보낸다.
/// 무료 키(":fx"로 끝남)와 유료 키는 서버 주소가 다르다.
#[tauri::command]
async fn rell_translate_deepl(
    api_key: String,
    texts: Vec<String>,
    target: String,
) -> Result<String, String> {
    let api_key = api_key.trim();
    if api_key.is_empty() {
        return Err("HTTP_403".to_string());
    }
    if texts.is_empty() || texts.len() > 2_000 {
        return Err("INVALID_TEXT".to_string());
    }
    if !["EN-US", "EN-GB", "JA", "ZH-HANS", "ZH-HANT"].contains(&target.as_str()) {
        return Err("INVALID_TARGET".to_string());
    }
    let endpoint = if api_key.ends_with(":fx") {
        "https://api-free.deepl.com/v2/translate"
    } else {
        "https://api.deepl.com/v2/translate"
    };
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|error| format!("NETWORK_ERROR: {error}"))?;
    let response = client
        .post(endpoint)
        .header("Authorization", format!("DeepL-Auth-Key {api_key}"))
        .json(&serde_json::json!({
            "text": texts,
            "source_lang": "KO",
            "target_lang": target,
            "preserve_formatting": true,
        }))
        .send()
        .await
        .map_err(|error| format!("NETWORK_ERROR: {error}"))?;
    if !response.status().is_success() {
        return Err(format!("HTTP_{}", response.status().as_u16()));
    }
    response
        .text()
        .await
        .map_err(|error| format!("NETWORK_ERROR: {error}"))
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RemoveBackgroundResult {
    pub success: bool,
    pub image_data: Option<String>,
    pub error: Option<String>,
}

#[tauri::command]
async fn remove_background(image_base64: String) -> RemoveBackgroundResult {
    use base64::{engine::general_purpose::STANDARD, Engine as _};

    // Decode base64 image
    let image_bytes = match STANDARD.decode(&image_base64) {
        Ok(bytes) => bytes,
        Err(e) => {
            return RemoveBackgroundResult {
                success: false,
                image_data: None,
                error: Some(format!("Base64 디코딩 오류: {}", e)),
            }
        }
    };

    let client = reqwest::Client::new();

    // Use Hugging Face Inference API (free tier available)
    // Note: For production, consider getting an HF API token
    let result = client
        .post("https://router.huggingface.co/hf-inference/models/briaai/RMBG-1.4")
        .header("Content-Type", "application/octet-stream")
        .body(image_bytes)
        .send()
        .await;

    match result {
        Ok(response) => {
            if response.status().is_success() {
                match response.bytes().await {
                    Ok(bytes) => {
                        let base64_result = STANDARD.encode(&bytes);
                        RemoveBackgroundResult {
                            success: true,
                            image_data: Some(format!("data:image/png;base64,{}", base64_result)),
                            error: None,
                        }
                    }
                    Err(e) => RemoveBackgroundResult {
                        success: false,
                        image_data: None,
                        error: Some(format!("응답 읽기 오류: {}", e)),
                    },
                }
            } else {
                let status = response.status().as_u16();
                let error_text = response.text().await.unwrap_or_default();
                RemoveBackgroundResult {
                    success: false,
                    image_data: None,
                    error: Some(format!("API 오류 {}: {}", status, error_text)),
                }
            }
        }
        Err(e) => RemoveBackgroundResult {
            success: false,
            image_data: None,
            error: Some(format!("네트워크 오류: {}", e)),
        },
    }
}

#[derive(Debug, Deserialize, Clone)]
struct R2Config {
    account_id: String,
    access_key_id: String,
    secret_access_key: String,
    bucket: String,
}

#[derive(Debug, Serialize)]
struct R2ObjectInfo {
    key: String,
    name: String,
    size: u64,
    last_modified: Option<String>,
    is_folder: bool,
}

#[derive(Debug, Serialize)]
struct R2ListResult {
    folders: Vec<R2ObjectInfo>,
    files: Vec<R2ObjectInfo>,
}

fn hmac_sha256(key: &[u8], data: &str) -> Vec<u8> {
    use hmac::{Hmac, Mac};
    use sha2::Sha256;
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("hmac key");
    mac.update(data.as_bytes());
    mac.finalize().into_bytes().to_vec()
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(bytes))
}

fn aws_encode(value: &str, keep_slash: bool) -> String {
    let mut out = String::new();
    for b in value.bytes() {
        let ok = b.is_ascii_alphanumeric()
            || matches!(b, b'-' | b'_' | b'.' | b'~')
            || (keep_slash && b == b'/');
        if ok {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn r2_endpoint(config: &R2Config) -> String {
    format!(
        "https://{}.r2.cloudflarestorage.com",
        config.account_id.trim()
    )
}

fn r2_sign_headers(
    config: &R2Config,
    method: &str,
    canonical_uri: &str,
    canonical_query: &str,
    payload_hash: &str,
    content_type: Option<&str>,
) -> Vec<(String, String)> {
    let now = chrono::Utc::now();
    let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = now.format("%Y%m%d").to_string();
    let host = format!("{}.r2.cloudflarestorage.com", config.account_id.trim());

    let mut canonical_headers = format!(
        "host:{}\nx-amz-content-sha256:{}\nx-amz-date:{}\n",
        host, payload_hash, amz_date
    );
    let mut signed_headers = "host;x-amz-content-sha256;x-amz-date".to_string();
    if let Some(ct) = content_type {
        canonical_headers = format!("content-type:{}\n{}", ct, canonical_headers);
        signed_headers = format!("content-type;{}", signed_headers);
    }

    let canonical_request = format!(
        "{}\n{}\n{}\n{}\n{}\n{}",
        method, canonical_uri, canonical_query, canonical_headers, signed_headers, payload_hash
    );
    let credential_scope = format!("{}/auto/s3/aws4_request", date_stamp);
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{}\n{}\n{}",
        amz_date,
        credential_scope,
        sha256_hex(canonical_request.as_bytes())
    );

    let k_date = hmac_sha256(
        format!("AWS4{}", config.secret_access_key).as_bytes(),
        &date_stamp,
    );
    let k_region = hmac_sha256(&k_date, "auto");
    let k_service = hmac_sha256(&k_region, "s3");
    let k_signing = hmac_sha256(&k_service, "aws4_request");
    let signature = hex::encode(hmac_sha256(&k_signing, &string_to_sign));
    let authorization = format!(
        "AWS4-HMAC-SHA256 Credential={}/{}, SignedHeaders={}, Signature={}",
        config.access_key_id.trim(),
        credential_scope,
        signed_headers,
        signature
    );

    let mut headers = vec![
        ("Authorization".to_string(), authorization),
        ("x-amz-content-sha256".to_string(), payload_hash.to_string()),
        ("x-amz-date".to_string(), amz_date),
    ];
    if let Some(ct) = content_type {
        headers.push(("Content-Type".to_string(), ct.to_string()));
    }
    headers
}

fn xml_text(block: &str, tag: &str) -> Option<String> {
    let open = format!("<{}>", tag);
    let close = format!("</{}>", tag);
    let start = block.find(&open)? + open.len();
    let end = block[start..].find(&close)? + start;
    Some(block[start..end].replace("&amp;", "&"))
}

fn split_xml_blocks<'a>(xml: &'a str, tag: &str) -> Vec<&'a str> {
    let mut blocks = Vec::new();
    let open = format!("<{}>", tag);
    let close = format!("</{}>", tag);
    let mut rest = xml;
    while let Some(start) = rest.find(&open) {
        let from = start + open.len();
        if let Some(end_rel) = rest[from..].find(&close) {
            let end = from + end_rel;
            blocks.push(&rest[from..end]);
            rest = &rest[end + close.len()..];
        } else {
            break;
        }
    }
    blocks
}

#[tauri::command]
async fn r2_list_objects(config: R2Config, prefix: Option<String>) -> Result<R2ListResult, String> {
    let prefix = prefix.unwrap_or_default();
    let canonical_uri = format!("/{}", aws_encode(config.bucket.trim(), true));
    let canonical_query = format!(
        "delimiter=%2F&list-type=2&prefix={}",
        aws_encode(&prefix, false)
    );
    let url = format!(
        "{}{}?{}",
        r2_endpoint(&config),
        canonical_uri,
        canonical_query
    );
    let payload_hash = sha256_hex(b"");
    let headers = r2_sign_headers(
        &config,
        "GET",
        &canonical_uri,
        &canonical_query,
        &payload_hash,
        None,
    );
    let client = reqwest::Client::new();
    let mut req = client.get(url);
    for (k, v) in headers {
        req = req.header(k, v);
    }
    let response = req.send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(format!("R2 list failed: {} {}", status, body));
    }
    let xml = response.text().await.map_err(|e| e.to_string())?;
    let folders = split_xml_blocks(&xml, "CommonPrefixes")
        .into_iter()
        .filter_map(|block| {
            let key = xml_text(block, "Prefix")?;
            let name = key
                .trim_end_matches('/')
                .rsplit('/')
                .next()
                .unwrap_or(&key)
                .to_string();
            Some(R2ObjectInfo {
                key,
                name,
                size: 0,
                last_modified: None,
                is_folder: true,
            })
        })
        .collect();
    let files = split_xml_blocks(&xml, "Contents")
        .into_iter()
        .filter_map(|block| {
            let key = xml_text(block, "Key")?;
            if key.ends_with('/') {
                return None;
            }
            let name = key.rsplit('/').next().unwrap_or(&key).to_string();
            let size = xml_text(block, "Size")
                .and_then(|s| s.parse().ok())
                .unwrap_or(0);
            let last_modified = xml_text(block, "LastModified");
            Some(R2ObjectInfo {
                key,
                name,
                size,
                last_modified,
                is_folder: false,
            })
        })
        .collect();
    Ok(R2ListResult { folders, files })
}

#[tauri::command]
async fn r2_put_object(
    config: R2Config,
    key: String,
    content_base64: String,
    content_type: Option<String>,
) -> Result<(), String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let body = STANDARD.decode(content_base64).map_err(|e| e.to_string())?;
    let canonical_uri = format!(
        "/{}/{}",
        aws_encode(config.bucket.trim(), true),
        aws_encode(&key, true)
    );
    let canonical_query = "";
    let payload_hash = sha256_hex(&body);
    let content_type = content_type.unwrap_or_else(|| "application/octet-stream".to_string());
    let headers = r2_sign_headers(
        &config,
        "PUT",
        &canonical_uri,
        canonical_query,
        &payload_hash,
        Some(&content_type),
    );
    let url = format!("{}{}", r2_endpoint(&config), canonical_uri);
    let content_length = body.len();
    let client = reqwest::Client::new();
    let mut req = client
        .put(url)
        .body(body)
        .header("Content-Length", content_length);
    for (k, v) in headers {
        req = req.header(k, v);
    }
    let response = req.send().await.map_err(|e| e.to_string())?;
    if response.status().is_success() {
        Ok(())
    } else {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        Err(format!("R2 upload failed: {} {}", status, body))
    }
}

#[tauri::command]
async fn r2_delete_object(config: R2Config, key: String) -> Result<(), String> {
    let canonical_uri = format!(
        "/{}/{}",
        aws_encode(config.bucket.trim(), true),
        aws_encode(&key, true)
    );
    let canonical_query = "";
    let payload_hash = sha256_hex(b"");
    let headers = r2_sign_headers(
        &config,
        "DELETE",
        &canonical_uri,
        canonical_query,
        &payload_hash,
        None,
    );
    let url = format!("{}{}", r2_endpoint(&config), canonical_uri);
    let client = reqwest::Client::new();
    let mut req = client.delete(url);
    for (k, v) in headers {
        req = req.header(k, v);
    }
    let response = req.send().await.map_err(|e| e.to_string())?;
    if response.status().is_success() {
        Ok(())
    } else {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        Err(format!("R2 delete failed: {} {}", status, body))
    }
}

#[tauri::command]
async fn r2_delete_prefix(config: R2Config, prefix: String) -> Result<(), String> {
    let mut root_prefix = prefix;
    if !root_prefix.ends_with('/') {
        root_prefix.push('/');
    }

    let mut stack = vec![root_prefix.clone()];
    while let Some(current_prefix) = stack.pop() {
        let listed = r2_list_objects(config.clone(), Some(current_prefix.clone())).await?;
        for folder in listed.folders {
            stack.push(folder.key);
        }
        for file in listed.files {
            r2_delete_object(config.clone(), file.key).await?;
        }
        let _ = r2_delete_object(config.clone(), current_prefix).await;
    }
    Ok(())
}

#[tauri::command]
async fn r2_create_folder(config: R2Config, key: String) -> Result<(), String> {
    let folder_key = if key.ends_with('/') {
        key
    } else {
        format!("{}/", key)
    };
    r2_put_object(
        config,
        folder_key,
        String::new(),
        Some("application/x-directory".to_string()),
    )
    .await
}

#[tauri::command]
fn resolve_reference_path(app: AppHandle, file_path: String) -> Result<String, String> {
    let app_data = app.path().app_data_dir().map_err(|error| error.to_string())?;
    reference_paths::resolve(std::path::Path::new(&file_path), &app_data)
        .map(|path| path.to_string_lossy().into_owned())
        .map_err(|error| format!("Failed to resolve reference path: {error}"))
}

#[tauri::command]
async fn create_reference_thumbnail(
    app: AppHandle,
    source_base64: Option<String>,
    file_path: Option<String>,
    width: u32,
    height: u32,
    quality: u8,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        use image::codecs::jpeg::JpegEncoder;
        use image::imageops::FilterType;

        if width == 0 || height == 0 {
            return Err("Thumbnail dimensions must be greater than zero".to_string());
        }

        let bytes = if let Some(path) = file_path.filter(|path| !path.is_empty()) {
            std::fs::read(resolve_reference_path(app, path)?)
                .map_err(|error| format!("Failed to read reference image: {error}"))?
        } else if let Some(encoded) = source_base64.filter(|value| !value.is_empty()) {
            let raw = encoded
                .split_once(',')
                .map(|(_, data)| data)
                .unwrap_or(encoded.as_str());
            STANDARD
                .decode(raw)
                .map_err(|error| format!("Failed to decode reference image: {error}"))?
        } else {
            return Err("No reference image source was provided".to_string());
        };

        let source = image::load_from_memory(&bytes)
            .map_err(|error| format!("Unsupported reference image: {error}"))?;
        let thumbnail = source.resize_to_fill(width, height, FilterType::Lanczos3);
        let mut encoded = Vec::new();
        JpegEncoder::new_with_quality(&mut encoded, quality.clamp(1, 100))
            .encode_image(&thumbnail)
            .map_err(|error| format!("Failed to encode reference thumbnail: {error}"))?;

        Ok(format!(
            "data:image/jpeg;base64,{}",
            STANDARD.encode(encoded)
        ))
    })
    .await
    .map_err(|error| format!("Thumbnail worker failed: {error}"))?
}

#[tauri::command]
async fn create_library_thumbnail(
    file_path: String,
    output_path: String,
    max_edge: u32,
    quality: f32,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        use image::imageops::FilterType;
        use image::GenericImageView;

        if max_edge == 0 {
            return Err("Thumbnail max edge must be greater than zero".to_string());
        }
        if let Some(parent) = std::path::Path::new(&output_path).parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("Failed to create thumbnail directory: {error}"))?;
        }

        let source = image::open(&file_path)
            .map_err(|error| format!("Failed to decode library image: {error}"))?;
        let (width, height) = source.dimensions();
        let scale = (max_edge as f64 / width.max(height) as f64).min(1.0);
        let target_width = ((width as f64 * scale).round() as u32).max(1);
        let target_height = ((height as f64 * scale).round() as u32).max(1);
        let thumbnail = source.resize_exact(target_width, target_height, FilterType::Lanczos3);
        let rgb = thumbnail.to_rgb8();
        let encoded = webp::Encoder::from_rgb(rgb.as_raw(), target_width, target_height)
            .encode(quality.clamp(1.0, 100.0));

        if !std::path::Path::new(&file_path).exists() {
            return Err("Original image was removed".to_string());
        }
        std::fs::write(&output_path, &*encoded)
            .map_err(|error| format!("Failed to write library thumbnail: {error}"))?;
        Ok(output_path)
    })
    .await
    .map_err(|error| format!("Library thumbnail worker failed: {error}"))?
}

#[tauri::command]
async fn find_missing_files(paths: Vec<String>) -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(move || {
        Ok(paths
            .into_iter()
            .filter(|path| !std::path::Path::new(path).is_file())
            .collect())
    })
    .await
    .map_err(|error| format!("File validation worker failed: {error}"))?
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FolderMove {
    source_path: String,
    destination_path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FolderMigrationResult {
    files_moved: usize,
    bytes_moved: u64,
    cleanup_failures: usize,
}

struct PlannedFileMove {
    source: std::path::PathBuf,
    destination: std::path::PathBuf,
    size: u64,
}

fn normalized_path_key(path: &std::path::Path) -> String {
    path.to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

fn paths_overlap(left: &std::path::Path, right: &std::path::Path) -> bool {
    let left_key = normalized_path_key(left);
    let right_key = normalized_path_key(right);
    left_key == right_key
        || left_key.starts_with(&(right_key.clone() + "\\"))
        || right_key.starts_with(&(left_key + "\\"))
}

fn collect_folder_move(
    source: &std::path::Path,
    destination: &std::path::Path,
    excluded_sources: &[std::path::PathBuf],
    directories: &mut Vec<(std::path::PathBuf, std::path::PathBuf)>,
    files: &mut Vec<PlannedFileMove>,
) -> Result<(), String> {
    directories.push((source.to_path_buf(), destination.to_path_buf()));
    let entries = std::fs::read_dir(source)
        .map_err(|error| format!("Failed to read source folder {}: {error}", source.display()))?;

    for entry in entries {
        let entry = entry.map_err(|error| format!("Failed to read folder entry: {error}"))?;
        let source_path = entry.path();
        let destination_path = destination.join(entry.file_name());
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Failed to inspect {}: {error}", source_path.display()))?;

        if file_type.is_dir() {
            let source_key = normalized_path_key(&source_path);
            if excluded_sources
                .iter()
                .any(|excluded| normalized_path_key(excluded) == source_key)
            {
                continue;
            }
            collect_folder_move(
                &source_path,
                &destination_path,
                excluded_sources,
                directories,
                files,
            )?;
        } else if file_type.is_file() {
            let size = entry
                .metadata()
                .map_err(|error| format!("Failed to inspect {}: {error}", source_path.display()))?
                .len();
            files.push(PlannedFileMove {
                source: source_path,
                destination: destination_path,
                size,
            });
        } else {
            return Err(format!(
                "Unsupported file type in source folder: {}",
                source_path.display()
            ));
        }
    }
    Ok(())
}

fn cleanup_copied_files(files: &[std::path::PathBuf], directories: &[std::path::PathBuf]) {
    for path in files.iter().rev() {
        let _ = std::fs::remove_file(path);
    }
    for path in directories.iter().rev() {
        let _ = std::fs::remove_dir(path);
    }
}

fn migrate_folders_blocking(moves: Vec<FolderMove>) -> Result<FolderMigrationResult, String> {
    use std::collections::HashSet;
    use std::path::PathBuf;

    let moves: Vec<(PathBuf, PathBuf)> = moves
        .into_iter()
        .map(|entry| {
            (
                PathBuf::from(entry.source_path),
                PathBuf::from(entry.destination_path),
            )
        })
        .filter(|(source, destination)| {
            normalized_path_key(source) != normalized_path_key(destination)
        })
        .collect();
    let source_roots: Vec<PathBuf> = moves.iter().map(|(source, _)| source.clone()).collect();

    for (source, destination) in &moves {
        if source.exists() && !source.is_dir() {
            return Err(format!("Source is not a folder: {}", source.display()));
        }
        for source_root in &source_roots {
            if paths_overlap(destination, source_root) {
                return Err(format!(
                    "Source and destination folders must not overlap: {} -> {}",
                    source.display(),
                    destination.display()
                ));
            }
        }
    }

    let mut directories = Vec::new();
    let mut files = Vec::new();
    for (source, destination) in &moves {
        if !source.exists() {
            continue;
        }
        let excluded_sources: Vec<PathBuf> = source_roots
            .iter()
            .filter(|candidate| normalized_path_key(candidate) != normalized_path_key(source))
            .cloned()
            .collect();
        collect_folder_move(
            source,
            destination,
            &excluded_sources,
            &mut directories,
            &mut files,
        )?;
    }

    let mut destination_files = HashSet::new();
    for file in &files {
        let destination_key = normalized_path_key(&file.destination);
        if !destination_files.insert(destination_key) {
            return Err(format!(
                "Multiple source files map to the same destination: {}",
                file.destination.display()
            ));
        }
        if file.destination.exists() {
            return Err(format!(
                "A file already exists in the destination: {}",
                file.destination.display()
            ));
        }
    }

    directories.sort_by_key(|(_, destination)| destination.components().count());
    let mut unique_destination_dirs = HashSet::new();
    let mut created_directories = Vec::new();
    for (_, destination) in &directories {
        let key = normalized_path_key(destination);
        if !unique_destination_dirs.insert(key) {
            continue;
        }
        if destination.exists() {
            if !destination.is_dir() {
                return Err(format!(
                    "Destination path is not a folder: {}",
                    destination.display()
                ));
            }
            continue;
        }
        if let Err(error) = std::fs::create_dir_all(destination) {
            cleanup_copied_files(&[], &created_directories);
            return Err(format!(
                "Failed to create destination folder {}: {error}",
                destination.display()
            ));
        }
        created_directories.push(destination.clone());
    }

    let mut copied_files = Vec::new();
    for file in &files {
        if let Some(parent) = file.destination.parent() {
            if let Err(error) = std::fs::create_dir_all(parent) {
                cleanup_copied_files(&copied_files, &created_directories);
                return Err(format!(
                    "Failed to create destination folder {}: {error}",
                    parent.display()
                ));
            }
        }
        if let Err(error) = std::fs::copy(&file.source, &file.destination) {
            cleanup_copied_files(&copied_files, &created_directories);
            return Err(format!("Failed to copy {}: {error}", file.source.display()));
        }
        copied_files.push(file.destination.clone());
    }

    for file in &files {
        let copied_size = match std::fs::metadata(&file.destination) {
            Ok(metadata) => metadata.len(),
            Err(error) => {
                cleanup_copied_files(&copied_files, &created_directories);
                return Err(format!(
                    "Failed to verify {}: {error}",
                    file.destination.display()
                ));
            }
        };
        if copied_size != file.size {
            cleanup_copied_files(&copied_files, &created_directories);
            return Err(format!(
                "Copied file verification failed: {}",
                file.destination.display()
            ));
        }
    }

    let mut cleanup_failures = 0;
    for file in &files {
        if std::fs::remove_file(&file.source).is_err() {
            cleanup_failures += 1;
        }
    }
    directories.sort_by_key(|(source, _)| std::cmp::Reverse(source.components().count()));
    let mut removed_source_dirs = HashSet::new();
    for (source, _) in &directories {
        if removed_source_dirs.insert(normalized_path_key(source))
            && std::fs::remove_dir(source).is_err()
        {
            if source.exists() {
                cleanup_failures += 1;
            }
        }
    }

    Ok(FolderMigrationResult {
        files_moved: files.len(),
        bytes_moved: files.iter().map(|file| file.size).sum(),
        cleanup_failures,
    })
}

#[tauri::command]
async fn migrate_folders(moves: Vec<FolderMove>) -> Result<FolderMigrationResult, String> {
    tokio::task::spawn_blocking(move || migrate_folders_blocking(moves))
        .await
        .map_err(|error| format!("Folder migration worker failed: {error}"))?
}

#[cfg(test)]
mod folder_migration_tests {
    use super::*;

    fn test_root(name: &str) -> std::path::PathBuf {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("nais2-{name}-{nonce}"))
    }

    #[test]
    fn migrates_files_after_verification() {
        let root = test_root("folder-move");
        let source = root.join("source");
        let destination = root.join("destination");
        std::fs::create_dir_all(source.join("nested")).unwrap();
        std::fs::write(source.join("image.png"), b"image-data").unwrap();
        std::fs::write(source.join("nested").join("thumb.webp"), b"thumbnail").unwrap();

        let result = migrate_folders_blocking(vec![FolderMove {
            source_path: source.to_string_lossy().into_owned(),
            destination_path: destination.to_string_lossy().into_owned(),
        }])
        .unwrap();

        assert_eq!(result.files_moved, 2);
        assert!(!source.exists());
        assert_eq!(
            std::fs::read(destination.join("image.png")).unwrap(),
            b"image-data"
        );
        assert_eq!(
            std::fs::read(destination.join("nested").join("thumb.webp")).unwrap(),
            b"thumbnail"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn maps_nested_scene_folder_only_once() {
        let root = test_root("nested-folder-move");
        let source_main = root.join("old-main");
        let source_scene = source_main.join("NAIS_Scene");
        let destination_main = root.join("new-main");
        let destination_scene = root.join("new-scenes");
        std::fs::create_dir_all(&source_scene).unwrap();
        std::fs::write(source_main.join("main.png"), b"main").unwrap();
        std::fs::write(source_scene.join("scene.png"), b"scene").unwrap();

        let result = migrate_folders_blocking(vec![
            FolderMove {
                source_path: source_scene.to_string_lossy().into_owned(),
                destination_path: destination_scene.to_string_lossy().into_owned(),
            },
            FolderMove {
                source_path: source_main.to_string_lossy().into_owned(),
                destination_path: destination_main.to_string_lossy().into_owned(),
            },
        ])
        .unwrap();

        assert_eq!(result.files_moved, 2);
        assert!(destination_main.join("main.png").is_file());
        assert!(destination_scene.join("scene.png").is_file());
        assert!(!destination_main.join("NAIS_Scene").exists());
        assert!(!source_main.exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NativeCharacterReference {
    file_path: Option<String>,
    source_base64: Option<String>,
    cache_key: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NativeVibeReference {
    file_path: Option<String>,
    source_base64: Option<String>,
    encoded_vibe: Option<String>,
    encoded_vibe_path: Option<String>,
    information_extracted: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeGenerationResult {
    success: bool,
    response_base64: Option<String>,
    encoded_vibes: Vec<String>,
    error: Option<String>,
    status_code: Option<u16>,
}

#[derive(Debug)]
struct NativeGenerationError {
    message: String,
    status_code: Option<u16>,
}

impl From<String> for NativeGenerationError {
    fn from(message: String) -> Self {
        Self {
            message,
            status_code: None,
        }
    }
}

fn read_reference_bytes(
    file_path: Option<&str>,
    source_base64: Option<&str>,
) -> Result<Vec<u8>, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};

    if let Some(path) = file_path.filter(|path| !path.is_empty()) {
        return std::fs::read(path)
            .map_err(|error| format!("Failed to read reference image: {error}"));
    }

    let encoded = source_base64
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "Reference image source is missing".to_string())?;
    let raw = encoded
        .split_once(',')
        .map(|(_, data)| data)
        .unwrap_or(encoded);
    STANDARD
        .decode(raw)
        .map_err(|error| format!("Failed to decode reference image: {error}"))
}

/// V5 레퍼런스가 받는 크기: 약 1메가픽셀, 가로·세로 모두 64의 배수 (src/lib/v5-reference.ts와 같은 표).
fn v5_reference_buckets() -> Vec<(u32, u32)> {
    const MEGAPIXEL: u32 = 1024 * 1024;
    let mut portrait = Vec::new();
    let mut height = 4096u32;
    while height >= 1024 {
        portrait.push((MEGAPIXEL / height / 64 * 64, height));
        height -= 64;
    }
    let landscape: Vec<(u32, u32)> = portrait[..portrait.len() - 1]
        .iter()
        .rev()
        .map(|&(width, height)| (height, width))
        .collect();
    portrait.extend(landscape);
    portrait
}

/// 원본 비율에 가장 가까운 V5 크기와, 덮도록 늘린 크기·잘라 낼 왼쪽 위 좌표.
fn pick_v5_reference_bucket(width: u32, height: u32) -> (u32, u32, u32, u32, u32, u32) {
    let width = width.max(1);
    let height = height.max(1);
    let aspect = (width as f64 / height as f64).ln();
    let buckets = v5_reference_buckets();
    let mut best = buckets[0];
    let mut best_distance = (aspect - (best.0 as f64 / best.1 as f64).ln()).abs();
    for bucket in &buckets {
        let distance = (aspect - (bucket.0 as f64 / bucket.1 as f64).ln()).abs();
        if distance < best_distance {
            best = *bucket;
            best_distance = distance;
        }
    }
    let (bucket_width, bucket_height) = best;
    let scale = (bucket_width as f64 / width as f64).max(bucket_height as f64 / height as f64);
    let resize_width = ((width as f64 * scale + 0.5).floor() as u32).max(bucket_width);
    let resize_height = ((height as f64 * scale + 0.5).floor() as u32).max(bucket_height);
    (
        bucket_width,
        bucket_height,
        resize_width,
        resize_height,
        (resize_width - bucket_width) / 2,
        (resize_height - bucket_height) / 2,
    )
}

async fn prepare_character_reference(
    reference: NativeCharacterReference,
    v5: bool,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        use image::codecs::jpeg::JpegEncoder;
        use image::imageops::{overlay, FilterType};
        use image::GenericImageView;

        let bytes = read_reference_bytes(
            reference.file_path.as_deref(),
            reference.source_base64.as_deref(),
        )?;
        let source = image::load_from_memory(&bytes)
            .map_err(|error| format!("Unsupported character reference image: {error}"))?;
        let (width, height) = source.dimensions();
        if v5 {
            // V5: 덮도록 늘리고 가운데를 잘라 PNG로 보낸다 (V4.5의 검은 여백 캔버스·JPEG와 다르다).
            let (bucket_width, bucket_height, resize_width, resize_height, left, top) =
                pick_v5_reference_bucket(width, height);
            let fitted = if width == bucket_width && height == bucket_height {
                source
            } else {
                source
                    .resize_exact(resize_width, resize_height, FilterType::Lanczos3)
                    .crop_imm(left, top, bucket_width, bucket_height)
            };
            let mut encoded = Vec::new();
            image::DynamicImage::ImageRgb8(fitted.to_rgb8())
                .write_to(&mut std::io::Cursor::new(&mut encoded), image::ImageFormat::Png)
                .map_err(|error| format!("Failed to encode character reference: {error}"))?;
            return Ok(STANDARD.encode(encoded));
        }
        let (target_width, target_height) = if width > height {
            (1536, 1024)
        } else if width < height {
            (1024, 1536)
        } else {
            (1472, 1472)
        };
        let scale = (target_width as f64 / width as f64).min(target_height as f64 / height as f64);
        let resized_width = ((width as f64 * scale).round() as u32).max(1);
        let resized_height = ((height as f64 * scale).round() as u32).max(1);
        let resized = source.resize_exact(resized_width, resized_height, FilterType::Lanczos3);
        let mut canvas = image::DynamicImage::new_rgb8(target_width, target_height);
        overlay(
            &mut canvas,
            &resized,
            ((target_width - resized_width) / 2) as i64,
            ((target_height - resized_height) / 2) as i64,
        );

        let mut encoded = Vec::new();
        JpegEncoder::new_with_quality(&mut encoded, 95)
            .encode_image(&canvas)
            .map_err(|error| format!("Failed to encode character reference: {error}"))?;
        Ok(STANDARD.encode(encoded))
    })
    .await
    .map_err(|error| format!("Character reference worker failed: {error}"))?
}

async fn prepare_generation_references(
    app: &AppHandle,
    client: &reqwest::Client,
    token: &str,
    mut payload: serde_json::Value,
    character_references: Vec<NativeCharacterReference>,
    vibe_references: Vec<NativeVibeReference>,
) -> Result<(serde_json::Value, Vec<String>), NativeGenerationError> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};

    let v5 = payload
        .get("model")
        .and_then(serde_json::Value::as_str)
        .is_some_and(|model| model.contains("nai-diffusion-5-"));
    let mut processed_characters = Vec::new();
    let mut cached_characters = Vec::new();
    for mut reference in character_references {
        if let Some(cache_key) = reference.cache_key.as_ref().filter(|key| !key.is_empty()) {
            cached_characters.push(serde_json::json!({ "cache_secret_key": cache_key }));
        } else {
            if let Some(path) = reference.file_path.take().filter(|path| !path.is_empty()) {
                reference.file_path = Some(resolve_reference_path(app.clone(), path)?);
            }
            processed_characters.push(prepare_character_reference(reference, v5).await?);
        }
    }

    let mut processed_vibes = Vec::new();
    let mut newly_encoded_vibes = Vec::new();
    for mut reference in vibe_references {
        if let Some(encoded) = reference.encoded_vibe.filter(|value| !value.is_empty()) {
            processed_vibes.push(encoded);
            continue;
        }
        if let Some(path) = reference
            .encoded_vibe_path
            .as_deref()
            .filter(|path| !path.is_empty())
        {
            let encoded_bytes = tokio::fs::read(resolve_reference_path(app.clone(), path.to_string())?)
                .await
                .map_err(|error| format!("Failed to read encoded vibe cache: {error}"))?;
            processed_vibes.push(STANDARD.encode(encoded_bytes));
            continue;
        }

        if let Some(path) = reference.file_path.take().filter(|path| !path.is_empty()) {
            reference.file_path = Some(resolve_reference_path(app.clone(), path)?);
        }
        let bytes = tokio::task::spawn_blocking({
            let file_path = reference.file_path.clone();
            let source_base64 = reference.source_base64.clone();
            move || read_reference_bytes(file_path.as_deref(), source_base64.as_deref())
        })
        .await
        .map_err(|error| format!("Vibe reference worker failed: {error}"))??;
        let encoded_source = STANDARD.encode(bytes);
        let response = client
            .post("https://image.novelai.net/ai/encode-vibe")
            .header("Authorization", format!("Bearer {token}"))
            .header("Content-Type", "application/json")
            .header("User-Agent", "NAIS2_Client/1.0")
            .json(&serde_json::json!({
                "image": encoded_source,
                "model": "nai-diffusion-4-5-full",
                "information_extracted": reference.information_extracted,
            }))
            .send()
            .await
            .map_err(|error| format!("Vibe encoding request failed: {error}"))?;
        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            return Err(NativeGenerationError {
                message: format!("Vibe encoding failed: {status} {body}"),
                status_code: Some(status.as_u16()),
            });
        }
        let encoded = STANDARD.encode(
            response
                .bytes()
                .await
                .map_err(|error| format!("Failed to read encoded vibe: {error}"))?,
        );
        processed_vibes.push(encoded.clone());
        newly_encoded_vibes.push(encoded);
    }

    let parameters = payload
        .get_mut("parameters")
        .and_then(serde_json::Value::as_object_mut)
        .ok_or_else(|| "Generation payload parameters are missing".to_string())?;
    parameters.remove("director_reference_images");
    parameters.remove("director_reference_images_cached");
    parameters.remove("reference_image_multiple");
    if !processed_characters.is_empty() {
        parameters.insert(
            "director_reference_images".to_string(),
            serde_json::Value::Array(
                processed_characters
                    .into_iter()
                    .map(serde_json::Value::String)
                    .collect(),
            ),
        );
    }
    if !cached_characters.is_empty() {
        parameters.insert(
            "director_reference_images_cached".to_string(),
            serde_json::Value::Array(cached_characters),
        );
    }
    if !processed_vibes.is_empty() {
        parameters.insert(
            "reference_image_multiple".to_string(),
            serde_json::Value::Array(
                processed_vibes
                    .into_iter()
                    .map(serde_json::Value::String)
                    .collect(),
            ),
        );
    }

    Ok((payload, newly_encoded_vibes))
}

#[tauri::command]
async fn generate_image_with_references(
    app: AppHandle,
    token: String,
    payload: serde_json::Value,
    character_references: Vec<NativeCharacterReference>,
    vibe_references: Vec<NativeVibeReference>,
) -> NativeGenerationResult {
    use base64::{engine::general_purpose::STANDARD, Engine as _};

    let client = reqwest::Client::new();
    let token = token.trim().to_string();
    let prepared = prepare_generation_references(
        &app,
        &client,
        &token,
        payload,
        character_references,
        vibe_references,
    )
    .await;
    let (payload, encoded_vibes) = match prepared {
        Ok(value) => value,
        Err(error) => {
            return NativeGenerationResult {
                success: false,
                response_base64: None,
                encoded_vibes: Vec::new(),
                status_code: error.status_code,
                error: Some(error.message),
            }
        }
    };

    let response = client
        .post("https://image.novelai.net/ai/generate-image")
        .header("Authorization", format!("Bearer {token}"))
        .header("Content-Type", "application/json")
        .header("User-Agent", "NAIS2_Client/1.0")
        .json(&payload)
        .send()
        .await;
    match response {
        Ok(response) => {
            let status = response.status();
            if !status.is_success() {
                let body = response.text().await.unwrap_or_default();
                return NativeGenerationResult {
                    success: false,
                    response_base64: None,
                    encoded_vibes,
                    error: Some(format!("API Error: {status} {body}")),
                    status_code: Some(status.as_u16()),
                };
            }
            match response.bytes().await {
                Ok(bytes) => NativeGenerationResult {
                    success: true,
                    response_base64: Some(STANDARD.encode(bytes)),
                    encoded_vibes,
                    error: None,
                    status_code: None,
                },
                Err(error) => NativeGenerationResult {
                    success: false,
                    response_base64: None,
                    encoded_vibes,
                    error: Some(format!("Failed to read generation response: {error}")),
                    status_code: None,
                },
            }
        }
        Err(error) => NativeGenerationResult {
            success: false,
            response_base64: None,
            encoded_vibes,
            error: Some(format!("Generation request failed: {error}")),
            status_code: None,
        },
    }
}

#[tauri::command]
async fn generate_image_stream_with_references(
    app: AppHandle,
    token: String,
    payload: serde_json::Value,
    character_references: Vec<NativeCharacterReference>,
    vibe_references: Vec<NativeVibeReference>,
    on_chunk: tauri::ipc::Channel<tauri::ipc::InvokeResponseBody>,
) -> NativeGenerationResult {
    let client = reqwest::Client::new();
    let token = token.trim().to_string();
    let prepared = prepare_generation_references(
        &app,
        &client,
        &token,
        payload,
        character_references,
        vibe_references,
    )
    .await;
    let (payload, encoded_vibes) = match prepared {
        Ok(value) => value,
        Err(error) => {
            return NativeGenerationResult {
                success: false,
                response_base64: None,
                encoded_vibes: Vec::new(),
                status_code: error.status_code,
                error: Some(error.message),
            }
        }
    };

    let response = client
        .post("https://image.novelai.net/ai/generate-image-stream")
        .header("Authorization", format!("Bearer {token}"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/x-msgpack")
        .header("User-Agent", "NAIS2_Client/1.0")
        .json(&payload)
        .send()
        .await;
    let mut response = match response {
        Ok(response) => response,
        Err(error) => {
            return NativeGenerationResult {
                success: false,
                response_base64: None,
                encoded_vibes,
                error: Some(format!("Streaming request failed: {error}")),
                status_code: None,
            }
        }
    };
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return NativeGenerationResult {
            success: false,
            response_base64: None,
            encoded_vibes,
            error: Some(format!("API Error: {status} {body}")),
            status_code: Some(status.as_u16()),
        };
    }

    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                if let Err(error) =
                    on_chunk.send(tauri::ipc::InvokeResponseBody::Raw(chunk.to_vec()))
                {
                    return NativeGenerationResult {
                        success: false,
                        response_base64: None,
                        encoded_vibes,
                        error: Some(format!("Failed to forward stream data: {error}")),
                        status_code: None,
                    };
                }
            }
            Ok(None) => break,
            Err(error) => {
                return NativeGenerationResult {
                    success: false,
                    response_base64: None,
                    encoded_vibes,
                    error: Some(format!("Failed to read stream data: {error}")),
                    status_code: None,
                }
            }
        }
    }

    if let Err(error) = on_chunk.send(tauri::ipc::InvokeResponseBody::Json(
        "{\"done\":true}".to_string(),
    )) {
        return NativeGenerationResult {
            success: false,
            response_base64: None,
            encoded_vibes,
            error: Some(format!("Failed to send stream completion: {error}")),
            status_code: None,
        };
    }

    NativeGenerationResult {
        success: true,
        response_base64: None,
        encoded_vibes,
        error: None,
        status_code: None,
    }
}

fn open_state_database(path: &std::path::Path) -> Result<rusqlite::Connection, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("Failed to create state database directory: {error}"))?;
    }

    let connection = rusqlite::Connection::open(path)
        .map_err(|error| format!("Failed to open state database: {error}"))?;
    connection
        .busy_timeout(std::time::Duration::from_secs(5))
        .map_err(|error| format!("Failed to configure state database timeout: {error}"))?;
    connection
        .pragma_update(None, "journal_mode", "WAL")
        .map_err(|error| format!("Failed to enable state database WAL mode: {error}"))?;
    connection
        .pragma_update(None, "synchronous", "NORMAL")
        .map_err(|error| format!("Failed to configure state database sync mode: {error}"))?;
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS app_state (
                key TEXT PRIMARY KEY NOT NULL,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );",
        )
        .map_err(|error| format!("Failed to initialize state database: {error}"))?;
    Ok(connection)
}

fn state_database_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|directory| directory.join("nais2-forge-state.sqlite3"))
        .map_err(|error| format!("Failed to resolve app data directory: {error}"))
}

#[tauri::command]
async fn state_db_get(app: tauri::AppHandle, key: String) -> Result<Option<String>, String> {
    let path = state_database_path(&app)?;
    tokio::task::spawn_blocking(move || {
        use rusqlite::OptionalExtension;

        let connection = open_state_database(&path)?;
        connection
            .query_row(
                "SELECT value FROM app_state WHERE key = ?1",
                [&key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("Failed to read state database key: {error}"))
    })
    .await
    .map_err(|error| format!("State database read worker failed: {error}"))?
}

#[tauri::command]
async fn state_db_set(app: tauri::AppHandle, key: String, value: String) -> Result<(), String> {
    let path = state_database_path(&app)?;
    tokio::task::spawn_blocking(move || {
        let connection = open_state_database(&path)?;
        let updated_at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis()
            .min(i64::MAX as u128) as i64;
        connection
            .execute(
                "INSERT INTO app_state (key, value, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                rusqlite::params![key, value, updated_at],
            )
            .map(|_| ())
            .map_err(|error| format!("Failed to write state database key: {error}"))
    })
    .await
    .map_err(|error| format!("State database write worker failed: {error}"))?
}

#[tauri::command]
async fn state_db_remove(app: tauri::AppHandle, key: String) -> Result<(), String> {
    let path = state_database_path(&app)?;
    tokio::task::spawn_blocking(move || {
        let connection = open_state_database(&path)?;
        connection
            .execute("DELETE FROM app_state WHERE key = ?1", [&key])
            .map(|_| ())
            .map_err(|error| format!("Failed to remove state database key: {error}"))
    })
    .await
    .map_err(|error| format!("State database remove worker failed: {error}"))?
}

use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url};

#[derive(Serialize, Deserialize)]
struct DanbooruTagCategories {
    artist: bool,
    copyright: bool,
    characters: bool,
    general: bool,
    meta: bool,
}

fn is_danbooru_url(url: &Url) -> bool {
    matches!(url.host_str(), Some("donmai.us"))
        || url.host_str().is_some_and(|host| host.ends_with(".donmai.us"))
}

fn build_danbooru_copy_script(categories: &DanbooruTagCategories) -> String {
    let categories = serde_json::to_string(categories).expect("Danbooru category flags are serializable");
    format!(r#"(() => {{
        const categories = {categories};
        const types = {{ artist: 1, copyright: 3, characters: 4, general: 0, meta: 5 }};
        const text = Object.entries(types)
            .filter(([category]) => categories[category])
            .map(([, type]) => Array.from(document.querySelectorAll(`li[data-tag-name].tag-type-${{type}}`))
                .map((tag) => tag.getAttribute('data-tag-name'))
                .filter(Boolean)
                .join(', '))
            .filter(Boolean)
            .join('\n');
        if (!text) return;
        const fallback = () => {{
            const input = document.createElement('textarea');
            input.value = text;
            input.style.cssText = 'position:fixed;opacity:0';
            document.body.append(input);
            input.select();
            try {{ document.execCommand('copy'); }} finally {{ input.remove(); }}
        }};
        if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).catch(fallback);
        else fallback();
    }})();"#)
}

// Store for tracking embedded webviews
struct EmbeddedWebviews {
    webviews: HashMap<String, bool>,
}

static EMBEDDED_WEBVIEWS: std::sync::LazyLock<Mutex<EmbeddedWebviews>> =
    std::sync::LazyLock::new(|| {
        Mutex::new(EmbeddedWebviews {
            webviews: HashMap::new(),
        })
    });

#[tauri::command]
async fn open_embedded_browser(
    app: AppHandle,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    // Close existing embedded browser if any
    let _ = close_embedded_browser(app.clone()).await;

    let parsed_url = Url::parse(&url).map_err(|e| format!("Invalid URL: {}", e))?;

    // Get the main window (not WebviewWindow, but Window for add_child)
    let window = app.get_window("main").ok_or("Main window not found")?;

    // Create a WebviewBuilder for the embedded browser
    let webview_builder = tauri::webview::WebviewBuilder::new(
        "embedded_browser",
        tauri::WebviewUrl::External(parsed_url),
    ).use_https_scheme(true);

    // Add as child webview within the main window
    window
        .add_child(
            webview_builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(width, height),
        )
        .map_err(|e| format!("Failed to create embedded webview: {}", e))?;

    // Track the webview
    if let Ok(mut store) = EMBEDDED_WEBVIEWS.lock() {
        store.webviews.insert("embedded_browser".to_string(), true);
    }

    Ok(())
}

#[tauri::command]
async fn close_embedded_browser(app: AppHandle) -> Result<(), String> {
    if let Some(webview) = app.get_webview("embedded_browser") {
        webview
            .close()
            .map_err(|e| format!("Failed to close: {}", e))?;
    }

    if let Ok(mut store) = EMBEDDED_WEBVIEWS.lock() {
        store.webviews.remove("embedded_browser");
    }

    Ok(())
}

#[tauri::command]
async fn navigate_embedded_browser(app: AppHandle, url: String) -> Result<(), String> {
    if let Some(webview) = app.get_webview("embedded_browser") {
        let parsed_url = Url::parse(&url).map_err(|e| format!("Invalid URL: {}", e))?;
        webview
            .navigate(parsed_url)
            .map_err(|e| format!("Navigation failed: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
async fn resize_embedded_browser(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if let Some(webview) = app.get_webview("embedded_browser") {
        webview
            .set_position(LogicalPosition::new(x, y))
            .map_err(|e| format!("Position failed: {}", e))?;
        webview
            .set_size(LogicalSize::new(width, height))
            .map_err(|e| format!("Size failed: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
async fn show_embedded_browser(app: AppHandle) -> Result<(), String> {
    if let Some(webview) = app.get_webview("embedded_browser") {
        webview.show().map_err(|e| format!("Show failed: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
async fn hide_embedded_browser(app: AppHandle) -> Result<(), String> {
    if let Some(webview) = app.get_webview("embedded_browser") {
        webview.hide().map_err(|e| format!("Hide failed: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
async fn is_browser_open(app: AppHandle) -> bool {
    app.get_webview("embedded_browser").is_some()
}

#[tauri::command]
async fn zoom_embedded_browser(app: AppHandle, zoom_level: f64) -> Result<(), String> {
    if let Some(webview) = app.get_webview("embedded_browser") {
        // Use CSS zoom property via JavaScript
        let js = format!("document.body.style.zoom = '{}';", zoom_level);
        webview
            .eval(&js)
            .map_err(|e| format!("Zoom failed: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
async fn is_danbooru_browser_page(app: AppHandle) -> bool {
    app.get_webview("embedded_browser")
        .and_then(|webview| webview.url().ok())
        .is_some_and(|url| is_danbooru_url(&url))
}

#[tauri::command]
async fn copy_danbooru_tags(
    app: AppHandle,
    categories: DanbooruTagCategories,
) -> Result<(), String> {
    let webview = app.get_webview("embedded_browser").ok_or("Embedded browser is not open")?;
    let url = webview.url().map_err(|error| format!("Failed to read browser URL: {error}"))?;
    if !is_danbooru_url(&url) {
        return Err("Danbooru tag copying is only available on donmai.us pages".to_string());
    }
    webview
        .eval(build_danbooru_copy_script(&categories))
        .map_err(|error| format!("Failed to copy Danbooru tags: {error}"))
}

fn is_danbooru_read_url(current: &Url, target: &Url) -> bool {
    is_danbooru_url(current) && current.scheme() == "https"
        && target.origin() == current.origin() && target.username().is_empty() && target.password().is_none()
        && (target.path().starts_with("/wiki_pages/") || target.path().starts_with("/posts/"))
}

struct PendingDanbooruRead {
    origin: String,
    sender: tokio::sync::oneshot::Sender<serde_json::Value>,
}

static DANBOORU_READS: std::sync::LazyLock<Mutex<HashMap<String, PendingDanbooruRead>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));
static DANBOORU_READ_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn receive_danbooru_read(webview: &str, request: &tauri::http::Request<Vec<u8>>) -> u16 {
    if webview != "embedded_browser" || request.method() != "POST" || request.body().len() > 8 * 1024 * 1024 {
        return 403;
    }
    let id = request.uri().path().trim_start_matches('/');
    let Ok(mut pending) = DANBOORU_READS.lock() else { return 500; };
    let Some(read) = pending.get(id) else { return 404; };
    if request.headers().get("Origin").and_then(|value| value.to_str().ok()) != Some(read.origin.as_str()) {
        return 403;
    }
    let Ok(value) = serde_json::from_slice(request.body()) else { return 400; };
    if let Some(read) = pending.remove(id) { let _ = read.sender.send(value); }
    204
}

#[tauri::command]
async fn read_danbooru_page(app: AppHandle, path: Option<String>) -> Result<serde_json::Value, String> {
    let webview = app.get_webview("embedded_browser").ok_or("Embedded browser is not open")?;
    let current = webview.url().map_err(|error| error.to_string())?;
    if !is_danbooru_url(&current) || current.scheme() != "https" {
        return Err("Open a Danbooru wiki page first".into());
    }
    let url = match &path {
        Some(path) => current.join(path).map_err(|error| error.to_string())?,
        None => current.clone(),
    };
    if !is_danbooru_read_url(&current, &url) {
        return Err("Only Danbooru wiki and post pages are allowed".into());
    }
    let id = DANBOORU_READ_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed).to_string();
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let origin = current.origin().ascii_serialization();
    DANBOORU_READS.lock().map_err(|error| error.to_string())?
        .insert(id.clone(), PendingDanbooruRead { origin: origin.clone(), sender });
    let reply_url = if cfg!(any(target_os = "windows", target_os = "android")) {
        format!("https://danbooru-reader.localhost/{id}")
    } else { format!("danbooru-reader://localhost/{id}") };
    let script = format!("{}({}, {}, {});", include_str!("danbooru-read.js"),
        serde_json::to_string(&path.map(|_| url.as_str())).unwrap(),
        serde_json::to_string(&origin).unwrap(), serde_json::to_string(&reply_url).unwrap());
    let result = match webview.eval(script) {
        Ok(()) => tokio::time::timeout(std::time::Duration::from_secs(25), receiver).await
            .map_err(|_| "Danbooru browser read timed out; keep the wiki page open".to_string())
            .and_then(|value| value.map_err(|error| error.to_string())),
        Err(error) => Err(error.to_string()),
    };
    DANBOORU_READS.lock().map_err(|error| error.to_string())?.remove(&id);
    let value = result?;
    if let Some(error) = value.get("error").and_then(|error| error.as_str()) { return Err(error.into()); }
    let returned_url = value.get("url").and_then(|value| value.as_str()).ok_or("Missing page URL")?;
    let returned_url = Url::parse(returned_url).map_err(|error| error.to_string())?;
    if !is_danbooru_read_url(&current, &returned_url) || returned_url.path() != url.path() {
        return Err("Danbooru page changed during extraction".into());
    }
    let html = value.get("html").and_then(|value| value.as_str()).ok_or("Missing page content")?;
    if html.len() > 4 * 1024 * 1024 { return Err("Danbooru page is too large".into()); }
    Ok(value)
}

#[cfg(test)]
mod embedded_browser_tests {
    use super::*;

    #[test]
    fn browser_read_reply_is_origin_bound_and_consumed_once() {
        let (sender, mut receiver) = tokio::sync::oneshot::channel();
        DANBOORU_READS.lock().unwrap().insert("test-reply".into(), PendingDanbooruRead {
            origin: "https://danbooru.donmai.us".into(), sender,
        });
        let request = |origin: &str| tauri::http::Request::builder()
            .method("POST").uri("https://danbooru-reader.localhost/test-reply")
            .header("Origin", origin).body(br#"{"html":"test"}"#.to_vec()).unwrap();
        assert_eq!(receive_danbooru_read("main", &request("https://danbooru.donmai.us")), 403);
        assert_eq!(receive_danbooru_read("embedded_browser", &request("https://example.com")), 403);
        assert_eq!(receive_danbooru_read("embedded_browser", &request("https://danbooru.donmai.us")), 204);
        assert_eq!(receiver.try_recv().unwrap()["html"], "test");
        assert_eq!(receive_danbooru_read("embedded_browser", &request("https://danbooru.donmai.us")), 404);
    }

    #[test]
    fn wiki_reads_stay_on_the_current_https_origin() {
        let current = Url::parse("https://danbooru.donmai.us/wiki_pages/hatsune_miku").unwrap();
        for path in ["/wiki_pages/hatsune_miku", "/posts/6549225.json"] {
            assert!(is_danbooru_read_url(&current, &current.join(path).unwrap()));
        }
        for path in ["https://example.com/posts/1", "https://donmai.us.example/posts/1", "http://danbooru.donmai.us/posts/1", "/users/1", "https://user@danbooru.donmai.us/posts/1"] {
            assert!(!is_danbooru_read_url(&current, &current.join(path).unwrap()));
        }
    }

    #[test]
    fn accepts_only_danbooru_hosts() {
        assert!(is_danbooru_url(&Url::parse("https://danbooru.donmai.us/posts/1").unwrap()));
        assert!(is_danbooru_url(&Url::parse("https://hijiribe.donmai.us/posts/1").unwrap()));
        assert!(!is_danbooru_url(&Url::parse("https://donmai.us.example/posts/1").unwrap()));
    }

    #[test]
    fn copy_script_reads_raw_tag_attributes() {
        let script = build_danbooru_copy_script(&DanbooruTagCategories {
            artist: true,
            copyright: false,
            characters: true,
            general: true,
            meta: false,
        });
        assert!(script.contains("li[data-tag-name].tag-type-${type}"));
        assert!(script.contains("getAttribute('data-tag-name')"));
        assert!(script.contains("join(', ')"));
        assert!(script.contains("join('\\n')"));
    }
}

// ---------------------------------------------------------------------------
// 알림 모아보기 (다른 플랫폼 댓글 관리). 로직은 프런트엔드 `src/inbox`에 있고,
// 여기서는 HTTP 전송·파일·암호화·로그인 브라우저 실행만 연결한다.
// ---------------------------------------------------------------------------

fn inbox_directory(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|directory| directory.join("creator-inbox"))
        .map_err(|error| format!("Failed to resolve app data directory: {error}"))
}

fn inbox_profile_directory(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|directory| directory.join("moa-login").join("browser-profile"))
        .map_err(|error| format!("Failed to resolve app data directory: {error}"))
}

#[derive(Debug, Deserialize)]
struct InboxHttpRequest {
    url: String,
    method: String,
    #[serde(default)]
    headers: Vec<(String, String)>,
    body: Option<String>,
    #[serde(rename = "timeoutMs")]
    timeout_ms: Option<u64>,
}

#[derive(Debug, Serialize)]
struct InboxHttpResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
}

/// 허용된 플랫폼 호스트로만 요청을 보낸다. 리다이렉트는 따라가지 않고 그대로 돌려준다.
#[tauri::command]
async fn inbox_http(request: InboxHttpRequest) -> Result<InboxHttpResponse, String> {
    let url = Url::parse(&request.url).map_err(|_| "INVALID_URL".to_string())?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return Err("UNAPPROVED_HOST".to_string());
    }
    if !inbox_native::host_allowed(url.host_str().unwrap_or_default()) {
        return Err("UNAPPROVED_HOST".to_string());
    }
    let method = reqwest::Method::from_bytes(request.method.to_ascii_uppercase().as_bytes())
        .map_err(|_| "INVALID_METHOD".to_string())?;
    let timeout = request.timeout_ms.unwrap_or(15_000).clamp(1_000, 60_000);
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_millis(timeout))
        .build()
        .map_err(|error| format!("NETWORK_ERROR: {error}"))?;
    let mut builder = client.request(method, url.as_str());
    for (name, value) in &request.headers {
        builder = builder.header(name.as_str(), value.as_str());
    }
    if let Some(body) = request.body {
        builder = builder.body(body);
    }
    let response = builder
        .send()
        .await
        .map_err(|error| format!("NETWORK_ERROR: {error}"))?;
    let status = response.status().as_u16();
    let headers: Vec<(String, String)> = response
        .headers()
        .iter()
        .map(|(name, value)| {
            (
                name.as_str().to_string(),
                String::from_utf8_lossy(value.as_bytes()).into_owned(),
            )
        })
        .collect();
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("NETWORK_ERROR: {error}"))?;
    Ok(InboxHttpResponse {
        status,
        headers,
        body: String::from_utf8_lossy(&bytes).into_owned(),
    })
}

#[tauri::command]
async fn inbox_file_read(app: tauri::AppHandle, name: String) -> Result<Option<String>, String> {
    let directory = inbox_directory(&app)?;
    tokio::task::spawn_blocking(move || inbox_native::read_store_file(&directory, &name))
        .await
        .map_err(|error| format!("Inbox file task failed: {error}"))?
}

#[tauri::command]
async fn inbox_file_write(app: tauri::AppHandle, name: String, data: String) -> Result<(), String> {
    let directory = inbox_directory(&app)?;
    tokio::task::spawn_blocking(move || inbox_native::write_store_file(&directory, &name, &data))
        .await
        .map_err(|error| format!("Inbox file task failed: {error}"))?
}

#[tauri::command]
async fn inbox_vault_load(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let file = inbox_directory(&app)?.join("direct-sessions.bin");
    tokio::task::spawn_blocking(move || inbox_native::vault_load(&file))
        .await
        .map_err(|error| format!("Inbox vault task failed: {error}"))?
}

#[tauri::command]
async fn inbox_vault_save(app: tauri::AppHandle, data: String) -> Result<(), String> {
    let file = inbox_directory(&app)?.join("direct-sessions.bin");
    tokio::task::spawn_blocking(move || inbox_native::vault_save(&file, &data))
        .await
        .map_err(|error| format!("Inbox vault task failed: {error}"))?
}

#[tauri::command]
async fn inbox_browser_available() -> bool {
    inbox_native::find_browser().is_some()
}

#[tauri::command]
async fn inbox_profile_in_use(app: tauri::AppHandle) -> Result<bool, String> {
    let profile = inbox_profile_directory(&app)?;
    Ok(inbox_native::profile_in_use(&profile))
}

#[tauri::command]
async fn inbox_open_sign_in(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let profile = inbox_profile_directory(&app)?;
    tokio::task::spawn_blocking(move || inbox_native::open_sign_in_window(&profile, &url))
        .await
        .map_err(|error| format!("Inbox browser task failed: {error}"))?
}

#[tauri::command]
async fn inbox_launch_debug_browser(app: tauri::AppHandle, origins: String) -> Result<(), String> {
    let profile = inbox_profile_directory(&app)?;
    tokio::task::spawn_blocking(move || inbox_native::launch_debug_browser(&profile, &origins))
        .await
        .map_err(|error| format!("Inbox browser task failed: {error}"))?
}

#[tauri::command]
async fn inbox_debug_endpoint(app: tauri::AppHandle) -> Result<Option<(u16, String)>, String> {
    let profile = inbox_profile_directory(&app)?;
    Ok(inbox_native::debug_endpoint(&profile))
}

#[tauri::command]
async fn inbox_debug_browser_alive() -> bool {
    inbox_native::debug_browser_alive()
}

#[tauri::command]
async fn inbox_wait_debug_browser_exit(timeout: u64) -> Result<bool, String> {
    let timeout = std::time::Duration::from_millis(timeout.min(30_000));
    tokio::task::spawn_blocking(move || inbox_native::wait_debug_browser_exit(timeout))
        .await
        .map_err(|error| format!("Inbox browser task failed: {error}"))
}

#[tauri::command]
async fn inbox_kill_debug_browser() -> Result<(), String> {
    tokio::task::spawn_blocking(inbox_native::kill_debug_browser)
        .await
        .map_err(|error| format!("Inbox browser task failed: {error}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 「디버깅 포트」를 켜 두었으면 웹뷰를 만들기 전에 포트를 연다
    bureau::apply_debug_env();
    let mut builder = tauri::Builder::default();

    #[cfg(any(target_os = "windows", target_os = "linux", target_os = "macos"))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            use tauri::Manager;
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }));
    }

    builder
        .register_uri_scheme_protocol("danbooru-reader", |context, request| {
            let origin = request.headers().get("Origin").cloned();
            let status = receive_danbooru_read(context.webview_label(), &request);
            let mut response = tauri::http::Response::builder().status(status);
            if status == 204 {
                if let Some(origin) = origin { response = response.header("Access-Control-Allow-Origin", origin); }
            }
            response.body(Vec::<u8>::new()).unwrap()
        })
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_deep_link::init())
        .invoke_handler(tauri::generate_handler![
            bureau::bureau_debug_status,
            bureau::bureau_set_debug,
            bureau::bureau_popout,
            gpt_image::gpt_auth_status,
            gpt_image::gpt_generate_image,
            gpt_image::gpt_cancel_image,
            verify_token,
            get_anlas_balance,
            nai_subscription_raw,
            upscale_image,
            augment_image,
            remove_background,
            open_embedded_browser,
            close_embedded_browser,
            navigate_embedded_browser,
            resize_embedded_browser,
            show_embedded_browser,
            hide_embedded_browser,
            is_browser_open,
            zoom_embedded_browser,
            is_danbooru_browser_page,
            copy_danbooru_tags,
            read_danbooru_page,
            r2_list_objects,
            r2_put_object,
            r2_delete_object,
            r2_delete_prefix,
            r2_create_folder,
            create_reference_thumbnail,
            resolve_reference_path,
            create_library_thumbnail,
            find_missing_files,
            migrate_folders,
            generate_image_with_references,
            generate_image_stream_with_references,
            state_db_get,
            state_db_set,
            state_db_remove,
            export_scene_images_zip,
            export_scene_images_folder,
            rell_list_image_files,
            restore_scan_images,
            rell_list_subfolders,
            rell_translate_free,
            rell_translate_deepl,
            inbox_http,
            inbox_file_read,
            inbox_file_write,
            inbox_vault_load,
            inbox_vault_save,
            inbox_browser_available,
            inbox_profile_in_use,
            inbox_open_sign_in,
            inbox_launch_debug_browser,
            inbox_debug_endpoint,
            inbox_debug_browser_alive,
            inbox_wait_debug_browser_exit,
            inbox_kill_debug_browser,
        ])
        .setup(|app| {
            #[cfg(any(target_os = "windows", target_os = "linux", target_os = "macos"))]
            if let Err(error) = app_data_migration::migrate_legacy_app_data(app.handle()) {
                use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
                app.dialog()
                    .message(format!(
                        "App data migration failed. No files were deleted, and the app will close to prevent starting with empty data. Restart the app to retry.\n\n{error}"
                    ))
                    .title("NAIS2-Forge data migration")
                    .kind(MessageDialogKind::Error)
                    .blocking_show();
                return Err(std::io::Error::other(error).into());
            }

            app.handle().plugin(tauri_plugin_http::init())?;

            // 부서장 메신저를 같이 켠다
            app.manage(bureau::BureauState(std::sync::Mutex::new(None)));
            bureau::start(app.handle());

            if app.get_webview_window("main").is_none() {
                let window_config = app
                    .config()
                    .app
                    .windows
                    .iter()
                    .find(|config| config.label == "main")
                    .ok_or_else(|| std::io::Error::other("Main window config is missing"))?;
                tauri::WebviewWindowBuilder::from_config(app.handle(), window_config)?.build()?;
            }

            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            #[cfg(any(target_os = "linux", all(debug_assertions, windows)))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let _ = app.deep_link().register_all();
            }

            #[cfg(target_os = "macos")]
            {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_decorations(true);
                }
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                bureau::stop(app_handle);
            }
        });
}
