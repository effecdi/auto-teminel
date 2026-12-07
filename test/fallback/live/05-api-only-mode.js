// Step 5: REAL "API만" mode. claudeMode='api' + real key must answer from the
// REAL Anthropic API without ever spawning the CLI.
// Fake `claude` on PATH drops a marker file if it is spawned at all.
// This bills a small number of tokens.
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '../../..');

const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'apionly-'));
const marker = path.join(bin, 'SPAWNED');
fs.writeFileSync(path.join(bin, 'claude'),
    `#!/bin/sh\ncat > /dev/null\ntouch "${marker}"\necho '{"type":"result","result":"CLI가 응답함"}'\nexit 0\n`);
fs.chmodSync(path.join(bin, 'claude'), 0o755);
process.env.PATH = bin + ':' + process.env.PATH;

const cfg = JSON.parse(fs.readFileSync(
    process.env.HOME + '/Library/Application Support/claude-cli-terminal/config.json', 'utf8'));
const realKey = String(cfg.anthropicApiKey || '').trim();
if (!realKey) { console.log('저장된 키 없음 — 중단'); process.exit(1); }

const rt = require(path.join(ROOT, 'agent/fallback-runtime'));
const mem = new Map([['anthropicApiKey', realKey], ['claudeMode', 'api'], ['apiFallbackEnabled', true]]);
const notifications = [];
rt.initFallbackRuntime({
    store: { get: (k, d) => (mem.has(k) ? mem.get(k) : d), set: (k, v) => mem.set(k, v), delete: k => mem.delete(k) },
    broadcast: (ch, payload) => notifications.push({ ch, payload }),
});
const { streamClaudeWithFallback } = require(path.join(ROOT, 'agent/claude-fallback'));

console.log('=== 실제 "API만" 모드 ===');
console.log('모델:', rt.getApiModel() || '(기본값)');
let tokenEvents = 0;
const t0 = Date.now();
let fail = 0;
const ck = (n, c, x) => { if (!c) fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  ' + x : ''}`); };
const finish = (kind, text) => {
    console.log('결과:', kind, JSON.stringify(String(text).slice(0, 200)), `(${Date.now() - t0}ms, onToken ${tokenEvents}회)`);
    ck('정상 완료', kind === 'complete');
    ck('API가 답함 (CLI 문구 아님)', kind === 'complete' && !/CLI가 응답함/.test(text) && /API모드성공/.test(text));
    ck('CLI 프로세스 안 뜸', !fs.existsSync(marker));
    ck('폴백 알림 없음', notifications.length === 0, JSON.stringify(notifications).slice(0, 120));
    ck('쿨다운 안 남김', !mem.get('claudeCliLimitUntil'));
    console.log(fail ? `${fail}건 실패` : '전부 통과');
    process.exit(fail ? 1 : 0);
};
streamClaudeWithFallback(
    [{ role: 'user', content: '정확히 "API모드성공" 이라는 단어 하나만 출력해. 다른 말 금지.' }],
    { onToken: () => { tokenEvents++; }, onComplete: (t) => finish('complete', t), onError: (e) => finish('error', e.message) },
    { maxTokens: 300 });
setTimeout(() => { console.log('타임아웃 120s'); process.exit(1); }, 120000);
