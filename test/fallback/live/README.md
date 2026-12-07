# live/ — 실제 Anthropic API 를 때리는 검증 (⚠️ 과금됨)

`test/fallback/` 의 나머지 3개 스위트는 API 프로바이더를 스텁으로 가로채서
**과금 0** 으로 돈다. 반면 이 디렉터리는 **실제 API 를 호출한다.** CI 에서
자동 실행하지 말 것.

키는 하드코딩하지 않는다. electron-store(`~/Library/Application Support/
claude-cli-terminal/config.json`)에 저장된 `anthropicApiKey` 를 읽으며, 없으면
그냥 중단한다.

## 실행

```sh
node test/fallback/live/01-key-and-model.js      # 과금 0 (메타데이터 호출)
node test/fallback/live/02-real-fallback-e2e.js  # 소액 (maxTokens 300)
node test/fallback/live/03-orchestrator.js       # 소액
node test/fallback/live/04-usage-meter.js        # 과금 0 (API 호출 자체가 없음)
```

`04` 는 다른 셋과 달리 **Anthropic API 를 아예 호출하지 않는다.** 실제 `claude`
CLI 로 `/usage` 만 읽으므로 과금이 없다. 그래도 실제 CLI + 네트워크를 타므로
CI 에는 넣지 말 것.

## 각 파일이 증명하는 것

| 파일 | 증명 내용 |
|---|---|
| `01-key-and-model.js` | 키 인증이 통하는지 + `claude-opus-5-5` 가 **실제 API 모델 ID 목록에 있는지**. `models.json` 은 docs 스크래핑 산출물이라 신뢰 근거가 아니었음 |
| `02-real-fallback-e2e.js` | PATH 앞단에 한도 에러를 뱉는 가짜 `claude` 를 끼우고 → `streamClaudeWithFallback` → **실제 Anthropic API** 로 같은 요청이 이어지는지. AI 채팅 / 교육모드 / `claude-cli-provider` 3개 경로가 전부 이 함수를 쓰므로 한 번에 커버됨 |
| `03-orchestrator.js` | 에이전트v2 의 폴백 대상은 `ClaudeApiProvider` 가 아니라 `Orchestrator`(툴 루프·승인 보유). 그 `Orchestrator` 가 실제 키로 스트리밍 응답 + `done{stopReason:'end_turn'}` 까지 가는지 |
| `04-usage-meter.js` | 실제 `claude -p "/usage"` 출력이 `usage-meter.js` 로 파싱되고 그 값이 `fallback-runtime` 의 선점 게이트까지 흘러가는지. `main.js` 의 `pollUsageOnce()` 와 같은 순서를 Electron 없이 재현한 것 |

## 아직 이것들로도 증명 안 되는 것

- **Claude Code CLI 가 구독 한도 소진 시 실제로 출력하는 문구.** `usage-limit.js`
  의 패턴은 여전히 후보군이다. 실제 문구가 안 맞으면 감지가 아예 안 돌고 폴백도
  안 일어난다. 보완책은 미분류 실패 시 `RAW >>>` 콘솔 로깅뿐
  - 다만 **선점(임계값) 경로가 생긴 뒤로는 이 미지가 치명적이지 않다.** 계측기가
    먼저 95% 를 보고 넘기므로, 한도 에러 문구를 못 알아듣는 상황까지 가지 않는 게
    정상 경로다. 반응형 감지는 2차 방어선이 됐다
- **선점 게이트가 실제로 열리는 순간.** `04` 를 돌린 시점의 사용량이 44% 라
  임계값(최소 50%) 아래였고, 그래서 live 에서는 "선점 안 함" 쪽만 확인됐다.
  선점이 열리는 쪽은 `usage-threshold.test.js` 와 `fallback-e2e.test.js` 의
  주입 테스트로만 검증돼 있다
- **`/usage` 가 한도 소진 시 뭐라고 출력하는지.** 100% 를 실제로 본 적이 없다.
  `100% used` 로 나올 거라는 가정이고, 파서는 `(\d{1,3})% used` 를 보므로
  100 이든 99 든 잡힌다. 다만 문구가 아예 다른 형태로 바뀌면 `ok:false` 가 되고,
  그때는 선점이 멈추고 반응형 경로로 되돌아간다 (안전한 쪽으로 실패)
- `agent/agent-ipc.js` 의 `cliEmit` 프록시가 CLI 종료 이벤트를 삼키고
  `Orchestrator` 로 인계하는 **그 핸드오프 자체.** `Orchestrator` 단독 동작은
  03 에서 확인했지만, 인계 경로는 `ipcMain` 이 필요해 Electron 밖에서 못 돌린다

## 05 — "API만" 모드 (2026-12-07)
`node test/fallback/live/05-api-only-mode.js` — `claudeMode='api'` + 실제 키로
진짜 API 가 답하는지, 가짜 `claude` 가 **한 번도 실행되지 않는지**(마커 파일),
폴백 알림·쿨다운이 안 남는지 확인. 토큰 소량 과금. 결과: 5/5 통과, 약 3초
