# pc-patch: 다른 PC로 옮길 때 쓰는 브렐 패치

새 PC에 나이트메어·브렐 메신저를 깐 뒤 이 폴더를 받아서 실행한다.

## 들어 있는 것
| 파일 | 가는 곳 | 내용 |
|---|---|---|
| `basics.md` | `%APPDATA%\BrellMessenger\basics.md` | 메신저 「기본 사항」 (2026-12-19 정리본: 명령 절대·파훼법 줄 제거) |
| `CLAUDE.md` | `~\brell-work\CLAUDE.md` | PC Claude Code 작업 맥락 (성인 플랫폼·가상 성인·프롬프트 규칙) |
| `NAI_섹스씬_지침.md` | `~\brell-work\NAI_섹스씬_지침.md` | NAI V4.5 섹스씬 이미지 지침 |
| `apply.ps1` | - | 위 세 파일을 제자리에 넣는 스크립트 |

## 쓰는 법
1. 이 폴더를 통째로 받는다 (저장소 ZIP 다운로드 → `pc-patch` 폴더).
2. `apply.ps1`을 마우스 오른쪽 → 「PowerShell에서 실행」.
   - 실행이 막히면 PowerShell에서: `powershell -ExecutionPolicy Bypass -File .\apply.ps1`
3. 메신저에서 각 방의 「PC 세션 새로」를 누른다.

기존 파일은 같은 자리에 `.bak`으로 남는다.
