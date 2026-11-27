const rt = require(require('path').join(__dirname,'../../agent/fallback-runtime'));

let fail = 0;
const check = (name, actual, expected) => {
    const ok = actual === expected;
    if (!ok) fail++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(42)} ${actual}${ok ? '' : ` (기대: ${expected})`}`);
};

// 1) 미초기화 상태 = 폴백 비활성 (사고 과금 불가)
check('미초기화: isFallbackEnabled', rt.isFallbackEnabled(), false);
check('미초기화: isCoolingDown', rt.isCoolingDown(), false);

// 가짜 store
const makeStore = (init) => {
    const m = new Map(Object.entries(init || {}));
    return { get: (k, d) => (m.has(k) ? m.get(k) : d), set: (k, v) => m.set(k, v), _m: m };
};

// 2) 키 없으면 기본 ON이어도 비활성
let s = makeStore({});
rt.initFallbackRuntime({ store: s, broadcast: () => {} });
check('키 없음: isFallbackEnabled', rt.isFallbackEnabled(), false);

// 3) 키 있으면 기본 ON으로 활성
s = makeStore({ anthropicApiKey: 'sk-ant-xxx' });
rt.initFallbackRuntime({ store: s, broadcast: () => {} });
check('키 있음 + 기본값: isFallbackEnabled', rt.isFallbackEnabled(), true);

// 4) 명시적 OFF면 비활성
s = makeStore({ anthropicApiKey: 'sk-ant-xxx', apiFallbackEnabled: false });
rt.initFallbackRuntime({ store: s, broadcast: () => {} });
check('명시 OFF: isFallbackEnabled', rt.isFallbackEnabled(), false);

// 5) 이미 API 모드면 폴백 대상 없음
s = makeStore({ anthropicApiKey: 'sk-ant-xxx', claudeMode: 'api' });
rt.initFallbackRuntime({ store: s, broadcast: () => {} });
check("claudeMode='api': isFallbackEnabled", rt.isFallbackEnabled(), false);

// 6) 쿨다운: resetAt 사용
s = makeStore({ anthropicApiKey: 'sk-ant-xxx' });
rt.initFallbackRuntime({ store: s, broadcast: () => {} });
const resetAt = Date.now() + 2 * 60 * 60 * 1000;
let until = rt.noteUsageLimit({ reason: 'usage-limit', resetAt, raw: 'x' });
check('resetAt 그대로 사용', until, resetAt);
check('쿨다운 활성', rt.isCoolingDown(), true);
check('store 영속화', s.get('claudeCliLimitUntil', 0), resetAt);

// 7) resetAt 없으면 기본 30분
s = makeStore({ anthropicApiKey: 'sk-ant-xxx' });
rt.initFallbackRuntime({ store: s, broadcast: () => {} });
until = rt.noteUsageLimit({ reason: 'usage-limit' });
const diff = until - Date.now();
check('기본 쿨다운 30분', Math.abs(diff - rt.DEFAULT_COOLDOWN_MS) < 2000, true);

// 8) 과도한 resetAt은 6시간으로 clamp
s = makeStore({ anthropicApiKey: 'sk-ant-xxx' });
rt.initFallbackRuntime({ store: s, broadcast: () => {} });
until = rt.noteUsageLimit({ resetAt: Date.now() + 10 * 24 * 3600 * 1000 });
check('6시간 clamp', Math.abs((until - Date.now()) - rt.MAX_COOLDOWN_MS) < 2000, true);

// 9) 만료된 쿨다운은 읽을 때 자동 해제
s = makeStore({ anthropicApiKey: 'sk-ant-xxx', claudeCliLimitUntil: Date.now() - 1000 });
rt.initFallbackRuntime({ store: s, broadcast: () => {} });
check('만료 쿨다운 자동 해제', rt.getCooldownUntil(), 0);

// 10) 수동 해제
s = makeStore({ anthropicApiKey: 'sk-ant-xxx' });
rt.initFallbackRuntime({ store: s, broadcast: () => {} });
rt.noteUsageLimit({ resetAt: Date.now() + 3600000 });
rt.clearCooldown('test');
check('수동 해제 후 쿨다운', rt.isCoolingDown(), false);

// 11) state()에 원본 키가 절대 안 나와야 함
s = makeStore({ anthropicApiKey: 'sk-ant-SECRET' });
rt.initFallbackRuntime({ store: s, broadcast: () => {} });
const st = rt.state();
check('state()에 키 미노출', JSON.stringify(st).includes('SECRET'), false);
check('state().hasAnthropicApiKey', st.hasAnthropicApiKey, true);

// 12) broadcast 배선
let got = null;
rt.initFallbackRuntime({ store: s, broadcast: (ch, m) => { got = { ch, m }; } });
rt.notifyFallback({ reason: 'usage-limit' });
check('notifyFallback 채널', got && got.ch, 'ai.backendFallback');

console.log(`\n=== ${fail === 0 ? '전부 통과' : fail + '건 실패'} ===`);
process.exit(fail ? 1 : 0);
