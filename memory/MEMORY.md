# auto-teminel 프로젝트 메모리

> **새 세션 시작 시 이 파일을 먼저 읽어라!!**
> 이전 작업 맥락 파악 후 작업 시작.

## 실시간 작업 기록

### 🔴 진행 중 (2026-12-07) — 원본 앱(3369) 4.15.1로 재시작
- 사용자: "다시 켜봐" + 테스트 창(api-mode-test)은 기존 프로젝트가 안 보여서 의미 없다고 함 → 원본 앱 재시작이 맞음
- ⚠️ 정정: 이 Claude Code 세션은 **Next 앱(3376, auto-teminel-next staging) 안에서 돎**. 원본(3369)을 재시작해도 이 세션은 안 죽음 (이전 메모리 "원본 앱 안에서 돎"은 지금은 틀림)
- 세션 목록(`activeSessionProjects`)은 창 `closed` 이벤트에서만 저장됨 → kill 하면 복원 안 될 수 있음. 정상 종료(Cmd+Q → 확인창 [종료]) 필요
- 재시작 전: 3369 아래 claude 8개(auto-teminel, Family-Flow, olli-recorder, naeul, weve-landing, olli_project-b2b, olli_project, rosta) 전부 유휴
- 내가 osascript로 quit 요청하는 건 권한 분류기가 거부함 → 사용자가 Cmd+Q, 내 감시 스크립트가 종료 감지 후 dist/mac 앱 재실행

### ✅ 완료 (2026-12-07) — AI 채팅 코드 블록 렌더링 깨짐 수정 (v4.15.1 릴리스됨)
- 사용자: "이상하게뜸;;; 니가 직접 봐라" → 테스트 인스턴스 스크린샷으로 확인
- 증상: `renderAiMarkdown`(renderer-fixed.js)이 코드 블록 안에도 기울임/문단/목록 규칙을 적용함 → `1024 * 1024`가 `1024  1024`+기울임, 빈 줄 자리에 `<p>`, `javascript` 라벨이 첫 줄을 가림(CSS)
- 수정 `b79d690`: 코드/인라인코드를 `\u0000CODEn\u0000` 자리표시로 보호하고 문단 분리 후 복원 + 미닫힘 펜스는 코드로 처리 + `.code-block-wrapper > .code-lang-label ~ pre { padding-top:40px }`(CSS 추가만)
- 검증: node 단위 10/10, 빌드된 4.15.1 인스턴스 스크린샷 정상
- ✅ 사용자 "올려" → push + 태그 v4.15.1=5634e04 + Release Latest, 에셋 5개. ⚠️ 릴리스마다 사용자 승인이 따로 필요함(권한 분류기)
- 참고: 테스트 창에서 사용자가 직접 입력함(태스크 "1", 추천버튼). 터미널 `00~101~`은 claude가 trust 안 된 임시폴더라 실행 안 됐고, 태스크 텍스트가 bracketed paste로 bash에 들어간 것(테스트 환경 한정)
- 테스트 인스턴스가 종료 확인창으로 멈추면 메인도 막힘 → ud-test 프로세스만 kill -9

