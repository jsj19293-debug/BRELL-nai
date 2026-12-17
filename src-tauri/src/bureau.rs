// 부서장 메신저: 나이트메어와 함께 켜지고 함께 꺼진다. 설치 파일에 들어 있는 BrellMessenger.exe를
// --embedded로 띄우면 메신저 창은 따로 뜨지 않고, 나이트메어 왼쪽 「부서장」 칸이 그 화면을 보여 준다.
use std::process::{Child, Command};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

pub struct BureauState(pub Mutex<Option<Child>>);

pub fn start(app: &AppHandle) {
    let Ok(dir) = app.path().resource_dir() else { return };
    let mut exe = dir.join("resources").join("BrellMessenger.exe");
    // 메신저만 따로 받은 새 판(%APPDATA%\BrellMessenger\update)이 설치된 것보다 새것이면 그걸 띄운다
    // → 메신저만 고쳐 넣은 것이 나이트메어를 다시 켜도 옛 판으로 돌아가지 않는다
    if let Ok(ad) = std::env::var("APPDATA") {
        let up = std::path::PathBuf::from(ad).join("BrellMessenger").join("update").join("BrellMessenger.exe");
        let mt = |p: &std::path::Path| std::fs::metadata(p).and_then(|m| m.modified()).ok();
        if let Some(u) = mt(&up) {
            if mt(&exe).map_or(true, |b| u > b) {
                exe = up;
            }
        }
    }
    if !exe.exists() {
        return;
    }
    // 따로 깔려 있던 옛 메신저가 떠 있으면 끈다 (같은 포트를 잡고 있어서 새 메신저가 못 켜진다)
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill").args(["/F", "/IM", "BrellMessenger.exe"]).creation_flags(0x0800_0000).status();
        std::thread::sleep(std::time::Duration::from_millis(800));
    }
    let mut cmd = Command::new(exe);
    cmd.arg("--embedded");
    // 알림 모아보기 「플랫폼 연결」과 같은 로그인 프로필을 쓴다 → 로그인은 한 곳에서 한 번
    if let Ok(d) = app.path().app_data_dir() {
        cmd.env("BUREAU_CHROME_PROFILE", d.join("moa-login").join("browser-profile"));
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    if let Ok(child) = cmd.spawn() {
        if let Some(state) = app.try_state::<BureauState>() {
            *state.0.lock().unwrap() = Some(child);
        }
    }
}

pub fn stop(app: &AppHandle) {
    if let Some(state) = app.try_state::<BureauState>() {
        if let Some(mut child) = state.0.lock().unwrap().take() {
            let _ = child.kill();
        }
    }
}

// ── 디버깅 포트(9222): 부서장이 나이트메어를 다룰 때 쓰는 연결.
// 「부서장」 칸의 「디버깅 포트」 버튼 한 번으로 켜고, 켠 상태는 기억해서 다음에 켤 때도 그대로 열린다.
// 켠 상태는 %APPDATA%\BrellMessenger\nightmare-debug.on 파일로 기억한다.
fn debug_on_flag() -> Option<std::path::PathBuf> {
    std::env::var_os("APPDATA").map(|a| std::path::PathBuf::from(a).join("BrellMessenger").join("nightmare-debug.on"))
}

const DEBUG_ARGS: &str = "--remote-debugging-port=9222 --remote-allow-origins=*";

/// 웹뷰가 만들어지기 전에 불러야 한다
pub fn apply_debug_env() {
    let on = debug_on_flag().map(|p| p.exists()).unwrap_or(false);
    if !on {
        return;
    }
    let cur = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default();
    if !cur.contains("--remote-debugging-port") {
        let v = if cur.trim().is_empty() { DEBUG_ARGS.to_string() } else { format!("{cur} {DEBUG_ARGS}") };
        std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", v);
    }
}

#[tauri::command]
pub fn bureau_debug_status() -> bool {
    std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").map(|v| v.contains("--remote-debugging-port")).unwrap_or(false)
}

/// 켜고 끄기를 기억하고 나이트메어를 다시 켠다 (포트는 앱을 켤 때만 정해진다)
#[tauri::command]
pub fn bureau_set_debug(app: AppHandle, on: bool) -> Result<(), String> {
    let p = debug_on_flag().ok_or("APPDATA를 못 찾았어요")?;
    if on {
        if let Some(d) = p.parent() {
            std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
        }
        std::fs::write(&p, b"on").map_err(|e| e.to_string())?;
    } else {
        let _ = std::fs::remove_file(&p);
    }
    stop(&app);
    app.restart();
}

/// 부서장을 따로 창으로 연다. 이미 열려 있으면 그 창을 앞으로 꺼낸다.
/// (창 만들기는 Windows에서 async 명령으로 해야 멈추지 않는다)
#[tauri::command]
pub async fn bureau_popout(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("bureau") {
        let _ = w.unminimize();
        let _ = w.show();
        w.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    let url = "http://127.0.0.1:47321/"
        .parse()
        .map_err(|_| "주소 오류".to_string())?;
    tauri::WebviewWindowBuilder::new(&app, "bureau", tauri::WebviewUrl::External(url))
        .title("부서장 메신저")
        .inner_size(1200.0, 820.0)
        .disable_drag_drop_handler() // 파일을 끌어다 놓으면 창이 가로채지 않고 메신저 화면이 받는다
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}
