# Changelog

## (미배포, 2026-11-27) 구독 사용량 표시 + 임계값 도달 시 선제 전환

요청: "한도풀 사용량 어떤지 확인하는것도 있어야하고, 다 채워지면 api로
자동전환되서 사용하게 해야지"

기존 폴백은 **반응형**이었다 — CLI 가 한도 에러를 뱉고 나서야 전환. 이번에
**선제형**을 추가했다: 사용량을 미리 읽어서 임계값에 닿으면 CLI 를 아예
실행하지 않고 API 로 보낸다.

### 선결 조건 조사 — 구독 사용량을 프로그램으로 읽을 수 있나

추측으로 만들면 안 되니까 실제로 다 파봤다. **없는 것들**:
- CLI 에 `usage` 서브커맨드 없음 (`claude --help` 전수 확인)
- `~/.claude/`, `~/.claude/state/` 에 쿼터 관련 파일 없음
- `~/.claude.json` 의 캐시 블롭 전부 무관 — `clientDataCache`(모델 플래그),
  `passesEligibilityCache`(추천 패스), `cachedExtraUsageDisabledReason`
  (`"out_of_credits"` 인데 이건 추가사용량 구매에 관한 것, 구독 창과 무관)
- 네이티브 바이너리(397MB) `strings` 에 `anthropic-ratelimit-*`,
  `/api/oauth/*`, `unified_*`, `five_hour`, `seven_day`, `rate_limit_*` 전부 없음
- `stream-json` 의 `result` 이벤트는 `total_cost_usd` + 토큰 수만 줌 →
  **소비량(분자)만 알고 한도(분모)는 모름**

**유일하게 작동한 것**: `claude -p "/usage" --output-format json`
```
Current week (all models): 43% used · resets Dec 3 at 2:59pm (Asia/Seoul)
Current week (Fable): 3% used · resets Dec 3 at 2:59pm (Asia/Seoul)
```
비용 0으로 확인됨: `total_cost_usd: 0`, `num_turns: 0`, 토큰 전부 0,
`duration_api_ms: 0`, `local_command: "usage"` → 클라이언트측 처리.
그래서 타이머로 폴링해도 공짜다.

### 추가/수정
- **신규 `agent/usage-meter.js`** — `/usage` 를 돌려서 파싱. TTL 캐시 +
  동시호출 dedupe. 레포 의존성 0
- **`agent/fallback-runtime.js`** — `usageFallbackThreshold`(기본 95, 50~100
  클램프), `noteUsageReading()`, `evaluatePreempt()`, `shouldPreemptCli()`,
  `claimPreemptNotice()` 추가. `state()` 에 `usage`/`preempt` 노출
- **`agent/claude-fallback.js`** — 쿨다운 fast path 옆에 선점 fast path 추가.
  `goApi` 에 `opts.detail` 추가
- **`agent/agent-ipc.js`** — 에이전트v2 디스패처에 선점 분기 추가
- **`main.js`** — 10분 간격 폴러(`startUsagePoller`/`pollUsageOnce`),
  `ai.getUsage` IPC, `ai.usageUpdated` 브로드캐스트, 임계값 설정 배선
- **`index.html` / `renderer-fixed.js`** — 설정에 사용량 박스(퍼센트/바/초기화
  시각/모델별 창) + 새로고침 버튼 + 임계값 입력
- **`agent/settings-defaults.js`** — `usageFallbackThreshold: 95`

### 설계 판단
- **기본 95%, 100% 아님.** 100% 는 이미 CLI 가 에러를 내는 시점이고 그건 기존
  반응형 경로가 처리한다. 미리 넘기는 게 선점의 요점
- **선점은 쿨다운을 쓰지 않는다.** 계측기가 진실의 원천이고 타이머로 다시
  읽으므로 한도 창이 초기화되면 CLI 가 스스로 돌아온다. 쿨다운을 걸면 오히려
  초기화 후에도 유료 경로에 묶인다
- **측정값은 메모리에만.** 재시작 후 몇 시간 전 데이터로 선점하면 안 됨
- **30분 넘은 측정값은 stale → 선점 안 함.** 폴러가 죽으면 선점이 자동으로
  멈춘다. 폴러 고장이 과금으로 이어지지 않는 구조