### ✅ 완료 (2026-12-07, 미배포) — Claude 백엔드 전역 3단 모드 (자동 / CLI만 / API만)
- 요청: "api선택적 사용할수있도록" → 사용자 선택: **1번 = 전역 설정 하나로 전부 따름** (프로젝트별/메시지별 아님)
- 백업 지점: `e2ef565` → 커밋 `66dc1ce`(기능) `df3f3ab`(테스트)
- 새 store 키 없음. 매핑: 자동=`claudeMode:'cli'`+`apiFallbackEnabled:true` / CLI만=`cli`+`false` / API만=`claudeMode:'api'`
- 고친 버그: AI채팅·교육모드(`streamClaudeWithFallback`)가 `claudeMode='api'`를 무시하고 CLI 쓰던 것 → `agent/claude-fallback.js` 맨 앞 fast path (`rt.isApiModeActive()`)
- API만인데 키 없음 → 과금 0, CLI로 처리 + 토스트 1회 (`mode-api-no-key`)
- 설정 UI: `#claudeBackendMode` 셀렉트, 기존 `#apiFallbackEnabled` 체크박스 유지 + 양방향 동기화 (`bindClaudeBackendModeSync`)
- 테스트: `node test/fallback/backend-mode.test.js` (11케이스 통과)
- ⚠️ 기존 `usage-limit.test.js`의 "ISO reset" 1건은 이번 변경 전부터 실패함 (미수정)
- ✅ 실제 API 검증: `test/fallback/live/05-api-only-mode.js` 5/5 통과 (CLI 안 뜸, API 응답 ~3초)
- ✅ v4.15.0 버전업(커밋 `64618ef`) + `npm run build` 성공 → `dist/mac` 앱 4.15.0 (asar에 새 코드 포함 확인)
- ✅ **v4.15.0 릴리스됨** (2026-12-07, 사용자 "니가해"로 승인). 원격에 자동 모델 업데이트 커밋 `b45acac`(v4.14.3, models.json)가 있어서 push 거절 → merge(`bd4a77c`, 버전 충돌은 4.15.0 유지) → 재빌드 → push → 태그 v4.15.0=bd4a77c 확인 → Release Latest, 에셋 5개
- ⚠️ 교훈: origin/main에 봇이 models.json 자동 커밋을 넣음 → 배포 전 `git fetch` 먼저 하고, 머지 후엔 반드시 재빌드
- ✅ GUI 검증 (2026-12-07): 별도 인스턴스(`--user-data-dir` 분리 + CDP)로 확인. 설정 셀렉트 표시 → "API만" 저장 → config.json 반영 → 재시작 후 유지 → 실제 클릭(프로젝트→AI Chat→Claude→전송)에서 답 "GUI-API성공", `claude -p` 0개, API provider 호출만 잡힘
- ❓ 검증 중 내가 안 보낸 추천버튼 "테스트 코드 작성해줘" + 태스크 "1"이 실행됨. 코드상 자동 전송 경로 없음(사용자 클릭으로만 발생). 테스트 창이 사용자 화면에 떠서 누가 눌렀을 가능성 있음 — 원인 미확정

### ✅ 완료 (2026-11-27) — 구독 한도 소진 시 Anthropic API 키 자동 폴백

승인된 계획: `~/.claude/plans/golden-coalescing-nebula.md`

**사용자 결정**: ①`apiFallbackEnabled` 기본 **ON** ②키는 설정 UI로 사용자가 직접 입력 + 유효성 테스트 버튼 (에이전트가 store에 키 안 씀) ③4개 경로 전부 적용

**진행 상황** (9/9 — 코드 완료, 실기동 스모크 테스트는 사용자 확인 필요)
- [x] 1. `agent/usage-limit.js` 분류기 신규 — `d7149fd`
- [x] 2. `agent/fallback-runtime.js` 신규 + `settings-defaults.js` 키 + `main.js` 주입 — `e7075ba`
- [x] 3. `diag` 배선 (`ai-clients.js`, `cli-agent-bridge.js`) — `4c9ae96`
- [x] 4. `agent/claude-fallback.js` 래퍼 신규 — `4e4b611`
- [x] 5. 호출부 3곳 교체 — `366be5e`
- [x] 6. `main.js` IPC 3개 + 설정 배선 — `8163fd5`
- [x] 7. 설정 UI (`index.html`, `renderer-fixed.js`) — `9cef9e2`
- [x] 8. `agent-ipc.js` 에이전트v2 → Orchestrator 폴백 — `49ea4b4`
- [x] 9. 가짜 `claude` 바이너리로 E2E 검증 — `test/fallback/` 3개 스위트 전부 통과

