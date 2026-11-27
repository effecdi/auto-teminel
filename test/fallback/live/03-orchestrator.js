// Step 3: the agentV2 fallback target is Orchestrator (not ClaudeApiProvider),
// because the CLI agent path uses tools. Verify Orchestrator actually runs on
// the real API key — this is the only surface the step-2 test does NOT cover.
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '../../..');

const cfg = JSON.parse(fs.readFileSync(
    process.env.HOME + '/Library/Application Support/claude-cli-terminal/config.json', 'utf8'));
const apiKey = String(cfg.anthropicApiKey || '').trim();
if (!apiKey) { console.log('키 없음'); process.exit(1); }

const { Orchestrator } = require(path.join(ROOT, 'agent/orchestrator'));
const { ToolRegistry } = (() => {
    try { return require(path.join(ROOT, 'agent/tool-registry')); } catch (e) { return {}; }
})();

const events = [];
const emit = (event, payload) => {
    events.push({ event, payload });
    if (event === 'text' || event === 'token') process.stdout.write(String((payload && (payload.text || payload.delta)) || ''));
};

// Minimal registry/approvals, mirroring what agent-ipc hands in.
const registry = ToolRegistry ? new ToolRegistry() : { list: () => [], toAnthropicTools: () => [], get: () => null };
const approvals = { request: async () => ({ approved: true }), requiresApproval: () => false };

(async () => {
    let orch;
    try {
        orch = new Orchestrator({ registry, approvals, emit, apiKey });
    } catch (e) {
        console.log('Orchestrator 생성 실패:', e.message);
        process.exit(1);
    }
    console.log('Orchestrator 생성 OK / 기본 모델:', orch.model || '(내부 기본값)');
    console.log('--- run 시작 (툴 없이 순수 응답) ---');
    try {
        await orch.run({
            runId: 'verify-1',
            conversation: [{ role: 'user', content: '정확히 "에이전트폴백OK" 라는 단어 하나만 출력해. 툴 쓰지 말고 다른 말 금지.' }],
            projectPath: ROOT,
        });
    } catch (e) {
        console.log('\nrun 실패:', e.message);
        console.log('이벤트 종류:', [...new Set(events.map(e => e.event))].join(', '));
        process.exit(1);
    }
    console.log('\n--- 이벤트 종류 ---');
    console.log([...new Set(events.map(e => e.event))].join(', '));
    // Tokens arrive split across deltas, so concatenate before asserting.
    const streamed = events.filter(e => e.event === 'token')
        .map(e => (e.payload && e.payload.text) || '').join('');
    console.log('누적 응답:', JSON.stringify(streamed));
    console.log('token 이벤트 수:', events.filter(e => e.event === 'token').length);
    const ok = streamed.includes('에이전트폴백OK')
        && events.some(e => e.event === 'done' && e.payload.stopReason === 'end_turn');
    console.log(ok ? '✅ PASS — Orchestrator 가 실제 API 키로 스트리밍 응답 + done' : '❌ FAIL');
    if (!ok) console.log(JSON.stringify(events).slice(0, 1500));
    process.exit(ok ? 0 : 1);
})();
