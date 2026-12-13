// 부서장 메신저: 나이트메어와 함께 켜지고 함께 꺼진다. 설치 파일에 들어 있는 BrellMessenger.exe를
// --embedded로 띄우면 메신저 창은 따로 뜨지 않고, 나이트메어 왼쪽 「부서장」 칸이 그 화면을 보여 준다.
use std::process::{Child, Command};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

pub struct BureauState(pub Mutex<Option<Child>>);

pub fn start(app: &AppHandle) {
    let Ok(dir) = app.path().resource_dir() else { return };
    let exe = dir.join("resources").join("BrellMessenger.exe");
    if !exe.exists() {
        return;
    }
    let mut cmd = Command::new(exe);
    cmd.arg("--embedded");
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