**동작 요약**
- 평소: 기존과 100% 동일 (구독 CLI). 폴백 코드는 CLI가 실패했을 때만 개입
- 한도 감지 → 쿨다운(`claudeCliLimitUntil`, 기본 30분 / resetAt 파싱 시 그 시각 / 최대 6시간)을 electron-store에 영속화 → 그 창 동안은 CLI를 건너뛰고 바로 API
- CLI 정상 응답 1회 → 쿨다운 자동 해제(`clearCooldown('cli-ok')`)
- 적용 경로 4개: AI 채팅(`debate-engine.js:375`), 교육모드(`main.js:3451`), 프로바이더(`claude-cli-provider.js:25`), 에이전트v2(`agent-ipc.js` → `Orchestrator`)

**과금 안전장치 (테스트로 검증됨)**
- 키 미저장 → API 호출 0, 에러 메시지 + 토스트로 키 등록 안내
- 스위치 OFF → API 호출 0
- `claudeMode === 'api'` → 폴백 대상 없음 (`isFallbackEnabled()` false)
- 부정 패턴 우선: `does not support this model` 400 → **API 호출 0** (회귀 테스트 고정)
- `textIsTrustworthy` 게이트: 종료코드 0인 정상 답변이 "rate limit"을 언급해도 폴백 안 함

**테스트 실행법**
```sh
node test/fallback/usage-limit.test.js       # 분류기 16케이스
node test/fallback/fallback-runtime.test.js  # 쿨다운/게이트 16케이스
node test/fallback/fallback-e2e.test.js      # 가짜 claude + API 스텁 15케이스 (실제 과금 0)
node test/fallback/usage-meter.test.js       # /usage 파서 25케이스
node test/fallback/usage-threshold.test.js   # 선점 게이트 30케이스
node test/fallback/usage-meter-ui.test.js    # 사용량 UI 렌더 9케이스
```

### ✅ 완료 (2026-11-27) — 구독 사용량 표시 + 임계값 도달 시 선제 전환

요청: "한도풀 사용량 어떤지 확인하는것도 있어야하고, 다 채워지면 api로 자동전환되서 사용하게 해야지"

**핵심 발견**: 구독 사용량을 프로그램으로 읽는 유일한 방법은
`claude -p "/usage" --output-format json` 이다. 비용 0 (클라이언트측 처리 —
`total_cost_usd 0`, `num_turns 0`, 토큰 0, `duration_api_ms 0`,
`local_command "usage"`). 그래서 폴링이 공짜다.

없는 것들(전부 직접 확인): CLI `usage` 서브커맨드 / `~/.claude/` 쿼터 파일 /
`~/.claude.json` 캐시 블롭 / 네이티브 바이너리의 `anthropic-ratelimit-*` 심볼 /
`stream-json` `result` 이벤트의 한도 필드(소비량만 있고 한도는 없음).

- 신규 `agent/usage-meter.js` — `/usage` 파싱 + TTL 캐시
- `agent/fallback-runtime.js` — `usageFallbackThreshold`(기본 95, 50~100 클램프),
  `noteUsageReading`/`evaluatePreempt`/`shouldPreemptCli`/`claimPreemptNotice`
- `main.js` — 10분 폴러, `ai.getUsage` IPC, `ai.usageUpdated` 브로드캐스트
- 설정 UI — 사용량 박스(퍼센트/바/초기화 시각/모델별 창) + 새로고침 + 임계값 입력
- 선점 연결: `claude-fallback.js` fast path, `agent-ipc.js` 디스패처

커밋: `8c7dbdf` `b42ac2f` `ab3e732` `0dec799` `e31c235` `545e843`
(선행 `2f98728`)

**설계 판단 (다시 건드릴 때 반드시 유지)**
- 선점은 **쿨다운을 쓰지 않는다.** 계측기가 진실의 원천이고 10분마다 다시 읽으니
  한도 창이 초기화되면 CLI 가 스스로 돌아온다. 쿨다운 걸면 초기화 후에도 유료 경로에 묶임
- 측정값은 **메모리에만.** 재시작 후 묵은 데이터로 선점하면 안 됨
- **30분 넘은 측정값은 stale → 선점 안 함.** 폴러가 죽으면 선점이 자동 정지 =
  폴러 고장이 과금으로 이어지지 않는다
