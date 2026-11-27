// test/fallback/usage-threshold.test.js
// Tests the proactive threshold gate in agent/fallback-runtime.js.
//
// This is the gate that can spend money, so the bias under test is explicit:
// every uncertain input must answer "keep using the CLI". Only a fresh, parsed,
// subscription reading at/over the threshold may pre-empt.

const path = require('path');
const rt = require(path.join(__dirname, '../../agent/fallback-runtime'));

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log(`PASS  ${name.padEnd(46)} ${detail || ''}`); }
    else { fail++; console.log(`FAIL  ${name.padEnd(46)} ${detail || ''}`); }
}

/** Minimal electron-store stand-in. */
function makeStore(values = {}) {
    const data = {
        apiFallbackEnabled: true,
        anthropicApiKey: 'sk-ant-test',
        claudeMode: 'cli',
        ...values,
    };
    return {
        get: (k, d) => (data[k] === undefined ? d : data[k]),
        set: (k, v) => { data[k] = v; },
        _data: data,
    };
}

/** A successful reading from usage-meter. */
function reading(percent, extra = {}) {
    return {
        ok: true, subscription: true,
        gatePercent: percent, gateLabel: 'Current week (all models)',
        gateResetsRaw: 'Dec 3 at 3pm', gateResetsAt: Date.now() + 5 * 86400e3,
        windows: [], checkedAt: Date.now(),
        ...extra,
    };
}

// --- threshold clamping -----------------------------------------------------
rt.initFallbackRuntime({ store: makeStore() });
check('임계값 기본 95', rt.getUsageThreshold() === 95, `${rt.getUsageThreshold()}`);

rt.initFallbackRuntime({ store: makeStore({ usageFallbackThreshold: 10 }) });
check('임계값 10 → 50 으로 클램프', rt.getUsageThreshold() === 50,
    `${rt.getUsageThreshold()} (너무 낮으면 괜한 과금)`);

rt.initFallbackRuntime({ store: makeStore({ usageFallbackThreshold: 400 }) });
check('임계값 400 → 100 으로 클램프', rt.getUsageThreshold() === 100, `${rt.getUsageThreshold()}`);

rt.initFallbackRuntime({ store: makeStore({ usageFallbackThreshold: 'abc' }) });
check('임계값 쓰레기값 → 기본 95', rt.getUsageThreshold() === 95, `${rt.getUsageThreshold()}`);

rt.initFallbackRuntime({ store: makeStore({ usageFallbackThreshold: 80 }) });
check('임계값 80 정상 반영', rt.getUsageThreshold() === 80, `${rt.getUsageThreshold()}`);

// --- the core decision ------------------------------------------------------
rt.initFallbackRuntime({ store: makeStore({ usageFallbackThreshold: 90 }) });

check('측정값 없으면 선점 안 함', rt.shouldPreemptCli() === false,
    `why=${rt.evaluatePreempt().why}`);

rt.noteUsageReading(reading(43));
check('43% < 90% → CLI 유지', rt.shouldPreemptCli() === false,
    `why=${rt.evaluatePreempt().why}`);

rt.noteUsageReading(reading(89));
check('89% → CLI 유지 (경계 바로 아래)', rt.shouldPreemptCli() === false,
    `why=${rt.evaluatePreempt().why}`);

rt.noteUsageReading(reading(90));
check('90% → 선점 (경계 포함)', rt.shouldPreemptCli() === true,
    `why=${rt.evaluatePreempt().why}`);

rt.noteUsageReading(reading(100));
check('100% → 선점', rt.shouldPreemptCli() === true, `why=${rt.evaluatePreempt().why}`);

// --- every uncertain input must NOT pre-empt --------------------------------
rt.initFallbackRuntime({ store: makeStore({ usageFallbackThreshold: 90 }) });

rt.noteUsageReading({ ...reading(100), ok: false, reason: 'no-windows' });
check('파싱 실패(ok=false) → 선점 안 함', rt.shouldPreemptCli() === false,
    `why=${rt.evaluatePreempt().why} ← 측정 실패가 100% 로 둔갑하면 안 됨`);