- **"all models" 윈도우만 게이트.** 모델별 윈도우(Fable 등)가 100% 여도 다른
  모델 작업을 선점하면 안 된다 (앱은 opus 를 쓴다). 표시는 하되 판단엔 안 씀
- **불확실한 입력은 전부 "CLI 계속 써라".** 측정값 없음 / 파싱 실패 /
  구독 아님 / stale / 퍼센트 null / 키 미저장 / 스위치 OFF / store 미주입.
  측정 실패가 100% 로 둔갑해 유료 경로를 타는 일이 없게 테스트로 고정
- **UI 도 거짓말 금지.** 측정 실패를 숫자로 표시하지 않는다. 게이트가
  "CLI 계속 써라"로 해석하는데 UI 가 다르게 보이면 안 되기 때문

### 부수 효과
반응형 한도 감지(`usage-limit.js`)의 미검증 문구 문제가 **치명적이지 않게
됐다.** 계측기가 먼저 95% 를 보고 넘기므로 한도 에러 문구를 만나는 게 비정상
경로가 된다. 반응형은 2차 방어선.

### 테스트
| 스위트 | 내용 |
|---|---|
| `usage-meter.test.js` | 25케이스. 실제 출력 그대로를 픽스처로 박아둠 — 상류 문구가 바뀌면 이게 알려준다 |
| `usage-threshold.test.js` | 30케이스. 돈 나가는 게이트라 "불확실 → 선점 안 함"을 전부 고정 |
| `usage-meter-ui.test.js` | 9케이스. `renderUsageMeter` 를 원본에서 떼어내 가짜 DOM 으로. XSS 이스케이프 포함 |
| `fallback-e2e.test.js` | 5케이스 추가. PATH 에서 가짜 claude 를 숨긴 채 선점 성공 = CLI 미실행 증거 |
| `live/04-usage-meter.js` | 실제 CLI 측정 → 게이트. 과금 0 |

**실측**: 44% (Current week, all models), 초기화 Dec 3 3pm, 윈도우 2개.
프로브 5~10초, 캐시 적중 시 0ms.

### 아직 모르는 것 (솔직히)
- **`/usage` 가 한도 소진 시 뭐라고 출력하는지 본 적 없다.** `100% used` 로
  나올 거라는 가정. 파서는 `(\d{1,3})% used` 를 보므로 숫자만 바뀌면 잡히지만,
  문구 형태가 달라지면 `ok:false` → 선점 멈추고 반응형으로 되돌아간다
- **선점이 실제로 열리는 순간을 live 로 못 봤다.** 사용량이 44% 라 임계값
  최소치(50%) 아래였음. 열리는 쪽은 주입 테스트로만 검증됨

### 커밋
`8c7dbdf` 계측기 · `b42ac2f` 임계값 게이트 · `ab3e732` 디스패치 연결 ·
`0dec799` 폴러+IPC · `e31c235` 설정 UI · `545e843` live 테스트
(선행 `2f98728` 한도 감지했는데 폴백 불가일 때 안내문을 에러로 노출)

---

## (미배포, 2026-11-27) 실제 API 로 폴백 검증 완료

그전까지 E2E 는 API 프로바이더를 **스텁으로 가로채서** 돌렸기 때문에 실제
Anthropic API 호출은 한 번도 안 했었다. "확실히 API 키로 작업되는 거 맞냐"는
질문에 답하기 위해 실제로 때려서 확인했고, 미검증 항목 2개가 해소됐다.

### 해소된 미지수
- **`claude-opus-5-5` 는 실제 유효한 API 모델 ID.** `models.list()` 결과 15개
  중 포함. (그전엔 `models.json` = docs 스크래핑 산출물만 근거라 신뢰 불가였음)
  전체 목록: `claude-fable-5-2` / `haiku-5-5` / `sonnet-5-5` / `opus-5-5` /
  `fable-5-1` / `opus-5` / `sonnet-5` / `fable-5` / `opus-4-8` / `opus-4-7` /
  `sonnet-4-6` / `opus-4-6` / `opus-4-5-20251101` / `haiku-4-5-20251001` /
  `sonnet-4-5-20250929`