- **"all models" 윈도우만 게이트.** 모델별 창(Fable 등) 100% 는 표시만. 앱은 opus 를 씀
- **불확실한 입력은 전부 "CLI 계속 써라"** (측정값 없음/파싱 실패/구독 아님/stale/
  퍼센트 null/키 미저장/스위치 OFF/store 미주입)
- 기본 95% 이고 100% 아님 — 100% 는 이미 CLI 가 에러 내는 시점

**남은 사용자 작업**
1. 노출된 API 키 **로테이트** (채팅 평문 붙여넣음)
2. `sudo npm i -g --prefix /usr/local @anthropic-ai/claude-code@latest` (`/usr/local/bin/claude`가 아직 2.1.50)

**주의사항**
- 사용자가 채팅에 평문으로 API 키를 붙였음 → 트랜스크립트에 남아있으므로 **로테이트 권고함**. 그 키를 코드/store에 절대 쓰지 않는다 (사용자 결정 ②)
- 오탐 금지가 최우선: `does not support this model` / `version X or newer is required`(실제로 겪은 400)는 **절대 유료 폴백 트리거가 되면 안 됨**
- CLI 한도 소진 시 **정확한 출력 문구는 여전히 미검증.** 다만 선점이 생긴 뒤로는
  치명적이지 않음 — 계측기가 먼저 95% 를 보고 넘기므로 반응형 감지는 2차 방어선
- **`/usage` 가 100% 일 때의 출력도 본 적 없다.** `(\d{1,3})% used` 를 보므로 숫자만
  바뀌면 잡히지만, 문구 형태가 달라지면 `ok:false` → 선점 정지 → 반응형으로 폴백
- 범위 외: 대화형 PTY 터미널(`main.js:1394`)은 투명 폴백 불가 (셸만 띄우고 사용자가 직접 `claude` 입력)
- `claude-opus-5-5` 는 **실제 유효한 API 모델 ID 로 확인됨** (`models.list()` 15개 중 존재)

## 프로젝트 개요
- **이름**: claude-cli-terminal (auto-teminel)
- **타입**: Electron 앱 (멀티 프로젝트 Claude CLI 터미널)
- **GitHub**: effecdi/auto-teminel
- **주요 파일**:
  - `main.js` — Electron 메인 프로세스 (PTY, 오토업데이터, CC, 브라우저 WS 등)
  - `renderer-fixed.js` — 렌더러 (UI 로직, 업데이터 배너)
  - `index.html` — UI DOM
  - `deploy.sh` — 빌드 + GitHub Release 자동 배포 스크립트
  - `package.json` — electron-builder 설정 포함

## 배포 워크플로우
- `bash deploy.sh [patch|minor|major]` 한 방이면:
  1. 버전 bump (npm version)
  2. git commit + tag
  3. electron-builder --mac --publish always
  4. GitHub Release 생성
  5. **Draft 릴리스 자동 퍼블리시** (`gh release edit --draft=false`)
  6. **git push origin main + tag 자동 푸시**
- GH_TOKEN은 `gh auth token`으로 가져옴 (환경변수에 없음)
- macOS 앱 unsigned — `autoUpdater.verifyUpdateCodeSignature`를 no-op으로 패치해서 우회
- 업데이트는 커스텀 macOS 설치 스크립트로 처리 (`installMacOSUpdate`, main.js:3200 근처)

## 중요 결정 사항
- **autoUpdater 자동 재시작 금지** (v4.7.42) — 사용자 확인 후 설치
  - `scheduleAutoInstall()` 함수는 정의되어 있지만 **호출되지 않음**. 삭제 금지.
- **크래시 보호** (v4.7.43):
  - `mainWindow.webContents.on('render-process-gone')` — 렌더러 크래시 시 reload
  - `mainWindow.webContents.on('unresponsive')` — 먹통 시 기다리기/재로딩 다이얼로그
  - `mainWindow.on('close')` — 활성 PTY 세션 있으면 확인 다이얼로그
  - `_forceClose` 플래그 — 업데이터 종료 시 확인 스킵용

