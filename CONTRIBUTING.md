# 기여 가이드 (Contributing)

Claude CLI Terminal에 관심 가져 주셔서 고마워요. 버그 제보, 기능 제안, PR 모두 환영해요.

## 이슈 올리기

- 버그는 [Issues](https://github.com/effecdi/auto-teminel/issues)에 올려 주세요.
- 아래 내용을 같이 적어 주면 빨리 고칠 수 있어요.
  - OS와 버전 (macOS / Windows / Linux)
  - Node.js 버전 (`node -v`)
  - Claude CLI 버전 (`claude --version`)
  - 재현 순서와 기대한 동작, 실제 동작
  - 가능하면 스크린샷이나 로그

## 개발 환경

```bash
git clone https://github.com/effecdi/auto-teminel.git
cd auto-teminel
npm install      # node-pty 네이티브 빌드 포함
npm run dev      # DevTools 켜진 개발 모드
```

`node-pty` 빌드가 실패하면 `npm run rebuild`를 실행하세요. 자세한 내용은 [README](README.md#트러블슈팅)를 보세요.

## PR 보내기

1. 저장소를 포크하고 `main`에서 새 브랜치를 만드세요. (예: `fix/terminal-resize`)
2. 변경은 작게, 한 PR에 한 가지 목적만 담아 주세요.
3. 커밋 메시지는 무엇을 왜 바꿨는지 알 수 있게 적어 주세요.
4. `test/` 아래 테스트가 있는 부분을 바꿨다면 테스트를 돌려 확인해 주세요.
5. PR 설명에 바꾼 내용과 확인한 방법을 적어 주세요.

## 보안

API 키·토큰 같은 비밀값은 절대 커밋하지 마세요. 보안 문제를 발견하면 공개 이슈 대신 저장소 관리자에게 먼저 알려 주세요.

## 라이선스

기여한 코드는 이 저장소의 [MIT 라이선스](LICENSE)로 배포돼요.
