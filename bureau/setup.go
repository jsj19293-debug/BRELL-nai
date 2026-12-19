package main

import (
	"bufio"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"os/exec"
	"strings"
	"unicode/utf16"
)

const speedRules = `<!-- brell-messenger:start -->
# 브렐 부서장 메신저 (속도 규칙)

메시지가 「[브렐 부서장 메신저 · 이 세션의 고정 설정]」으로 시작하거나 「[메신저 규칙 갱신」이 붙어 있으면 아래를 따른다.

- 인사·잡담·짧은 질문·진행 상황 묻기처럼 가벼운 대화는 파일을 열지 말고 바로 답한다. 이미 읽혀 있는 내용(작업 폴더의 CLAUDE.md와 거기서 불러온 파일)으로 답할 수 있으면 파일을 다시 열지 않는다.
- 메시지에 적힌 「일하기 전에 읽을 파일」은 실제 작업(쓰기·고치기·검수·이식·프롬프트 작성 등)을 시켰을 때만 읽는다. 같은 대화에서 이미 읽었으면 다시 읽지 않는다.
<!-- brell-messenger:end -->
`

// 「연결 점검」: 고정된 스크립트만 돈다(요청에서 명령을 받지 않는다).
const setupPS = `$ErrorActionPreference='Continue'; $ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
function S($n,$st,$d){ [Console]::Out.WriteLine("STEP` + "`t" + `"+$n+"` + "`t" + `"+$st+"` + "`t" + `"+$d); [Console]::Out.Flush() }
$bin=Join-Path $env:USERPROFILE '.local\bin\claude.exe'
if(-not (Test-Path $bin)){
  S 'install' 'run' 'Claude Code가 없어서 설치하는 중이에요 (1~2분)'
  try { [Net.ServicePointManager]::SecurityProtocol='Tls12'; $s=Invoke-RestMethod https://claude.ai/install.ps1; Invoke-Expression $s *> $null } catch {}
  if(Test-Path $bin){ S 'install' 'ok' ('Claude Code 설치함: '+((& $bin --version 2>&1|Out-String).Trim())) } else { S 'install' 'fail' 'Claude Code 설치에 실패했어요. 인터넷 연결을 확인해 주세요.'; exit }
} else {
  S 'install' 'run' 'Claude Code 최신 버전 확인 중'
  $null = (& $bin update 2>&1 | Out-String)
  S 'install' 'ok' ('Claude Code 최신: '+((& $bin --version 2>&1|Out-String).Trim()))
}
$wa=Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps'
New-Item -ItemType Directory -Force $wa | Out-Null
[IO.File]::WriteAllText((Join-Path $wa 'claude.cmd'), ('@"'+$bin+'" --model opus --effort high %*'+"` + "`r`n" + `"), [Text.Encoding]::Default)
S 'shim' 'ok' 'claude 명령 → Opus 5.5 · 높음'
$cd=Join-Path $env:USERPROFILE '.claude'; New-Item -ItemType Directory -Force $cd | Out-Null
$p=Join-Path $cd 'CLAUDE.md'
$md=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__MD__'))
$cur=''; if(Test-Path $p){ $cur=[IO.File]::ReadAllText($p,[Text.Encoding]::UTF8) }
$a=$cur.IndexOf('<!-- brell-messenger:start -->'); $b=$cur.IndexOf('<!-- brell-messenger:end -->')
if($a -ge 0 -and $b -gt $a){ $new=$cur.Substring(0,$a)+$md.TrimEnd()+$cur.Substring($b+'<!-- brell-messenger:end -->'.Length) }
elseif($cur -match '브렐 부서장 메신저 \(속도 규칙\)'){ $new=$md }
elseif($cur.Trim().Length -gt 0){ $new=$cur.TrimEnd()+"` + "`r`n`r`n" + `"+$md }
else { $new=$md }
[IO.File]::WriteAllText($p,$new,(New-Object Text.UTF8Encoding($false)))
S 'rules' 'ok' '가벼운 대화는 바로 답하는 규칙 최신'
S 'login' 'run' '로그인 확인 중'
$o=(& $bin -p --model haiku 'ok 두 글자만 답해' 2>&1 | Out-String)
if($o -match 'Not logged in|/login|Invalid API key|authentication'){
  Start-Process powershell -ArgumentList '-NoExit','-Command',("& '"+$bin+"'")
  S 'login' 'need' '로그인이 필요해요. 방금 열린 파란 창에서 로그인해 주세요 (엔터로 넘기다가 Claude 계정 → 브라우저에서 승인). 끝나면 연결 점검을 한 번 더 눌러 주세요.'
} elseif($o.Trim().Length -gt 0){ S 'login' 'ok' '로그인됨 · 답장 확인' } else { S 'login' 'fail' ('확인 실패: '+$o.Trim()) }
$app=$false
foreach($k in 'HKCU:\Software\Classes\claude','Registry::HKEY_CLASSES_ROOT\claude'){ if(Test-Path $k){ $app=$true } }
if(-not $app){ foreach($d in (Join-Path $env:LOCALAPPDATA 'AnthropicClaude'),(Join-Path $env:LOCALAPPDATA 'Programs\Claude')){ if(Test-Path $d){ $app=$true } } }
if($app){ S 'app' 'ok' 'Claude 앱 있음 · 「Claude 앱」으로 보내기 연결됨' } else { S 'app' 'none' 'Claude 앱이 없어요. 「Claude 앱」 대신 PC Claude Code로 받아요.' }
S 'done' 'ok' '연결 점검 끝'
`

func encPS(s string) string {
	u := utf16.Encode([]rune(s))
	b := make([]byte, len(u)*2)
	for i, c := range u {
		b[i*2] = byte(c)
		b[i*2+1] = byte(c >> 8)
	}
	return base64.StdEncoding.EncodeToString(b)
}

func handleSetup(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "POST", 405)
		return
	}
	script := strings.Replace(setupPS, "__MD__", base64.StdEncoding.EncodeToString([]byte(speedRules)), 1)
	cmd := exec.Command("powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encPS(script))
	hide(cmd)
	out, err := cmd.StdoutPipe()
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	cmd.Stderr = nil
	mu.Lock()
	running++
	mu.Unlock()
	defer func() { mu.Lock(); running--; mu.Unlock() }()
	if err := cmd.Start(); err != nil {
		http.Error(w, "PowerShell을 실행하지 못했어요: "+err.Error(), 500)
		return
	}
	w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
	fl, _ := w.(http.Flusher)
	sc := bufio.NewScanner(out)
	for sc.Scan() {
		line := strings.TrimRight(sc.Text(), "\r")
		if !strings.HasPrefix(line, "STEP\t") {
			continue
		}
		p := strings.SplitN(line, "\t", 4)
		if len(p) < 4 {
			continue
		}
		b, _ := json.Marshal(map[string]string{"step": p[1], "st": p[2], "msg": p[3]})
		w.Write(b)
		w.Write([]byte("\n"))
		if fl != nil {
			fl.Flush()
		}
	}
	cmd.Wait()
	// 컴퓨터를 바꿔도 이 버튼 하나로 GPT(Codex)까지 같이 깔고 로그인을 확인한다
	setupCodex(func(step, st, msg string) {
		b, _ := json.Marshal(map[string]string{"step": step, "st": st, "msg": msg})
		w.Write(append(b, '\n'))
		if fl != nil {
			fl.Flush()
		}
	})
}

func claudeFound() bool {
	if _, err := exec.LookPath("claude"); err == nil {
		return true
	}
	return claudeCmd("") != "claude"
}