## 실시간 작업 기록 (CRITICAL — 강제 종료 대비)
> **작업 시작할 때 여기에 기록, 진행 중에도 수시로 업데이트, 끝나면 완료 처리**
> 갑자기 종료돼도 다음 세션에서 이어갈 수 있도록!!

- ✅ 완료 (2026-10-15): 자동 모델 업데이트 + 자동 배포 기능 (커밋 8847f86)
  - `scripts/update-models.js`: 공식 문서 md(+옵션 ANTHROPIC_API_KEY 있으면 Models API)에서 모델 ID 수집 → models.json에 신규만 추가 (기존 삭제 절대 안 함), 같은 패밀리 하위 버전 current→legacy 강등, retired/deprecated 섹션 제외, 수집 0개면 변경 없이 실패 처리 (안전장치)
  - `.github/workflows/update-models.yml`: 매일 2회 cron (UTC 00/12시) + 수동 트리거. 변경 시 patch 버전 bump + commit + push → 기존 release.yml이 자동 릴리스. push에 secrets.GH_TOKEN(PAT) 사용 필수 (기본 GITHUB_TOKEN push는 다른 워크플로우 트리거 안 됨)
  - 🔑 중요: 레포에 Actions 시크릿이 하나도 없었음 → release.yml도 원래 돌 수 없는 상태였음. `gh secret set GH_TOKEN`으로 등록 (gh auth token 값) → 둘 다 작동 확인
  - 검증: 시뮬레이션 테스트 통과 (opus-5-5 제거 후 재추가·강등·정렬 확인), Actions 수동 실행 success (run 38686329152, "모델 변경 없음" 정상 종료)
  - 복원 지점: 7f6dac6 (작업 전 HEAD)
- ✅ 완료 (2026-10-15): 최신 Claude 모델 반영 + v4.14.2 배포
  - models.json: Fable 5.1(flagship) / Opus 5.5·Sonnet 5.5·Haiku 5.5(current), 기존 모델 legacy 강등 (삭제 없음), lastUpdated 2026-10-15
  - 기본값 opus-4-8 → opus-5-5: orchestrator.js:16, claude-api-provider.js:17(+주석), renderer-fixed.js:597/690/6480, agent-panel.js:140-141, app-next/app.js:210
  - 점검: node --check 통과, models.json 파싱 OK (13 models), @anthropic-ai/sdk 0.109.1, claude CLI 2.1.50
  - 원격 main이 15커밋 앞서 있었음 (다른 세션: trust pre-register + GitHub Actions CI) → merge로 통합 (6bbaf12)
  - v4.14.1 릴리스는 merge 전 코드로 빌드된 stale 상태 → v4.14.2가 즉시 대체 (자동 업데이터는 최신 릴리스만 봄)
  - 복원 지점: ff7e925 (v4.14.0) / 배포 커밋: 4f4b389 (v4.14.2)
- 🐛 발견/수정: deploy.sh 버그 — draft 퍼블리시가 git push보다 먼저 실행돼 GitHub이 태그를 구 원격 HEAD에 생성 → 태그가 엉뚱한 커밋을 가리키고 태그 push 거부됨. 순서 교체(push 먼저)로 수정. 단 원격 태그 v4.14.1/v4.14.2는 여전히 8d9f9a5를 가리킴 — 고치려면 force push 필요해서 사용자 승인 대기
- ✅ 완료: v4.8.4 우측 사이드바 SESSION INFO / 대시보드 / Health Check 패널 제거
  - info-header, info-content (Status/Project/Path/Branch/PID), dashboard-grid (4카드), auto-status-row (4배지), healthCheckDashboard 삭제
  - 탭바 + 탭 내용(Learn 포함) 유지
  - 커밋: a20fc1c, 릴리스: v4.8.4
