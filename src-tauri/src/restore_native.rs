//! 이미지에서 복원: 저장 폴더에 남은 이미지의 PNG 글자 청크(nais2-params, Comment)와
//! 폴더 구조를 읽어서 돌려준다. 읽기만 한다. 파일과 폴더는 건드리지 않는다.

use serde::Serialize;
use std::fs;
use std::io::Read;
use std::path::Path;
use std::time::UNIX_EPOCH;

const IMAGE_EXTENSIONS: [&str; 4] = ["png", "webp", "jpg", "jpeg"];
const HEAD_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RestoreFile {
    pub path: String,
    pub name: String,
    pub modified_ms: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct RestoreMeta {
    /// 메타데이터를 읽은 파일 이름
    pub file_name: String,
    pub modified_ms: u64,
    /// nais2-params 청크 그대로 (base64)
    pub params: Option<String>,
    /// NovelAI Comment 청크 (JSON 글자)
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RestoreScene {
    pub name: String,
    pub path: String,
    pub files: Vec<RestoreFile>,
    /// 가장 최근 PNG에서 읽은 메타데이터 (읽을 수 있는 것이 없으면 None)
    pub meta: Option<RestoreMeta>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RestorePreset {
    /// 씬 폴더 바로 아래의 폴더 이름
    pub folder: String,
    /// 그 아래 한 단계 더 들어간 묶음이면 그 폴더 이름 (예약대형/<캐릭터>)
    pub group: Option<String>,
    pub scenes: Vec<RestoreScene>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct RestoreScan {
    pub root: String,
    pub scene_root: Option<String>,
    pub presets: Vec<RestorePreset>,
    /// 씬 폴더를 찾지 못해 건너뛴 폴더 이름
    pub skipped: Vec<String>,
    /// 저장 폴더 바로 아래 이미지(메인 모드)에서 읽은 메타데이터, 최신 먼저
    pub main: Vec<RestoreMeta>,
    pub main_count: usize,
}

fn is_image_name(name: &str) -> bool {
    match name.rsplit_once('.') {
        Some((stem, extension)) => {
            !stem.is_empty()
                && IMAGE_EXTENSIONS
                    .iter()
                    .any(|known| known.eq_ignore_ascii_case(extension))
        }
        None => false,
    }
}

fn modified_ms(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

/// 파일 이름 안의 13자리 숫자(만든 시각). 없으면 수정 시각.
fn file_time(name: &str, fallback: u64) -> u64 {
    let bytes = name.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index].is_ascii_digit() {
            let start = index;
            while index < bytes.len() && bytes[index].is_ascii_digit() {
                index += 1;
            }
            if index - start == 13 {
                if let Ok(value) = name[start..index].parse::<u64>() {
                    if value > 978_307_200_000 && value < 4_102_444_800_000 {
                        return value;
                    }
                }
            }
        } else {
            index += 1;
        }
    }
    fallback
}

fn image_files(folder: &Path) -> Vec<RestoreFile> {
    let Ok(entries) = fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut files: Vec<RestoreFile> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if !path.is_file() || !is_image_name(&name) {
                return None;
            }
            Some(RestoreFile {
                modified_ms: modified_ms(&path),
                path: path.to_string_lossy().to_string(),
                name,
            })
        })
        .collect();
    // 최신 먼저
    files.sort_by(|a, b| {
        file_time(&b.name, b.modified_ms).cmp(&file_time(&a.name, a.modified_ms))
    });
    files
}

fn subfolders(folder: &Path) -> Vec<(String, std::path::PathBuf)> {
    let Ok(entries) = fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut folders: Vec<(String, std::path::PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !path.is_dir() {
                return None;
            }
            Some((entry.file_name().to_string_lossy().to_string(), path))
        })
        .collect();
    folders.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));
    folders
}

