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
```

## 각 파일이 증명하는 것

| 파일 | 증명 내용 |
|---|---|
| `01-key-and-model.js` | 키 인증이 통하는지 + `claude-opus-5-5` 가 **실제 API 모델 ID 목록에 있는지**. `models.json` 은 docs 스크래핑 산출물이라 신뢰 근거가 아니었음 |
| `02-real-fallback-e2e.js` | PATH 앞단에 한도 에러를 뱉는 가짜 `claude` 를 끼우고 → `streamClaudeWithFallback` → **실제 Anthropic API** 로 같은 요청이 이어지는지. AI 채팅 / 교육모드 / `claude-cli-provider` 3개 경로가 전부 이 함수를 쓰므로 한 번에 커버됨 |
| `03-orchestrator.js` | 에이전트v2 의 폴백 대상은 `ClaudeApiProvider` 가 아니라 `Orchestrator`(툴 루프·승인 보유). 그 `Orchestrator` 가 실제 키로 스트리밍 응답 + `done{stopReason:'end_turn'}` 까지 가는지 |

## 아직 이것들로도 증명 안 되는 것

- **Claude Code CLI 가 구독 한도 소진 시 실제로 출력하는 문구.** `usage-limit.js`
  의 패턴은 여전히 후보군이다. 실제 문구가 안 맞으면 감지가 아예 안 돌고 폴백도
  안 일어난다. 보완책은 미분류 실패 시 `RAW >>>` 콘솔 로깅뿐
- `agent/agent-ipc.js` 의 `cliEmit` 프록시가 CLI 종료 이벤트를 삼키고
  `Orchestrator` 로 인계하는 **그 핸드오프 자체.** `Orchestrator` 단독 동작은
  03 에서 확인했지만, 인계 경로는 `ipcMain` 이 필요해 Electron 밖에서 못 돌린다
