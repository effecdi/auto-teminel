// E2E: PATH에 가짜 claude를 끼워서 실제 구독 소진 없이 폴백을 검증한다.
// API는 과금 방지를 위해 require.cache에 스텁을 주입한다 (실제 호출 0).
const path = require('path');
const fs = require('fs');
const os = require('os');
const ROOT = path.join(__dirname, '..', '..');

// 가짜 claude를 PATH 앞단에 끼운다. ai-clients가 자식 PATH를 process.env.PATH
// 먼저로 구성하므로 실제 CLI를 가린다 = 실제 구독 소진 없이 검증 가능.
const FAKEBIN = fs.mkdtempSync(path.join(os.tmpdir(), 'fakebin-'));
fs.copyFileSync(path.join(__dirname, 'fake-claude.sh'), path.join(FAKEBIN, 'claude'));
fs.chmodSync(path.join(FAKEBIN, 'claude'), 0o755);
process.env.PATH = FAKEBIN + ':' + process.env.PATH;

// --- API 프로바이더 스텁 (과금 방지) -----------------------------------------
let apiCalls = 0;
const provPath = require.resolve(path.join(ROOT, 'agent/providers/claude-api-provider'));
class StubProvider {
    constructor(key, opts) { this.key = key; this.model = (opts && opts.model) || 'stub-model'; }
    stream(history, cb) {
        apiCalls++;
        setTimeout(() => { cb.onToken('[API]'); cb.onComplete('[API] 답변'); }, 0);
        return { abort() {} };
    }
}
require.cache[provPath] = {
    id: provPath, filename: provPath, loaded: true, children: [], paths: [],
    exports: { ClaudeApiProvider: StubProvider },
};

const rt = require(path.join(ROOT, 'agent/fallback-runtime'));
const { streamClaudeWithFallback } = require(path.join(ROOT, 'agent/claude-fallback'));

const makeStore = (init) => {
    const m = new Map(Object.entries(init || {}));
    return { get: (k, d) => (m.has(k) ? m.get(k) : d), set: (k, v) => m.set(k, v), _m: m };
};

// `reading` (optional) is a usage-meter result injected after init, used to
// exercise the proactive threshold path.
const run = (mode, store, reading) => new Promise((resolve) => {
    process.env.FAKE_MODE = mode;
    const notes = [];
    rt.initFallbackRuntime({ store, broadcast: (ch, p) => notes.push({ ch, p }) });
    if (reading) rt.noteUsageReading(reading);
    const before = apiCalls;
    let tokens = '';
    const fin = (o) => resolve({ ...o, tokens, api: apiCalls - before, store, notes });
    streamClaudeWithFallback([{ role: 'user', content: '안녕' }], {
        onToken: (t) => { tokens += t; },
        onComplete: (text) => fin({ kind: 'complete', text }),
        onError: (err) => fin({ kind: 'error', text: err.message }),
    }, {});
});

/** A fresh, parsed subscription reading at `percent`. */
const meterAt = (percent, extra = {}) => ({
    ok: true, subscription: true,
    gatePercent: percent, gateLabel: 'Current week (all models)',
    gateResetsRaw: 'Dec 3 at 3pm', gateResetsAt: Date.now() + 5 * 86400e3,
    windows: [], checkedAt: Date.now(), ...extra,
});

let fail = 0;
const check = (name, cond, extra) => {
    if (!cond) fail++;
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
};