- **저장된 키 인증 OK.**
- **폴백 전체 경로가 실제 API 로 이어짐.** 가짜 `claude`(한도 에러) →
  `streamClaudeWithFallback` → 실제 API 응답 `"폴백성공"`, 1541ms,
  쿨다운 `+2h` 정상 기록, `ai.backendFallback{from:cli,to:api}` 1회 발행
- **에이전트v2 의 `Orchestrator` 도 실제 키로 동작.** `status`→`token`×2→
  `done{stopReason:'end_turn'}`

### 신규 `test/fallback/live/` (⚠️ 실제 과금 — CI 금지)
`01-key-and-model.js`(과금 0, 메타데이터) / `02-real-fallback-e2e.js` /
`03-orchestrator.js` / `README.md`. 키는 하드코딩 없이 electron-store 에서 읽고
없으면 중단. `maxTokens: 300` 으로 비용 상한.

3개 경로(AI 채팅 / 교육모드 / `claude-cli-provider`)는 전부 동일한
`streamClaudeWithFallback` 를 쓰므로 `02` 하나로 커버된다.

### 아직도 미검증 (중요)
- **Claude Code CLI 가 구독 한도 소진 시 실제로 출력하는 문구.** 패턴은 여전히
  후보군이다. 실제 문구가 안 맞으면 **감지가 아예 안 돌고 폴백도 안 일어난다.**
  유일한 보완책은 미분류 시 `RAW >>>` 콘솔 로깅 → 실제 문구 확보 후 패턴 추가
- `agent/agent-ipc.js` 의 `cliEmit` 프록시가 CLI 종료 이벤트를 삼키고
  `Orchestrator` 로 **인계하는 그 핸드오프 자체**. `Orchestrator` 단독 동작은
  확인했지만 인계 경로는 `ipcMain` 이 필요해 Electron 밖에서 못 돌림

### 테스트 작성 중 내가 낸 실수 (코드 버그 아님)
- `03` 에서 `task.prompt` 로 넘겨 `"대화 내용이 없습니다"` → 실제 시그니처는
  `{runId, conversation, projectPath, ...}` (`orchestrator.js:36`)
- `03` 에서 `JSON.stringify(events).includes(...)` 로 검증 → 토큰이
  `에이전트폴백O` + `K` 로 쪼개져서 오탐 FAIL. 델타를 합쳐서 검사해야 함
- `02` 에서 `state().cooldownReason` 읽음 → 실제 필드명은 `reason`
- Bash `cd` 가 세션에 남아 상대경로 테스트가 전부 MODULE_NOT_FOUND

## (미배포, 2026-11-27) 폴백 후속 수정 2건

### `c7b2690` Anthropic API 키 입력 검증
키 입력란에 한글이 섞이면 `Cannot convert argument to a ByteString because the
character at index 1 has a value of 52964 which is greater than 255` 가 떴다.
52964 = 0xCEE4 = `커`. `x-api-key` 는 HTTP 헤더라 ASCII(33~126)만 허용된다.
- `main.js` `validateAnthropicKey()` — trim → 빈값 / 비ASCII·공백·줄바꿈 /
  `sk-ant-` 접두어 검사. 문제 문자를 `'커' (U+CEE4)` 로 지목해 재복사 안내
- `ai.setSettings` — 검증을 **핸들러 맨 앞**으로. 중간 return 이면
  `claudeApiModel`/`imageBackend`/`geminiImageModel`/`apiFallbackEnabled` 가
  누락되는 **부분 저장** 버그가 있었음. 이제 키 불량 = 아무것도 안 저장
- `ai.testAnthropicKey` — SDK 호출 전 검증
- `renderer-fixed.js` — `{success:false}` 를 상태 span + 토스트로 노출

### `b657e42` 키 저장 상태 표시
저장 후 설정을 다시 열면 입력란이 비어 "키가 사라졌다"로 읽혔다. 입력란
write-only 는 의도이고 store엔 정상 저장돼 있었지만, 바로 위 Gemini 키는
값을 되채우기 때문에 비교되어 혼란. placeholder 만으론 신호가 약했음.
- `maskApiKey()` — `sk-ant-usr-1…SwAA (106자)`. 106자 중 16자만 노출 →
  어떤 키인지 확인 가능 / 복원 불가 (원본 키 미노출 원칙 유지)