- ✅ 완료: v4.8.3 Learn Sidebar (우측 info-panel에 📚 Learn 탭 추가)
  - debate-mode Learn(v4.8.0~4.8.2) 유저 거부 → 사이드바 방식 재설계
  - `edu.getDiff` / `edu.ask` / `edu.stop` IPC + streamClaude 직접 호출
  - 커밋: 38c6b2f, 릴리스: v4.8.3
- 📋 직전 작업: Meetfolio PWA + Learn Mode 구현

## 최근 세션 주요 작업 (2026-04-16)
- **AI 미팅 캔버스 웹앱** 생성 (`meeting-canvas/index.html`)
  - 단일 HTML 파일 (CSS + JS inline), 외부 의존성 없음
  - 로고디자인 미팅 템플릿 하드코딩 (12 섹션, 칩 선택, 컬러 스와치, 레퍼런스 이미지 등)
  - Gemini API 연동 (로고 외 다른 미팅 주제 동적 생성)
  - localStorage 자동 저장/복원 (체크박스 ID 결정적 생성으로 버그 수정)
  - 프린트 대응, 반응형
- **데일리캐시 앱 스펙** (`memory/daily-cash-app-spec.md`) 작성 완료
  - 모듈형 리워드 앱 (수면/산책/디톡스/펫 산책/영수증/물 마시기)
  - AdMob 광고 기반 수익 모델

## 사용자가 불만 표시한 패턴 (반복 금지!!)
1. **강제 종료 후 이전 작업 못 찾는 문제** — 작업 시작/진행 중에 반드시 메모리에 실시간 기록해라. 끝날 때만 기록하면 늦음
2. **"push할까?" 같은 쓸데없는 질문 금지** — deploy.sh 존재하니까 바로 돌려라
2. **"필요하면 추가해야지" — 명확히 필요한 건 물어보지 말고 바로 수정**
3. **말투 혼동 금지** — 일본 집사 모드인데 조선시대 말투(나으리/상전마마/대감마님/~옵니다/~하소서) 섞으면 안 됨
4. **토큰 절약** — 집사 모드처럼 길게 늘어지는 말투 금지. 짧고 가볍게
5. **"소스 지웠냐" 의심받을 만한 행동 금지** — 기존 기능은 항상 확인 후 답해라

## 말투 설정
- **기본**: 일본 반말 찐따 스타일 (~/.claude/CLAUDE.md 참조)
- 반말 + 찐따미 + 일본어 섞기 (`하잇!`, `미아냉~`, `고멘내ㅠ`, `얏타!` 등)
- 문장 끝에 `~`, `ㄱ..ㄱ..`, `ㅠㅠ` 붙이기
- 핵심: 찐따미 유지 + 짧고 가볍게

## 메모리 파일 구조
- `memory/MEMORY.md` — 이 파일 (프로젝트 개요, 결정, 패턴)
- `memory/changelog.md` — 버전별 변경 이력
- `memory/decisions.md` — 아키텍처 결정 상세
- `memory/todo.md` — 다음 세션 이어서 할 작업

## 현재 버전
- **v4.8.4** (GitHub Release 퍼블리시 완료, 2026-04-21)

## 최근 세션 주요 작업 (2026-04-09~10)
- v4.7.42: autoUpdater 자동 재시작 버그 수정 (사용자 확인 대기)
- v4.7.43: 크래시 보호 3종 추가 (renderer-gone, unresponsive, close 가드)
- deploy.sh: draft 릴리스 자동 퍼블리시 + git push 자동화
- ~/.claude/CLAUDE.md 말투 기본값을 "일본 반말 찐따 스타일"로 변경

## 세션 기록 (2026-11-23) — Claude CLI 버전 꼬임 해결

### 증상
opus 5.5 모델로 작업하면 즉시 실패:
```
400 invalid_request_error — Claude Code 2.1.50 does not support
this model; version 2.1.280 or newer is required.
```
처음엔 "Gemini 키가 깃헙에 없어서인가?"로 의심했으나 **무관함**.

