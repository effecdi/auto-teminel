// agent/usage-limit.js
// Classifies a Claude CLI failure so we only pay for an API fallback when the
// cause is actually an exhausted SUBSCRIPTION usage limit.
//
// WHY THIS IS CAREFUL: a false positive costs real money (the API path bills per
// token). So NOT_LIMIT_PATTERNS are checked FIRST and always win. In particular
// the 400 this app actually hit —
//   "Claude Code 2.1.50 does not support this model; version 2.1.280 or newer
//    is required"
// — must NEVER trigger a paid fallback.
//
// IMPORTANT: the exact wording the Claude Code CLI prints on limit exhaustion is
// NOT VERIFIED in this repo. The positive patterns below are plausible
// candidates and are deliberately easy to extend. Whenever a failure comes back
// as reason 'unknown' the caller logs the RAW stderr so the real wording can be
// added here.
//
// No repo dependencies -> this module can never participate in a require cycle.

// ---- Negative patterns: checked FIRST, they always win. ----
const NOT_LIMIT_PATTERNS = [
    // CLI too old for the requested model. Real failure already seen in this app.
    { re: /does not support this model/i, reason: 'cli-version' },
    { re: /version\s+[\d.]+\s+or\s+newer\s+is\s+required/i, reason: 'cli-version' },
    { re: /claude_code_version_too_old/i, reason: 'cli-version' },
    // Malformed request / bad flags — not a quota problem.
    { re: /invalid_request_error/i, reason: 'bad-request' },
    { re: /unknown option|unrecognized argument|unknown argument/i, reason: 'bad-args' },
    // Binary missing / not executable.
    { re: /ENOENT|command not found|not found: claude|spawn claude/i, reason: 'cli-missing' },
    // Auth, not quota. Deliberately NOT a fallback trigger: silently billing on
    // an auth hiccup is the worst failure mode.
    { re: /\/login\b|run\s+`?claude\s+login|not\s+logged\s*in|please\s+log\s*in/i, reason: 'auth' },
    { re: /authentication_error|invalid\s+api\s+key|oauth\s+token\s+(?:has\s+)?expired|credentials?\s+(?:expired|not\s+found)/i, reason: 'auth' },
    // Transport problems — retrying on the API would likely fail the same way.
    { re: /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ECONNRESET|socket hang up|getaddrinfo|self[- ]signed certificate|unable to verify/i, reason: 'network' },
    { re: /EACCES|EPERM|permission denied/i, reason: 'permission' },
];

// ---- Positive patterns: subscription usage / quota exhaustion. ----
const LIMIT_PATTERNS = [
    /claude\s+(?:ai\s+)?usage\s+limit\s+reached/i,
    /usage\s+limit/i,
    /(?:weekly|daily|5-?hour|session)\s+limit/i,
    /limit\s+reached/i,
    /you(?:'ve|\s+have)\s+(?:reached|hit|exceeded)\s+(?:your|the)/i,
    /out\s+of\s+(?:credits|usage|capacity)/i,
    /\bresets?\s+(?:at|in|on)\b/i,
    /rate[\s_-]?limit(?:ed|_error)?/i,
    /too\s+many\s+requests/i,
    /\bquota\b|insufficient\s+quota/i,
    /upgrade\s+(?:to|your)\s+(?:claude\s+)?(?:pro|max|plan)/i,
    /\b429\b/,
    /overloaded_error/i,
];

// The CLI's own generated answer is the least trustworthy source (Claude can
// legitimately *talk about* rate limits). Only trust it when the run failed AND
// the text is short enough to be a bare status line rather than a real answer.
const MAX_SELF_REPORTED_TEXT = 500;

// Sanity bound for a parsed reset time.
const MAX_AHEAD_MS = 14 * 24 * 60 * 60 * 1000;

function matchNotLimit(text) {
    for (const p of NOT_LIMIT_PATTERNS) if (p.re.test(text)) return p;
    return null;
}

function matchLimit(text) {
    for (const re of LIMIT_PATTERNS) if (re.test(text)) return re;
    return null;
}

/**
 * Extract when the limit resets. Returns epoch ms, or null if nothing usable.
 *   1. `...reached|1764259200`   pipe + epoch (seconds or ms)
 *   2. ISO-8601 timestamp
 *   3. "resets at 3pm" / "resets at 15:00" -> next local occurrence
 *   4. "try again in 2 hours"
 * Must be in the future and at most MAX_AHEAD_MS out, else null.
 */
function parseResetAt(text, now = Date.now()) {
    const ok = (ms) => (Number.isFinite(ms) && ms > now && ms - now <= MAX_AHEAD_MS) ? ms : null;

    let m = /\|\s*(\d{10,13})\b/.exec(text);
    if (m) {
        const n = Number(m[1]);
        const r = ok(n < 1e12 ? n * 1000 : n);
        if (r) return r;
    }

    m = /(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)/.exec(text);
    if (m) {
        const r = ok(Date.parse(m[1]));
        if (r) return r;
    }

    m = /resets?\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(text);
    if (m) {
        let h = Number(m[1]);
        const min = Number(m[2] || 0);
        const ap = (m[3] || '').toLowerCase();
        if (ap === 'pm' && h < 12) h += 12;
        if (ap === 'am' && h === 12) h = 0;
        const d = new Date(now);
        d.setHours(h, min, 0, 0);
        if (d.getTime() <= now) d.setDate(d.getDate() + 1);
        const r = ok(d.getTime());
        if (r) return r;
    }

    m = /\bin\s+(\d{1,3})\s*(second|minute|min|hour|hr)s?\b/i.exec(text);
    if (m) {
        const n = Number(m[1]);
        const u = m[2].toLowerCase();
        const mult = u.startsWith('sec') ? 1000 : u.startsWith('min') ? 60000 : 3600000;
        const r = ok(now + n * mult);
        if (r) return r;
    }

    return null;
}

/**
 * Classify a finished CLI run.
 * @param {object} d
 * @param {number|null} [d.exitCode]       process exit code (null if it never ran)
 * @param {string} [d.stderr]              accumulated stderr
 * @param {string} [d.message]             Error.message, if we only have that
 * @param {string} [d.text]                text the CLI produced (least trusted)
 * @param {boolean} [d.sawErrorResult]     a stream-json {type:'result',is_error:true} was seen
 * @param {string} [d.resultSubtype]       subtype from the result event
 * @returns {{isUsageLimit:boolean, reason:string, resetAt:number|null, matched:string|null, raw:string}}
 */
function classifyCliFailure(d = {}) {
    const stderr = String(d.stderr || '');
    const message = String(d.message || '');
    const text = String(d.text || '');
    const subtype = String(d.resultSubtype || '');
    const exitCode = (typeof d.exitCode === 'number') ? d.exitCode : null;

    const textIsTrustworthy =
        ((exitCode !== null && exitCode !== 0) || d.sawErrorResult === true) &&
        text.length > 0 && text.length <= MAX_SELF_REPORTED_TEXT;

    const haystack = [stderr, message, subtype, textIsTrustworthy ? text : ''].join('\n');
    const raw = haystack.trim();

    const neg = matchNotLimit(haystack);
    if (neg) {
        return { isUsageLimit: false, reason: neg.reason, resetAt: null, matched: String(neg.re), raw };
    }

    const pos = matchLimit(haystack);
    if (pos) {
        return { isUsageLimit: true, reason: 'usage-limit', resetAt: parseResetAt(haystack), matched: String(pos), raw };
    }

    if (/timeout|타임아웃/i.test(haystack)) {
        return { isUsageLimit: false, reason: 'timeout', resetAt: null, matched: null, raw };
    }

    return { isUsageLimit: false, reason: 'unknown', resetAt: null, matched: null, raw };
}

module.exports = {
    classifyCliFailure,
    parseResetAt,
    matchLimit,
    matchNotLimit,
    LIMIT_PATTERNS,
    NOT_LIMIT_PATTERNS,
    MAX_SELF_REPORTED_TEXT,
};
