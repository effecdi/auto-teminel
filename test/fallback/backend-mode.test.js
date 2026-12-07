// 백엔드 3단 모드(자동 / CLI만 / API만) 검증. 가짜 claude + API 스텁 = 실제 과금 0.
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
    let s, r;

    // 1) API만 + 키 → CLI 안 띄우고 바로 API (CLI가 정상이어도)
    s = makeStore({ ...KEY, claudeMode: 'api' });
    r = await run('ok', s);
    check('API만 + 키 → API 1회, CLI 답변 아님', r.kind === 'complete' && r.api === 1 && r.text === '[API] 답변',
        `api=${r.api} text=${JSON.stringify(r.text)}`);
    check('  API만은 폴백 알림 없음', r.notes.length === 0, JSON.stringify(r.notes).slice(0, 120));
    check('  API만은 쿨다운 안 남김', Number(s.get('claudeCliLimitUntil', 0)) === 0);

    // 2) API만 + 키 없음 → 과금 0, CLI로 처리 + 안내 1회
    s = makeStore({ claudeMode: 'api' });
    r = await run('ok', s);
    check('API만 + 키 없음 → API 호출 0, CLI 답변', r.kind === 'complete' && r.api === 0 && r.text === '정상 답변입니다',
        `api=${r.api} text=${JSON.stringify(r.text)}`);
    check('  키 없음 안내 알림', r.notes.some(n => n.p.reason === 'mode-api-no-key'));
    r = await run('ok', s);
    check('  안내는 한 번만', !r.notes.some(n => n.p.reason === 'mode-api-no-key'));

    // 3) CLI만(키 있음, 자동전환 OFF) + 한도 → API 호출 0
    s = makeStore({ ...KEY, claudeMode: 'cli', apiFallbackEnabled: false });
    r = await run('limit', s);
    check('CLI만 + 한도 → API 호출 0, 에러', r.kind === 'error' && r.api === 0, `api=${r.api} kind=${r.kind}`);

    // 4) CLI만 + 사용량 100% → 선점 안 함
    s = makeStore({ ...KEY, claudeMode: 'cli', apiFallbackEnabled: false });
    r = await run('ok', s, meterAt(100));
    check('CLI만 + 사용량 100% → API 호출 0', r.kind === 'complete' && r.api === 0, `api=${r.api}`);

    // 5) 자동(기존 동작) — 정상이면 CLI, 한도면 API
    s = makeStore({ ...KEY, claudeMode: 'cli' });
    r = await run('ok', s);
    check('자동 + 정상 → CLI 답변, API 0', r.kind === 'complete' && r.api === 0 && r.text === '정상 답변입니다', `api=${r.api}`);
    s = makeStore({ ...KEY, claudeMode: 'cli' });
    r = await run('limit', s);
    check('자동 + 한도 → API로 전환', r.kind === 'complete' && r.api === 1, `api=${r.api} kind=${r.kind}`);

    console.log(`\n=== ${fail === 0 ? '전부 통과' : fail + '건 실패'} (총 API 스텁 호출 ${apiCalls}회, 실제 과금 0) ===`);
    process.exit(fail ? 1 : 0);
})();
