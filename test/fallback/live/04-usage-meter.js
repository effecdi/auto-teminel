// test/fallback/live/04-usage-meter.js
//
// 실제 `claude -p "/usage"` 를 한 번 돌려서 계측기 → 런타임 게이트 경로를 확인한다.
// main.js 의 pollUsageOnce() 가 하는 일과 같은 순서를 Electron 없이 재현한 것이다.
//
// 과금: 없음. /usage 는 클라이언트측 처리라 토큰을 쓰지 않는다.
// 다만 실제 CLI 를 띄우고 네트워크를 타므로 CI 에서는 돌리지 말 것.
//
//   node test/fallback/live/04-usage-meter.js

const path = require('path');
const ROOT = path.join(__dirname, '../../..');

const meter = require(path.join(ROOT, 'agent/usage-meter'));
const rt = require(path.join(ROOT, 'agent/fallback-runtime'));

// 임계값만 메모리로 주입. 실제 키는 쓰지 않는다(API 호출이 없으므로 불필요).
const makeStore = (v = {}) => {
    const d = { apiFallbackEnabled: true, anthropicApiKey: 'sk-ant-dummy', claudeMode: 'cli', ...v };
    return { get: (k, dd) => (d[k] === undefined ? dd : d[k]), set: (k, x) => { d[k] = x; } };
};

let fail = 0;
const check = (name, cond, detail) => {
    if (!cond) fail++;
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name.padEnd(40)} ${detail || ''}`);
};

(async () => {
    console.log('실제 claude CLI 로 /usage 측정 중... (몇 초)\n');
    const reading = await meter.readUsage({ force: true });

    if (!reading.ok) {
        console.log('측정 실패:', reading.reason, reading.detail || '');
        console.log('\n이건 코드 버그일 수도, CLI 출력 문구 변경일 수도 있다.');
        console.log('원문 >>>\n' + (reading.raw || '(없음)') + '\n<<<');
        console.log('\n중요: 측정 실패 자체는 안전하다. 선점이 비활성되고 CLI 를 그대로 쓴다.');
        // 측정 실패해도 게이트가 안전하게 닫히는지는 여기서 확인 가능하다.
        rt.initFallbackRuntime({ store: makeStore({ usageFallbackThreshold: 50 }) });
        rt.noteUsageReading(reading);
        check('측정 실패 시 선점 비활성', rt.shouldPreemptCli() === false, `why=${rt.evaluatePreempt().why}`);
        process.exit(fail ? 1 : 0);
    }

    console.log(`측정됨: ${reading.gatePercent}% (${reading.gateLabel})`);
    console.log(`초기화: ${reading.gateResetsRaw} → ${reading.gateResetsAt ? new Date(reading.gateResetsAt).toLocaleString() : '파싱 안 됨'}`);
    for (const w of reading.windows) console.log(`  - [${w.kind}] ${w.label}: ${w.percent}%`);
    console.log(`소요: ${reading.durationMs}ms\n`);

    check('구독 계정으로 인식', reading.subscription === true, `subscription=${reading.subscription}`);
    check('게이트 퍼센트 유효', Number.isInteger(reading.gatePercent) && reading.gatePercent >= 0 && reading.gatePercent <= 100,
        `${reading.gatePercent}%`);
    check('all models 윈도우 존재', reading.windows.some(w => w.kind === 'all'),
        reading.windows.map(w => w.kind).join(','));

    const pct = reading.gatePercent;

    // 1) 현재 사용량보다 높은 임계값 → CLI 유지
    rt.initFallbackRuntime({ store: makeStore({ usageFallbackThreshold: Math.min(100, pct + 5) }) });
    rt.noteUsageReading(reading);
    check(`임계값 ${Math.min(100, pct + 5)}% → CLI 유지`,
        pct + 5 > 100 ? true : rt.shouldPreemptCli() === false,
        `why=${rt.evaluatePreempt().why}`);

    // 2) 현재 사용량 이하 임계값 → 선점. 실제 측정값으로 게이트가 열리는지 확인.
    const low = Math.max(50, Math.min(100, pct));
    rt.initFallbackRuntime({ store: makeStore({ usageFallbackThreshold: low }) });
    rt.noteUsageReading(reading);
    check(`임계값 ${low}% → 선점 ${pct >= low ? '작동' : '미작동(정상)'}`,
        rt.shouldPreemptCli() === (pct >= low),
        `preempt=${rt.shouldPreemptCli()} why=${rt.evaluatePreempt().why}`);

    // 3) 키를 빼면 100% 로 쳐도 선점하지 않는다 (과금 안전)
    rt.initFallbackRuntime({ store: makeStore({ usageFallbackThreshold: 50, anthropicApiKey: '' }) });
    rt.noteUsageReading(reading);
    check('키 미저장 → 선점 안 함', rt.shouldPreemptCli() === false, `why=${rt.evaluatePreempt().why}`);

    // 4) state() 가 UI 가 그릴 수 있는 모양인지
    rt.initFallbackRuntime({ store: makeStore({ usageFallbackThreshold: 95 }) });
    rt.noteUsageReading(reading);
    const st = rt.state();
    check('state().usage.percent 전달', st.usage && st.usage.percent === pct, `${st.usage && st.usage.percent}`);
    check('state().usage.windows 전달', st.usage && Array.isArray(st.usage.windows) && st.usage.windows.length > 0,
        `n=${st.usage && st.usage.windows.length}`);
    check('state() 에 키 노출 없음', !JSON.stringify(st).includes('sk-ant-dummy'), '');

    // 5) 캐시가 CLI 재실행 없이 즉시 응답하는지 (설정창 즉시 열림의 근거)
    const t0 = Date.now();
    const again = await meter.readUsage();
    const ms = Date.now() - t0;
    check('캐시 적중 (CLI 미실행)', again.cached === true && ms < 200, `${ms}ms cached=${again.cached}`);

    console.log(`\n=== ${fail === 0 ? '✅ PASS' : '❌ ' + fail + '건 실패'} ===`);
    process.exit(fail ? 1 : 0);
})();