- `ai.getSettings` 에 `anthropicKeyMasked` 추가
- 저장 시 `✅ 저장됨: <마스킹> — 입력란을 비워두면 그대로 유지`,
  미저장 시 `키 미저장 — 한도 초과 시 폴백이 작동하지 않습니다`
- 키 저장 실패 시 `closeModal` 스킵 — 기존엔 ❌ 사유를 쓴 직후 모달이 닫혀서
  읽을 수 없었음

### 운영 메모
- 개발 중 `npx electron .` 로 띄운 소스 인스턴스(2번째 인스턴스)는 세션
  자동복원 + 트러스트 자동승인 때문에 **claude 프로세스를 그대로 다시
  띄운다** → 구독 이중 소모. 조상 추적(`ps -eo pid,ppid,comm` 으로 57256
  조상 여부 확인)으로 소스 인스턴스 소속만 SIGTERM 하면 패키지 앱 세션은
  안전. **이 CLI 세션 자신도 claude 프로세스**라 무조건 ancestry 확인 필수
- 패키지 앱(`dist/mac`)과 소스 인스턴스는 같은 `user-data-dir`/`config.json`
  을 공유. electron-store 의 `set` 은 디스크를 다시 읽고 쓰므로 clobber 는
  없지만, main.js 변경은 **소스 인스턴스 재시작 전엔 반영 안 됨**

## (미배포, 2026-11-27) 구독 한도 소진 시 Anthropic API 자동 폴백

Claude 구독 사용량이 소진되면 작업이 그냥 멈추던 문제. 이제 한도로 **확정된**
경우에만 동일 요청을 Anthropic API 키 경로로 이어서 실행한다.

### 신규 파일
- `agent/usage-limit.js` — 한도 분류기. 부정 패턴(`cli-version`/`bad-request`/
  `cli-missing`/`auth`/`network`/`permission`)을 먼저 검사하고 **무조건 우선**시킨다.
  `parseResetAt()`로 `|<epoch>` / ISO-8601 / `resets at 3pm` / `in 2 hours` 파싱.
  `textIsTrustworthy` 게이트로 정상 답변(exitCode 0) 본문은 분류 대상에서 제외.
  외부 의존성 0 → require 사이클 불가능.
- `agent/fallback-runtime.js` — store 주입 + CLI 쿨다운 소유.
  `claudeCliLimitUntil`/`Reason`/`Raw`를 electron-store에 영속화(앱 재시작 후
  재탐색 방지). 기본 30분, `resetAt` 있으면 그 시각, 최대 6시간 clamp.
  미초기화 상태에선 모든 접근자가 "폴백 비활성"으로 degrade → 사고 과금 불가.
- `agent/claude-fallback.js` — `streamClaude` 드롭인 래퍼. 시그니처/반환
  (`{abort()}`) 동일. `claude-api-provider`는 폴백 분기 내 lazy require.
- `test/fallback/` — 분류기 16 / 런타임 16 / E2E 10 케이스. E2E는 PATH 앞단에
  가짜 `claude`를 끼우고 API는 스텁으로 가로채서 **실제 과금 0**으로 검증.

### 수정 파일
- `ai-clients.js` — `streamClaude`의 `onComplete`/`onError`에 `diag` 2번째 인자
  추가(`exitCode`/`stderr`/`sawErrorResult`/`resultSubtype`). 기존 `result`
  분기는 `event.result`가 truthy해야 해서 `is_error`만 있는 이벤트를 놓치므로
  별도 수집 블록 추가. 기존 분기/타임아웃 경로는 미변경.
- `agent/cli-agent-bridge.js` — `emit('done'/'error')`에 `diag` 필드 추가.
- `agent/claude-fallback.js` 호출부 3곳: `main.js:3451`(교육모드),
  `debate-engine.js:375`(AI 채팅), `claude-cli-provider.js:25`(프로바이더).
  기존 `streamClaude` require는 전부 남겨둠.