/// PNG의 IDAT 앞 tEXt 청크에서 nais2-params와 Comment를 꺼낸다.
pub fn parse_png_text(bytes: &[u8]) -> (Option<String>, Option<String>, bool) {
    const SIGNATURE: [u8; 8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if bytes.len() < 8 || bytes[..8] != SIGNATURE {
        return (None, None, true);
    }
    let mut params = None;
    let mut comment = None;
    let mut position = 8;
    while position + 8 <= bytes.len() {
        let length = u32::from_be_bytes([
            bytes[position],
            bytes[position + 1],
            bytes[position + 2],
            bytes[position + 3],
        ]) as usize;
        let kind = &bytes[position + 4..position + 8];
        if kind == b"IDAT" || kind == b"IEND" {
            return (params, comment, true);
        }
        let start = position + 8;
        let Some(end) = start.checked_add(length) else {
            return (params, comment, true);
        };
        if end > bytes.len() {
            // 읽은 범위를 넘는 청크: 더 읽어야 한다.
            return (params, comment, false);
        }
        if kind == b"tEXt" {
            if let Some(zero) = bytes[start..end].iter().position(|byte| *byte == 0) {
                let key = &bytes[start..start + zero];
                let value = &bytes[start + zero + 1..end];
                if key == b"nais2-params" {
                    params = Some(String::from_utf8_lossy(value).to_string());
                } else if key == b"Comment" {
                    comment = Some(String::from_utf8_lossy(value).to_string());
                }
            }
        }
        position = end + 4;
    }
    (params, comment, false)
}

fn read_meta(file: &RestoreFile) -> Option<RestoreMeta> {
    if !file.name.to_lowercase().ends_with(".png") {
        return None;
    }
    let mut handle = fs::File::open(&file.path).ok()?;
    let mut head = vec![0u8; HEAD_BYTES];
    let mut filled = 0;
    while filled < head.len() {
        match handle.read(&mut head[filled..]) {
            Ok(0) => break,
            Ok(count) => filled += count,
            Err(_) => return None,
        }
    }
    head.truncate(filled);
    let (mut params, mut comment, complete) = parse_png_text(&head);
    if !complete && filled == HEAD_BYTES {
        let all = fs::read(&file.path).ok()?;
        let parsed = parse_png_text(&all);
        params = parsed.0;
        comment = parsed.1;
    }
    if params.is_none() && comment.is_none() {
        return None;
    }
    Some(RestoreMeta {
        file_name: file.name.clone(),
        modified_ms: file.modified_ms,
        params,
        comment,
    })
}

fn build_scene(name: &str, folder: &Path) -> Option<RestoreScene> {
    let files = image_files(folder);
    if files.is_empty() {
        return None;
    }
    let meta = files.iter().find_map(|file| {
        read_meta(file).filter(|meta| meta.comment.is_some())
    });
    Some(RestoreScene {
        name: name.to_string(),
        path: folder.to_string_lossy().to_string(),
        files,
        meta,
    })
}

pub fn scan(root: &str) -> RestoreScan {
    let root_path = Path::new(root);
    let mut result = RestoreScan {
        root: root.to_string(),
        ..RestoreScan::default()
    };

    for scene_dir in ["Nightmare_Scene", "NAIS_Scene"] {
        let scene_root = root_path.join(scene_dir);
        if !scene_root.is_dir() {
            continue;
        }
        if result.scene_root.is_none() {
            result.scene_root = Some(scene_root.to_string_lossy().to_string());
        }
        for (folder_name, folder_path) in subfolders(&scene_root) {
            let mut direct = Vec::new();
            let mut found_nested = false;
            for (child_name, child_path) in subfolders(&folder_path) {
                if let Some(scene) = build_scene(&child_name, &child_path) {
                    direct.push(scene);
                    continue;
                }
                let nested: Vec<RestoreScene> = subfolders(&child_path)
                    .iter()
                    .filter_map(|(name, path)| build_scene(name, path))
                    .collect();
                if !nested.is_empty() {
                    found_nested = true;
                    result.presets.push(RestorePreset {
                        folder: folder_name.clone(),
                        group: Some(child_name),
                        scenes: nested,
                    });
                }
            }
            if !direct.is_empty() {
                result.presets.push(RestorePreset {
                    folder: folder_name.clone(),
                    group: None,
                    scenes: direct,
                });
            } else if !found_nested {
                result.skipped.push(folder_name);
            }
        }
    }

    let main_files = image_files(root_path);
    result.main_count = main_files.len();
    let mut kept_comment = false;
    for file in &main_files {
        let Some(mut meta) = read_meta(file) else {
            continue;
        };
        if meta.params.is_none() {
            continue;
        }
        // Comment는 가장 최근 것 하나만 보낸다 (기본 설정 복원용). 나머지는 캐릭터만 읽으면 된다.
        if kept_comment {
            meta.comment = None;
        } else if meta.comment.is_some() {
            kept_comment = true;
        }
        result.main.push(meta);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chunk(kind: &[u8], body: &[u8]) -> Vec<u8> {
        let mut out = (body.len() as u32).to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(body);
        out.extend_from_slice(&[0, 0, 0, 0]);
        out
    }

    fn png(with_idat: bool) -> Vec<u8> {
        let mut bytes = vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
        bytes.extend(chunk(b"IHDR", &[0; 13]));
        bytes.extend(chunk(b"tEXt", b"nais2-params\0QUJD"));
        bytes.extend(chunk(b"tEXt", b"Comment\0{\"a\":1}"));
        if with_idat {
            bytes.extend(chunk(b"IDAT", &[1, 2, 3]));
        }
        bytes
    }

    #[test]
    fn restore_native_reads_text_chunks_before_idat() {
        let (params, comment, complete) = parse_png_text(&png(true));
        assert_eq!(params.as_deref(), Some("QUJD"));
        assert_eq!(comment.as_deref(), Some("{\"a\":1}"));
        assert!(complete);
        assert_eq!(parse_png_text(b"not a png").2, true);
        assert_eq!(parse_png_text(b"not a png").0, None);
    }

    #[test]
    fn restore_native_reports_cut_chunks() {
        let bytes = png(false);
        let (_, _, complete) = parse_png_text(&bytes[..bytes.len() - 6]);
        assert!(!complete);
    }

    #[test]
    fn restore_native_scans_presets_scenes_and_nested_groups() {
        let root = std::env::temp_dir().join(format!("nightmare-restore-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let scene = root.join("Nightmare_Scene");
        fs::create_dir_all(scene.join("작품").join("1 기본")).unwrap();
        fs::create_dir_all(scene.join("예약대형").join("캐릭").join("2 웃음")).unwrap();
        fs::create_dir_all(scene.join("빈폴더")).unwrap();
        fs::write(scene.join("작품").join("1 기본").join("Nightmare_SCENE_1798253543371.png"), png(true)).unwrap();
        fs::write(scene.join("작품").join("1 기본").join("Nightmare_SCENE_1798253543999.png"), png(true)).unwrap();
        fs::write(scene.join("예약대형").join("캐릭").join("2 웃음").join("a.png"), png(true)).unwrap();
        fs::write(root.join("Nightmare_1798256322017.png"), png(true)).unwrap();

        let result = scan(&root.to_string_lossy());
        assert_eq!(result.presets.len(), 2);
        let plain = result.presets.iter().find(|preset| preset.folder == "작품").unwrap();
        assert_eq!(plain.group, None);
        assert_eq!(plain.scenes[0].files.len(), 2);
        assert_eq!(plain.scenes[0].files[0].name, "Nightmare_SCENE_1798253543999.png");
        assert_eq!(plain.scenes[0].meta.as_ref().unwrap().params.as_deref(), Some("QUJD"));
        let nested = result.presets.iter().find(|preset| preset.folder == "예약대형").unwrap();
        assert_eq!(nested.group.as_deref(), Some("캐릭"));
        assert_eq!(result.skipped, vec!["빈폴더".to_string()]);
        assert_eq!(result.main_count, 1);
        assert_eq!(result.main.len(), 1);
        fs::remove_dir_all(&root).unwrap();
    }
}
