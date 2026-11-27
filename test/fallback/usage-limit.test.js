const u = require(require('path').join(__dirname,'../../agent/usage-limit'));

const nowSec = Math.floor(Date.now() / 1000);
const cases = [
    ['한도+에포크',       { stderr: 'Claude AI usage limit reached|' + (nowSec + 7200), exitCode: 1 }, true, 'usage-limit', true],
    ['weekly+resets at',  { stderr: "You've reached your weekly limit. Resets at 3pm.", exitCode: 1 }, true, 'usage-limit', true],
    ['429 rate_limit',    { stderr: '429 rate_limit_error: too many requests', exitCode: 1 }, true, 'usage-limit', false],
    ['insufficient quota',{ stderr: 'Error: insufficient quota', exitCode: 1 }, true, 'usage-limit', false],
    ['ISO reset',         { stderr: 'usage limit reached, resets 2026-11-28T09:00:00Z', exitCode: 1 }, true, 'usage-limit', true],
    ['try again in 2h',   { stderr: 'Usage limit reached. Try again in 2 hours.', exitCode: 1 }, true, 'usage-limit', true],
    ['버전에러(가드)',    { stderr: 'API Error: 400 Claude Code 2.1.50 does not support this model; version 2.1.280 or newer is required', exitCode: 1 }, false, 'cli-version', false],
    ['ENOENT',            { message: 'spawn claude ENOENT', exitCode: null }, false, 'cli-missing', false],
    ['login',             { stderr: 'Please run /login to authenticate', exitCode: 1 }, false, 'auth', false],
    ['network',           { stderr: 'getaddrinfo ENOTFOUND api.anthropic.com', exitCode: 1 }, false, 'network', false],
    ['timeout',           { message: 'Claude 응답 타임아웃 (120초 동안 응답 없음)', exitCode: null }, false, 'timeout', false],
    ['정상답변4KB',       { text: 'rate limit 에 대해 설명하면 '.repeat(200), exitCode: 0 }, false, 'unknown', false],
    ['400+usage limit',   { stderr: 'invalid_request_error: usage limit', exitCode: 1 }, false, 'bad-request', false],
    ['미지문구',          { stderr: 'Sorry, you are all out of pizza for today', exitCode: 1 }, false, 'unknown', false],
    // result 이벤트로 한도가 온 경우 (조용히 틀린 답 케이스)
    ['result is_error',   { text: 'Claude AI usage limit reached|' + (nowSec + 3600), sawErrorResult: true, exitCode: 1 }, true, 'usage-limit', true],
    // 과거 에포크는 무효여야 함
    ['과거 에포크',       { stderr: 'usage limit reached|1000000000', exitCode: 1 }, true, 'usage-limit', false],
];

let pass = 0, fail = 0;
for (const [name, input, expLimit, expReason, expReset] of cases) {
    const r = u.classifyCliFailure(input);
    const ok = r.isUsageLimit === expLimit
        && r.reason === expReason
        && (expReset ? r.resetAt !== null : true);
    ok ? pass++ : fail++;
    const reset = r.resetAt ? new Date(r.resetAt).toISOString() : 'null';
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(18)} isLimit=${String(r.isUsageLimit).padEnd(5)} reason=${r.reason.padEnd(12)} resetAt=${reset}`);
    if (!ok) console.log(`      기대: isLimit=${expLimit} reason=${expReason} resetAt필요=${expReset}`);
}
console.log(`\n=== ${pass} pass / ${fail} fail ===`);
process.exit(fail ? 1 : 0);
