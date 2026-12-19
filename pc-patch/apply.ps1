# 브렐 PC 패치: 새 PC에서 한 번 실행한다.
# 하는 일
#  1) 메신저 기본사항 원본(%APPDATA%\BrellMessenger\basics.md)을 이 폴더의 basics.md로 바꾼다
#  2) ~/brell-work 에 CLAUDE.md 와 NAI_섹스씬_지침.md 를 넣는다
# 기존 파일은 같은 자리에 .bak 으로 남긴다.
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Put($src, $dst) {
  $dir = Split-Path -Parent $dst
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  if (Test-Path $dst) { Copy-Item $dst "$dst.bak" -Force }
  $text = [System.IO.File]::ReadAllText((Join-Path $here $src), $utf8)
  [System.IO.File]::WriteAllText($dst, $text, $utf8)
  Write-Host "OK  $dst"
}

Put 'basics.md'            (Join-Path $env:APPDATA 'BrellMessenger\basics.md')
Put 'CLAUDE.md'            (Join-Path $HOME 'brell-work\CLAUDE.md')
Put 'NAI_섹스씬_지침.md'    (Join-Path $HOME 'brell-work\NAI_섹스씬_지침.md')

Write-Host ''
Write-Host '끝. 메신저에서 각 방의 「PC 세션 새로」를 눌러야 새 내용이 들어갑니다.'
