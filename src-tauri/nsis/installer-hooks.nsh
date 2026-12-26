!macro NSIS_HOOK_PREINSTALL
  ; Kill any running tagger-server.exe processes before installation
  ; Use /T to kill child processes as well
  nsExec::ExecToLog 'taskkill /F /T /IM tagger-server.exe'
  ; Wait a moment for processes to fully terminate
  Sleep 500
  ; Also kill the main app if running (to ensure clean install/update)
  nsExec::ExecToLog 'taskkill /F /T /IM NAIS2.exe'
  nsExec::ExecToLog 'taskkill /F /T /IM Nightmare5.exe'
  ; Wait for file handles to be released
  Sleep 1500
  
  ; Disable reboot flag - prevent Windows from requesting restart
  SetRebootFlag false
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; 예전 실행 파일 이름(nais2.exe)을 지운다. 지금 실행 파일은 Nightmare5.exe 이다.
  Delete "$INSTDIR\nais2.exe"
  ; After installation, ensure no reboot is triggered
  SetRebootFlag false
!macroend
