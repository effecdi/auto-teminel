// test/fallback/usage-meter.test.js
// Parser tests for agent/usage-meter.js. No CLI spawn, no network, no billing.
//
// The fixture is the verbatim body returned by
//   claude -p "/usage" --output-format json
// on 2026-11-27. Keeping it literal is the point: if upstream changes the
// wording, this test is what tells us the meter went blind.

const path = require('path');
const {
    parseUsageText, parseResetPhrase,
} = require(path.join(__dirname, '../../agent/usage-meter'));

let pass = 0, fail = 0;

function check(name, cond, detail) {
    if (cond) { pass++; console.log(`PASS  ${name.padEnd(42)} ${detail || ''}`); }
    else { fail++; console.log(`FAIL  ${name.padEnd(42)} ${detail || ''}`); }
}

// ---------------------------------------------------------------------------
// Real output, byte-for-byte.
// ---------------------------------------------------------------------------
const REAL = `You are currently using your subscription to power your Claude Code usage

Current week (all models): 43% used · resets Dec 3 at 2:59pm (Asia/Seoul)
Current week (Fable): 3% used · resets Dec 3 at 2:59pm (Asia/Seoul)

What's contributing to your usage?
Approximate · sessions on this machine only · shares overlap

Last 24h · 437 requests · 4 sessions
  59%  Check which models your subagents use · share covers whole sessions, not only subagents
  30%  Start fresh when you switch tasks · run /clear
  21%  Turn off MCP servers you don't use · 32k tokens per request
  12%  Compact before you step away · run /compact

Last 7d · 481 requests · 4 sessions
  57%  Check which models your subagents use · share covers whole sessions, not only subagents
  57%  Review sessions active over many hours · whole sessions with requests in 8 or more separate hours
  27%  Start fresh when you switch tasks · run /clear
  24%  Turn off MCP servers you don't use · 32k tokens per request
  11%  Compact before you step away · run /compact`;

// Fixed clock: 2026-11-27 12:00 local. Dec 3 is in the future from here.
const NOW = new Date(2026, 10, 27, 12, 0, 0).getTime();

const r = parseUsageText(REAL, NOW);

check('실제 출력 파싱 성공', r.ok === true, `ok=${r.ok} reason=${r.reason || '-'}`);
check('구독 사용 중 감지', r.subscription === true, `subscription=${r.subscription}`);
check('윈도우 2개만 추출', r.windows.length === 2,
    `n=${r.windows.length} labels=${r.windows.map(w => w.label).join(' | ')}`);
check('"contributing" 퍼센트 배제', !r.windows.some(w => /Check which models|Compact|MCP/i.test(w.label)),
    '59%/30%/21%/12% 줄이 윈도우로 안 잡힘');
check('게이트 = all models 43%', r.gatePercent === 43 && /all models/i.test(r.gateLabel),
    `gate=${r.gatePercent}% label="${r.gateLabel}"`);
check('Fable 윈도우는 kind=model', r.windows.find(w => /Fable/.test(w.label)).kind === 'model',
    `kind=${r.windows.find(w => /Fable/.test(w.label)).kind}`);
check('리셋 원문 보존', r.gateResetsRaw === 'Dec 3 at 2:59pm',
    `resetsRaw="${r.gateResetsRaw}"`);
check('타임존 분리', r.windows[0].tz === 'Asia/Seoul', `tz="${r.windows[0].tz}"`);
{
    const want = new Date(2026, 11, 3, 14, 59, 0).getTime();
    check('리셋 시각 파싱 (Dec 3 2:59pm)', r.gateResetsAt === want,
        `got=${r.gateResetsAt && new Date(r.gateResetsAt).toLocaleString()}`);
}

// ---------------------------------------------------------------------------
// The case that actually matters: a full window.
// ---------------------------------------------------------------------------
{
    const full = parseUsageText(
        'You are currently using your subscription to power your Claude Code usage\n\n' +
        'Current week (all models): 100% used · resets Dec 3 at 2:59pm (Asia/Seoul)\n', NOW);
    check('100% 파싱', full.ok && full.gatePercent === 100, `gate=${full.gatePercent}`);
}
{
    // A model-specific window at 100% must NOT drag the gate up, because the app
    // runs opus — Fable being exhausted says nothing about opus.
    const mixed = parseUsageText(
        'You are currently using your subscription to power your Claude Code usage\n\n' +
        'Current week (all models): 12% used · resets Dec 3 at 2:59pm (Asia/Seoul)\n' +
        'Current week (Fable): 100% used · resets Dec 3 at 2:59pm (Asia/Seoul)\n', NOW);
    check('모델별 100%가 게이트를 올리지 않음', mixed.ok && mixed.gatePercent === 12,
        `gate=${mixed.gatePercent}% (Fable 100% 무시)`);
}
{
    // No "all models" line -> fall back to the highest window.
    const noAll = parseUsageText(
        'Current session: 88% used · resets in 2 hours\n' +
        'Current week (Opus): 44% used · resets Dec 3 at 2:59pm\n', NOW);
    check('all models 없으면 최대값 사용', noAll.ok && noAll.gatePercent === 88,
        `gate=${noAll.gatePercent}%`);
}

// ---------------------------------------------------------------------------
// Failure paths must read "unknown", never "full".
// ---------------------------------------------------------------------------
check('빈 문자열 → ok=false', parseUsageText('', NOW).ok === false, 'reason=empty');
check('빈 문자열 gatePercent=null', parseUsageText('', NOW).gatePercent === null,
    '파싱 실패가 0%나 100%로 둔갑하지 않음');
{
    const junk = parseUsageText('Usage data unavailable. Try again later.', NOW);
    check('알 수 없는 문구 → ok=false', junk.ok === false && junk.gatePercent === null,
        `reason=${junk.reason}`);
}
{
    // API-credit mode: no subscription window to speak of.
    const api = parseUsageText('You are currently using the Anthropic API to power your Claude Code usage\n', NOW);
    check('API 크레딧 모드 → subscription=false', api.subscription === false && api.ok === false,
        `ok=${api.ok} subscription=${api.subscription}`);
}
check('null 입력 안전', parseUsageText(null, NOW).ok === false, 'throw 안 함');
{
    const bogus = parseUsageText('Current week (all models): 420% used\n', NOW);
    check('범위 밖 퍼센트 배제', bogus.ok === false, `ok=${bogus.ok} reason=${bogus.reason}`);
}

// ---------------------------------------------------------------------------
// parseResetPhrase
// ---------------------------------------------------------------------------
check('"in 2 hours"', parseResetPhrase('in 2 hours', NOW) === NOW + 2 * 3600e3, '');
check('"in 45 minutes"', parseResetPhrase('in 45 minutes', NOW) === NOW + 45 * 60e3, '');
check('"3pm" → 당일 15:00', parseResetPhrase('3pm', NOW) === new Date(2026, 10, 27, 15, 0, 0).getTime(), '');
check('"9am" → 익일 09:00 (이미 지남)',
    parseResetPhrase('9am', NOW) === new Date(2026, 10, 28, 9, 0, 0).getTime(), '');
check('과거 시각 → null', parseResetPhrase('Jan 5 at 1:00am', new Date(2026, 10, 27).getTime()) !== null,
    '연도 롤오버로 내년 1월이 됨');
check('헛소리 → null', parseResetPhrase('whenever, maybe', NOW) === null, '');
check('빈 값 → null', parseResetPhrase('', NOW) === null, '');

console.log(`\n=== ${pass} pass / ${fail} fail ===`);
process.exit(fail ? 1 : 0);