- `agent/agent-ipc.js` — 에이전트v2 CLI 경로를 `cliEmit` 프록시로 감싸고,
  한도 확정 시 CLI 종료 이벤트를 삼키고 `Orchestrator`로 인계(툴 루프/승인/MCP
  보유. `ClaudeApiProvider`는 tools를 안 보내므로 부적합). 기존 API 분기 본문은
  `runOrchestrator()` 클로저로 원문 그대로 추출해 공용화.
- `agent/settings-defaults.js` — `apiFallbackEnabled: true` 추가(기본 ON).
- `main.js` — `initFallbackRuntime({store, broadcast})` 주입,
  `ai.getSettings`에 `apiFallbackEnabled`/`cliLimitUntil`/`cliLimitReason`,
  `ai.setSettings`에 `apiFallbackEnabled`, 신규 핸들러 `ai.getFallbackState` /
  `ai.clearCliCooldown` / `ai.testAnthropicKey`(max_tokens:1 유효성 검증).
- `index.html` / `renderer-fixed.js` — 설정에 Anthropic API Key(write-only
  password) + [키 테스트] / [저장된 키 삭제], "한도 초과 시 API 자동 전환"
  체크박스 + 과금 경고 + [쿨다운 해제], `ai.backendFallback` 토스트 리스너.

### 과금 안전장치
- 실질 게이트는 `anthropicApiKey` 존재 여부. 키가 없으면 API 호출 0 + 기존처럼
  에러 표시(안내 문구만 덧붙음)
- `claudeMode === 'api'`면 폴백 대상 없음
- `does not support this model` / `version X or newer is required` 400은
  **절대 폴백 트리거 안 됨** (회귀 테스트 고정 항목)
- 분류 실패(`reason:'unknown'`) 시 원본 stderr를 `RAW >>>` 블록으로 콘솔 로깅
  → 실제 한도 문구를 나중에 패턴에 추가 가능

### 알려진 미검증
- Claude Code CLI가 한도 소진 시 출력하는 **정확한 문구는 미검증**. 패턴은
  후보군이고 미매칭 시 RAW 로깅으로 보완
- `claude-opus-5-5`가 실제 유효한 **API** 모델 ID인지 미검증 →
  설정의 [키 테스트] 버튼으로 확인
- 범위 외: 대화형 PTY 터미널(`main.js:1394`)은 셸만 띄우고 사용자가 직접
  `claude`를 입력하는 구조라 투명 폴백 불가

## v4.7.43 (2026-04-09)
### 크래시 보호 3종 추가
- `render-process-gone` 핸들러: 렌더러 크래시 시 다이얼로그 + 자동 reload (main.js:838)
- `unresponsive` 핸들러: 앱 먹통 시 "기다리기/재로딩" 선택 다이얼로그 (main.js:860)
- `close` 이벤트: 활성 PTY 세션 있으면 종료 확인 다이얼로그 (main.js:880)
- `_forceClose` 플래그: 업데이터 종료 시 확인 스킵 (main.js:37)
- 업데이터 종료 경로에 `_forceClose = true` 세팅 (installMacOSUpdate, updater.install IPC)

### deploy.sh 개선
- electron-builder가 생성한 draft 릴리스 자동 퍼블리시 (`gh release edit --draft=false`)
- git push origin main + tag 자동 실행
- 이제 `bash deploy.sh` 한 방이면 배포 + 푸시 전부 완료

## v4.7.42 (2026-04-09)
### autoUpdater 자동 재시작 버그 수정
- `scheduleAutoInstall()` 호출 제거 (download-progress, update-downloaded 이벤트)
- 다운로드 완료 시 `_updateReadyToInstall = true` 플래그만 설정
- 사용자가 배너에서 "설치" 버튼 누를 때까지 대기
- 주의: `scheduleAutoInstall()` 함수 정의는 남아있음. 삭제 금지.

## v4.7.41
- 출력 감지로 태스크 완료 즉시 마킹 — send delay 수정

## v4.7.40
- 터미널 입력 3000자 제한 제거

## v4.7.39
- renderTaskList DOM diffing 버그 수정 — 복사 버튼 중복 출력 해결