(async () => {
    const KEY = { anthropicApiKey: 'sk-ant-stub' };

    // 1) stderr 한도 + 키 있음 → API로 전환
    let s = makeStore({ ...KEY });
    let r = await run('limit', s);
    check('stderr 한도 → API 전환', r.kind === 'complete' && r.api === 1, `api=${r.api} kind=${r.kind}`);
    check('  쿨다운 영속화', Number(s.get('claudeCliLimitUntil', 0)) > Date.now(), `until=${s.get('claudeCliLimitUntil', 0)}`);

    // 2) 쿨다운 fast path: 가짜 바이너리를 못 찾아도 성공해야 함(CLI 미실행)
    const savedPath = process.env.PATH;
    process.env.PATH = path.join(os.tmpdir(), 'nonexistent-bin-' + Date.now());
    r = await run('limit', s);   // 같은 store = 쿨다운 유지
    process.env.PATH = savedPath;
    check('쿨다운 중 CLI 건너뛰고 API', r.kind === 'complete' && r.api === 1, `api=${r.api} kind=${r.kind}`);

    // 3) 회귀 가드: 버전 에러는 절대 폴백 금지
    s = makeStore({ ...KEY });
    r = await run('version', s);
    check('버전 에러 → API 호출 0', r.kind === 'error' && r.api === 0, `api=${r.api}`);

    // 4) result 이벤트로 온 한도 (조용히 틀린 답 방지)
    s = makeStore({ ...KEY });
    r = await run('result', s);
    check('result is_error 한도 → API 전환', r.kind === 'complete' && r.api === 1, `api=${r.api} text=${JSON.stringify(String(r.text).slice(0, 30))}`);

    // 5) 미지 문구 → 폴백 안 함
    s = makeStore({ ...KEY });
    r = await run('pizza', s);
    check('미지 문구 → API 호출 0', r.kind === 'error' && r.api === 0, `api=${r.api}`);

    // 6) 과금 안전: 키 없으면 한도여도 API 호출 0
    s = makeStore({});
    r = await run('limit', s);
    check('키 없음 → API 호출 0', r.api === 0, `api=${r.api} kind=${r.kind}`);
    check('  안내 메시지 포함', /Anthropic API Key/.test(String(r.text)), JSON.stringify(String(r.text).slice(-60)));

    // 7) 스위치 OFF → API 호출 0
    s = makeStore({ ...KEY, apiFallbackEnabled: false });
    r = await run('limit', s);
    check('스위치 OFF → API 호출 0', r.api === 0, `api=${r.api}`);

    // 8) 정상 응답은 CLI 그대로 + 쿨다운 해제
    s = makeStore({ ...KEY, claudeCliLimitUntil: 0 });
    r = await run('ok', s);
    check('정상 응답 → API 호출 0', r.api === 0 && r.kind === 'complete', `api=${r.api} kind=${r.kind} text=${JSON.stringify(String(r.text).slice(0, 20))}`);

    // --- 선점(proactive) 경로 -------------------------------------------------
    // CLI가 정상 응답하는 상황에서도 사용량이 임계값을 넘으면 API로 가야 한다.
    // 가짜 claude를 못 찾는 PATH로 돌려서 "CLI를 아예 실행하지 않았음"까지 증명한다.
    const NOPATH = path.join(os.tmpdir(), 'nonexistent-bin-' + Date.now());

    // 9) 임계값 도달 → CLI 실행 없이 API
    s = makeStore({ ...KEY, usageFallbackThreshold: 90 });
    let saved = process.env.PATH;
    process.env.PATH = NOPATH;
    r = await run('ok', s, meterAt(96));
    process.env.PATH = saved;
    check('사용량 96% ≥ 90% → CLI 미실행, API', r.kind === 'complete' && r.api === 1,
        `api=${r.api} kind=${r.kind} text=${JSON.stringify(String(r.text).slice(0, 12))}`);
    check('  알림에 퍼센트/임계값 표시',
        r.notes.some(n => n.ch === 'ai.backendFallback' && /96%/.test(n.p.detail || '') && n.p.reason === 'usage-threshold'),
        JSON.stringify((r.notes.find(n => n.ch === 'ai.backendFallback') || {}).p || {}).slice(0, 140));
    check('  선점은 쿨다운을 쓰지 않음', Number(s.get('claudeCliLimitUntil', 0)) === 0,
        `until=${s.get('claudeCliLimitUntil', 0)} (계측기가 진실의 원천)`);

    // 10) 임계값 미달 → CLI 그대로 (API 호출 0)
    s = makeStore({ ...KEY, usageFallbackThreshold: 90 });
    r = await run('ok', s, meterAt(43));
    check('사용량 43% → CLI 유지, API 호출 0', r.kind === 'complete' && r.api === 0, `api=${r.api}`);

    // 11) 과금 안전: 키 없으면 100%여도 CLI로 간다
    s = makeStore({ usageFallbackThreshold: 90 });
    r = await run('ok', s, meterAt(100));
    check('키 없음 + 100% → API 호출 0', r.api === 0, `api=${r.api} kind=${r.kind}`);

    // 12) 측정 실패가 100%로 둔갑하지 않음
    s = makeStore({ ...KEY, usageFallbackThreshold: 90 });
    r = await run('ok', s, { ok: false, reason: 'no-windows', gatePercent: null, checkedAt: Date.now() });
    check('계측 실패 → CLI 유지, API 호출 0', r.kind === 'complete' && r.api === 0, `api=${r.api}`);

    // 13) 오래된 측정값으로는 선점 안 함
    s = makeStore({ ...KEY, usageFallbackThreshold: 90 });
    r = await run('ok', s, meterAt(100, { checkedAt: Date.now() - 31 * 60 * 1000 }));
    check('31분 전 측정값 → CLI 유지, API 호출 0', r.kind === 'complete' && r.api === 0, `api=${r.api}`);

    console.log(`\n=== ${fail === 0 ? '전부 통과' : fail + '건 실패'} (총 API 스텁 호출 ${apiCalls}회, 실제 과금 0) ===`);
    process.exit(fail ? 1 : 0);
})();
