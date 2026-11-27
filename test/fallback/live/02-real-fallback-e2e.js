// Step 2: REAL end-to-end. Fake `claude` on PATH reports a usage limit, and the
// fallback must continue the SAME request on the REAL Anthropic API.
// Nothing is stubbed here — this bills a small number of tokens (maxTokens 300).
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '../../..');

// --- fake claude: always reports the subscription limit -----------------------
const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'realfb-'));
const resetAt = Math.floor(Date.now() / 1000) + 7200;
fs.writeFileSync(path.join(bin, 'claude'),
    `#!/bin/sh\ncat > /dev/null\necho "Claude AI usage limit reached|${resetAt}" >&2\nexit 1\n`);
fs.chmodSync(path.join(bin, 'claude'), 0o755);
process.env.PATH = bin + ':' + process.env.PATH;

// --- real key, from the live store -------------------------------------------
const cfg = JSON.parse(fs.readFileSync(
    process.env.HOME + '/Library/Application Support/claude-cli-terminal/config.json', 'utf8'));
const realKey = String(cfg.anthropicApiKey || '').trim();
if (!realKey) { console.log('저장된 키 없음 — 중단'); process.exit(1); }

// --- inject a store exactly like main.js does --------------------------------
const rt = require(path.join(ROOT, 'agent/fallback-runtime'));
const mem = new Map([
    ['anthropicApiKey', realKey],
    ['apiFallbackEnabled', true],
    ['claudeMode', 'cli'],
]);
const notifications = [];
rt.initFallbackRuntime({
    store: { get: (k, d) => (mem.has(k) ? mem.get(k) : d), set: (k, v) => mem.set(k, v), delete: k => mem.delete(k) },
    broadcast: (ch, payload) => notifications.push({ ch, payload }),
});

const { streamClaudeWithFallback } = require(path.join(ROOT, 'agent/claude-fallback'));

console.log('=== 실제 API 폴백 E2E ===');
console.log('가짜 claude:', path.join(bin, 'claude'));
console.log('모델:', rt.getApiModel() || '(기본값 claude-opus-5-5)');
console.log('');

let tokens = '';
let tokenEvents = 0;
const t0 = Date.now();

streamClaudeWithFallback(
    [{ role: 'user', content: '정확히 "폴백성공" 이라는 단어 하나만 출력해. 다른 말 금지.' }],
    {
        onToken: (t) => { tokens += t; tokenEvents++; },
        onComplete: (text) => {
            const ms = Date.now() - t0;
            console.log('--- 결과: onComplete ---');
            console.log('응답:', JSON.stringify(text.slice(0, 200)));
            console.log('onToken 이벤트 수:', tokenEvents, '(스트리밍 동작 확인)');
            console.log('소요:', ms + 'ms');
            console.log('');
            console.log('--- 알림 ---');
            for (const n of notifications) {
                console.log(`  ${n.ch}: from=${n.payload.from} to=${n.payload.to} reason=${n.payload.reason}` +
                    ` resetAt=${n.payload.resetAt ? new Date(n.payload.resetAt).toISOString() : 'null'}`);
            }
            console.log('');
            console.log('--- 쿨다운 ---');
            const st = rt.state();
            console.log('  until:', st.cooldownUntil ? new Date(st.cooldownUntil).toISOString() : 'none');
            console.log('  reason:', st.reason);   // state() 의 필드명은 reason
            console.log('');
            const pass = text.includes('폴백성공') && tokenEvents > 0
                && notifications.some(n => n.payload.to === 'api');
            console.log(pass ? '✅ PASS — 가짜 한도 → 실제 Anthropic API 로 이어서 응답' : '❌ FAIL');
            process.exit(pass ? 0 : 1);
        },
        onError: (err) => {
            console.log('--- 결과: onError ---');
            console.log('❌ FAIL:', err && err.message ? err.message : String(err));
            console.log('');
            for (const n of notifications) console.log(`  알림 ${n.ch}: reason=${n.payload.reason}`);
            process.exit(1);
        },
    },
    { maxTokens: 300 }   // cost cap
);