rt.noteUsageReading({ ...reading(100), subscription: false });
check('구독 아님 → 선점 안 함', rt.shouldPreemptCli() === false,
    `why=${rt.evaluatePreempt().why}`);

rt.noteUsageReading({ ...reading(100), gatePercent: null });
check('퍼센트 null → 선점 안 함', rt.shouldPreemptCli() === false,
    `why=${rt.evaluatePreempt().why}`);

rt.noteUsageReading({ ...reading(100), checkedAt: Date.now() - 31 * 60 * 1000 });
check('31분 전 측정값 → 선점 안 함 (stale)', rt.shouldPreemptCli() === false,
    `why=${rt.evaluatePreempt().why} ← 폴러가 죽었는데 과금되면 안 됨`);

rt.noteUsageReading(null);
check('null 전달 안전', typeof rt.shouldPreemptCli() === 'boolean', 'throw 안 함');

// --- the cost gate still wins ----------------------------------------------
rt.initFallbackRuntime({ store: makeStore({ usageFallbackThreshold: 90, anthropicApiKey: '' }) });
rt.noteUsageReading(reading(100));
check('키 미저장 + 100% → 선점 안 함', rt.shouldPreemptCli() === false,
    `why=${rt.evaluatePreempt().why}`);

rt.initFallbackRuntime({ store: makeStore({ usageFallbackThreshold: 90, apiFallbackEnabled: false }) });
rt.noteUsageReading(reading(100));
check('스위치 OFF + 100% → 선점 안 함', rt.shouldPreemptCli() === false,
    `why=${rt.evaluatePreempt().why}`);

rt.initFallbackRuntime({ store: makeStore({ usageFallbackThreshold: 90, claudeMode: 'api' }) });
rt.noteUsageReading(reading(100));
check('이미 API 모드 → 선점 안 함', rt.shouldPreemptCli() === false,
    `why=${rt.evaluatePreempt().why}`);

rt.initFallbackRuntime({});
rt.noteUsageReading(reading(100));
check('store 미주입 + 100% → 선점 안 함', rt.shouldPreemptCli() === false,
    `why=${rt.evaluatePreempt().why} ← 초기화 전엔 무조건 비활성`);

// --- notice throttling ------------------------------------------------------
rt.initFallbackRuntime({ store: makeStore({ usageFallbackThreshold: 90 }) });
rt.noteUsageReading(reading(96));
check('알림 1회차 → true', rt.claimPreemptNotice() === true, '');
check('알림 2회차 → false (같은 퍼센트)', rt.claimPreemptNotice() === false,
    '요청마다 토스트 띄우지 않음');
rt.noteUsageReading(reading(97));
check('퍼센트 변하면 다시 알림', rt.claimPreemptNotice() === true, '96% → 97%');
rt.noteUsageReading(reading(12));
check('새 창(12%)으로 떨어지면 알림 리셋', rt.shouldPreemptCli() === false, '');
rt.noteUsageReading(reading(96));
check('다시 올라가면 알림 가능', rt.claimPreemptNotice() === true, '');
check('선점 아니면 알림 false', (() => {
    rt.noteUsageReading(reading(10));
    return rt.claimPreemptNotice() === false;
})(), '');

// --- state() snapshot -------------------------------------------------------
rt.initFallbackRuntime({ store: makeStore({ usageFallbackThreshold: 88 }) });
rt.noteUsageReading(reading(91));
const st = rt.state();
check('state().usageThreshold', st.usageThreshold === 88, `${st.usageThreshold}`);
check('state().usage.percent', st.usage && st.usage.percent === 91, `${st.usage && st.usage.percent}`);
check('state().usageFresh', st.usageFresh === true, `${st.usageFresh}`);
check('state().preempt.preempt', st.preempt && st.preempt.preempt === true, `${JSON.stringify(st.preempt)}`);
check('state() 에 키 노출 없음', !JSON.stringify(st).includes('sk-ant-test'),
    'hasAnthropicApiKey 불리언만');

console.log(`\n=== ${pass} pass / ${fail} fail ===`);
process.exit(fail ? 1 : 0);