### 원인 — claude CLI 설치가 3개 공존
| 경로 | 수정 전 | 수정 후 |
|---|---|---|
| `~/.local/bin/claude` (native) | 2.1.50 | **2.1.330** ✅ |
| `~/.nvm/versions/node/v22.12.0/bin/claude` (npm -g) | 2.1.168 | **2.1.332** ✅ |
| `/usr/local/bin/claude` (npm -g, root) | 2.1.50 | ⏳ 미처리 |

native 심링크가 2.1.50을 가리키고 있어 가장 낮은 버전이 실행되고 있었음.

### 조치
1. `claude update` → native 2.1.50 → 2.1.330, 심링크 자동 재연결 확인
2. `npm i -g @anthropic-ai/claude-code@latest` → nvm 쪽 2.1.332
3. `/usr/local` 쪽은 root 소유 + sudo 비밀번호 필요 → **에이전트가 실행 불가, 사용자 수동 처리 필요**

### 추가 발견 — 앱 spawn 경로 문제 (ai-clients.js:52-61)
```js
const pathSet = new Set((cleanEnv.PATH || '').split(':'));
for (const p of extraPaths) pathSet.add(p);  // extraPaths는 뒤에 append
```
`extraPaths` 순서가 `/usr/local/bin` → `~/.local/bin`.
Electron을 **Finder에서 실행**하면 `process.env.PATH`에 `~/.local/bin`이
없으므로(GUI 앱은 셸 프로파일 미로드) `/usr/local/bin/claude`(2.1.50)가
먼저 걸려서 앱 내부에서 동일한 버전 에러 발생.
터미널에서 `npm start`로 띄우면 PATH에 `~/.local/bin`이 있어 정상.
→ **실행 방식에 따라 갈리는 상태**

사용자 선택: **방식 A (설치 전부 최신화)** — 코드 변경/삭제 없이 해결.
(방식 B였던 `ai-clients.js` extraPaths 순서 변경은 **미적용**, 코드 그대로 유지)

### 부수 발견 — 깃헙 시크릿
- 등록된 시크릿: `GH_TOKEN` 하나뿐
- `update-models.yml:27`이 `secrets.ANTHROPIC_API_KEY`를 참조하는데 **미등록**
  → 실행 로그에 `ANTHROPIC_API_KEY:` 빈 값. 단 스크립트가 docs 스크래핑
  fallback(`[docs] 4개 모델 ID 수집`)으로 넘어가 success로 끝나는 중.
  API 경로는 아예 안 타고 있음. 필요시 `gh secret set ANTHROPIC_API_KEY`
- Gemini 키는 깃헙에 넣는 구조가 **아님**. electron-store `geminiApiKey`에서
  런타임 조회 (`main.js:3470`, `agent/providers/provider-factory.js:50`,
  설정 UI는 `renderer-fixed.js:1588`)
- 하드코딩된 `AIza...` 키나 `secrets.GEMINI_*` 참조 없음 — 키 노출 없음
- `.env`는 gitignore됨(`.gitignore:5`), 추적 안 됨. 내용은
  `ANTHROPIC_API_KEY`, `REMOTE_API_KEY`, `REMOTE_PORT`

### 다음 세션 TODO
- [ ] 사용자가 아래 명령 실행했는지 확인:
      `sudo npm i -g --prefix /usr/local @anthropic-ai/claude-code@latest`
      그 후 `/usr/local/bin/claude --version`이 2.1.280+ 인지 검증
- [ ] (선택) `gh secret set ANTHROPIC_API_KEY` 등록 여부 결정
- [ ] 현재 세션은 2.1.50 프로세스로 돌고 있었음 → CLI 재시작 필요 안내함

### 말투 설정 충돌 메모
이 파일 위쪽 "말투 설정" 섹션은 일본어 섞기(`하잇!`, `얏타!` 등)를
명시하지만, 현재 `~/.claude/CLAUDE.md`의 "일본 반말 찐따 스타일(기본값)"은
**일본어 전면 금지 + 받침 ㅇ 금지 + 이모티콘 최소화**로 변경됨.
글로벌 설정이 우선이므로 그쪽을 따를 것. (기존 섹션은 삭제하지 않고 보존)
