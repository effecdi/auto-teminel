// agent/usage-meter.js
// Reads the Claude *subscription* usage percentage by running the CLI's built-in
// `/usage` slash command in print mode.
//
// WHY THIS AND NOT SOMETHING NICER: there is no public quota API, no CLI
// `usage` subcommand, and no file under ~/.claude or ~/.claude.json that carries
// the subscription window. The stream-json `result` event only reports what a
// single request consumed (total_cost_usd + token counts) — the numerator, never
// the denominator. `claude -p "/usage" --output-format json` is the only source
// found that reports the percentage and reset time.
//
// COST: zero. Verified on 2026-11-27 — the result event came back with
// total_cost_usd: 0, num_turns: 0, all token counts 0, duration_api_ms: 0 and
// local_command: "usage". It is handled client-side, so polling is free.
//
// FRAGILITY, STATED PLAINLY: this parses human-readable CLI output. A wording
// change upstream breaks the reading. Every failure path therefore returns
// ok:false and callers must treat that as "unknown", never as "limit reached" —
// an unparsed reading must not be able to route work onto the paid API.
//
// No repo dependencies -> cannot participate in a require cycle.

const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

/** How long a reading stays fresh before a poll will re-run the CLI. */
const DEFAULT_TTL_MS = 10 * 60 * 1000; // 10 min
/** Hard stop for the child process. Measured ~2.5s; this is slack for cold starts. */
const DEFAULT_TIMEOUT_MS = 30 * 1000;

/**
 * Matches a usage-window line, e.g.
 *   "Current week (all models): 43% used · resets Dec 3 at 2:59pm (Asia/Seoul)"
 *
 * The `: NN% used` shape is what keeps the "What's contributing to your usage?"
 * block out — those lines read "  59%  Check which models..." with no colon and
 * no "used", so they can't be mistaken for a quota window.
 */
const WINDOW_RE = /^[ \t]*([^\n:]{1,60}?):[ \t]*(\d{1,3})%[ \t]*used\b(.*)$/gim;

/** "· resets Dec 3 at 2:59pm (Asia/Seoul)" -> when + tz */
const RESET_RE = /resets?\s+(.+?)\s*(?:\(([^)]+)\))?\s*$/i;

const MONTHS = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

/**
 * Best-effort epoch ms for a reset phrase. Display always uses the raw string,
 * so returning null here costs nothing.
 *
 * Note: the timezone in parentheses is ignored — it has been the local zone in
 * every observed sample, and guessing an offset would be worse than admitting
 * the value is approximate.
 *
 * @param {string} phrase e.g. "Dec 3 at 2:59pm"
 * @param {number} [now]
 * @returns {number|null} epoch ms, or null when unparseable / implausible
 */
function parseResetPhrase(phrase, now = Date.now()) {
    if (!phrase) return null;
    const s = String(phrase).trim();

    // "in 2 hours" / "in 45 minutes"
    const rel = s.match(/^in\s+(\d+)\s*(minute|min|hour|hr|day)s?/i);
    if (rel) {
        const n = parseInt(rel[1], 10);
        const unit = rel[2].toLowerCase();
        const mult = unit.startsWith('min') ? 60e3 : unit.startsWith('day') ? 86400e3 : 3600e3;
        return plausible(now + n * mult, now);
    }

    // "Dec 3 at 2:59pm" / "Dec 3, 2026 at 2:59 pm" / "Dec 3"
    const abs = s.match(
        /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:\s*,\s*(\d{4}))?(?:\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?/i
    );
    if (abs) {
        const mon = MONTHS[abs[1].slice(0, 3).toLowerCase()];
        if (mon === undefined) return null;
        const day = parseInt(abs[2], 10);
        let hour = abs[4] === undefined ? 0 : parseInt(abs[4], 10);
        const min = abs[5] === undefined ? 0 : parseInt(abs[5], 10);
        const ampm = abs[6] ? abs[6].toLowerCase() : '';
        if (ampm === 'pm' && hour < 12) hour += 12;
        if (ampm === 'am' && hour === 12) hour = 0;

        const ref = new Date(now);
        let year = abs[3] ? parseInt(abs[3], 10) : ref.getFullYear();
        let t = new Date(year, mon, day, hour, min, 0, 0).getTime();
        // No year given and the date already passed -> it means next year.
        if (!abs[3] && t < now - 86400e3) t = new Date(year + 1, mon, day, hour, min, 0, 0).getTime();
        return plausible(t, now);
    }

    // "3pm" / "14:30" -> next occurrence
    const clock = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
    if (clock) {
        let hour = parseInt(clock[1], 10);
        const min = clock[2] === undefined ? 0 : parseInt(clock[2], 10);
        const ampm = clock[3] ? clock[3].toLowerCase() : '';
        if (ampm === 'pm' && hour < 12) hour += 12;
        if (ampm === 'am' && hour === 12) hour = 0;
        const d = new Date(now);
        d.setHours(hour, min, 0, 0);
        let t = d.getTime();
        if (t <= now) t += 86400e3;
        return plausible(t, now);
    }

    return null;
}

/** Reject anything in the past or absurdly far out, so bad parses become null. */
function plausible(t, now) {
    if (!Number.isFinite(t)) return null;
    if (t <= now) return null;
    if (t - now > 60 * 86400e3) return null; // > 60 days
    return t;
}

/**
 * Parse the text body of `/usage`.
 *
 * @param {string} text
 * @param {number} [now]
 * @returns {{ok: boolean, reason?: string, subscription: boolean,
 *            windows: Array<{label: string, kind: string, percent: number,
 *                            resetsRaw: string, resetsAt: number|null, tz: string}>,
 *            gatePercent: number|null, gateLabel: string, gateResetsRaw: string,
 *            gateResetsAt: number|null, raw: string}}
 */
function parseUsageText(text, now = Date.now()) {
    const raw = String(text == null ? '' : text);
    const out = {
        ok: false,
        subscription: /using your subscription/i.test(raw),
        windows: [],
        gatePercent: null,
        gateLabel: '',
        gateResetsRaw: '',
        gateResetsAt: null,
        raw: raw.slice(0, 2000),
    };

    if (!raw.trim()) {
        out.reason = 'empty';
        return out;
    }

    WINDOW_RE.lastIndex = 0;
    let m;
    while ((m = WINDOW_RE.exec(raw)) !== null) {
        const label = m[1].trim();
        const percent = parseInt(m[2], 10);
        if (!Number.isFinite(percent) || percent < 0 || percent > 100) continue;

        const tail = (m[3] || '').replace(/^\s*[·•\-|]\s*/, '').trim();
        const rm = tail.match(RESET_RE);
        const resetsRaw = rm ? rm[1].trim() : '';
        const tz = rm && rm[2] ? rm[2].trim() : '';

        out.windows.push({
            label,
            // 'all' = the window that gates every model. A model-specific window
            // at 100% must not preempt work on a different model.
            kind: /all\s+models/i.test(label) ? 'all' : 'model',
            percent,
            resetsRaw,
            resetsAt: parseResetPhrase(resetsRaw, now),
            tz,
        });
    }

    if (!out.windows.length) {
        out.reason = 'no-windows';
        return out;
    }

    // Prefer the "all models" window. Without one, fall back to the highest
    // reported window so the gate still errs toward "nearly full".
    const all = out.windows.find(w => w.kind === 'all');
    const gate = all || out.windows.reduce((a, b) => (b.percent > a.percent ? b : a));
    out.gatePercent = gate.percent;
    out.gateLabel = gate.label;
    out.gateResetsRaw = gate.resetsRaw;
    out.gateResetsAt = gate.resetsAt;
    out.ok = true;
    return out;
}

/** Same PATH/locale handling as ai-clients.js, so the same `claude` is found. */
function buildEnv() {
    const cleanEnv = { ...process.env };
    delete cleanEnv.CLAUDECODE;
    const extraPaths = [
        '/usr/local/bin',
        '/opt/homebrew/bin',
        path.join(os.homedir(), '.local', 'bin'),
        path.join(os.homedir(), '.claude', 'local', 'bin'),
        '/usr/bin', '/bin',
    ];
    const pathSet = new Set((cleanEnv.PATH || '').split(':'));
    for (const p of extraPaths) pathSet.add(p);
    cleanEnv.PATH = [...pathSet].join(':');
    const utf8 = /UTF-?8$/i.test(cleanEnv.LANG || '') ? cleanEnv.LANG : 'en_US.UTF-8';
    cleanEnv.LANG = utf8; cleanEnv.LC_ALL = utf8; cleanEnv.LC_CTYPE = utf8;
    // Blanked to force subscription (OAuth) auth, matching every other call site.
    // Reading the subscription meter through an API key would report nothing.
    cleanEnv.ANTHROPIC_API_KEY = '';
    return cleanEnv;
}

/**
 * Run `claude -p "/usage" --output-format json` once.
 * @param {{timeoutMs?: number}} [opts]
 * @returns {Promise<object>} a parseUsageText() result, plus checkedAt/durationMs
 */
function runUsageProbe(opts = {}) {
    const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
    const startedAt = Date.now();

    return new Promise((resolve) => {
        const fail = (reason, detail) => resolve({
            ok: false, reason, detail: detail ? String(detail).slice(0, 400) : '',
            subscription: false, windows: [], gatePercent: null,
            gateLabel: '', gateResetsRaw: '', gateResetsAt: null, raw: '',
            checkedAt: Date.now(), durationMs: Date.now() - startedAt,
        });

        let proc;
        try {
            proc = spawn('claude', ['-p', '/usage', '--output-format', 'json'], {
                cwd: os.homedir(),
                env: buildEnv(),
                stdio: ['pipe', 'pipe', 'pipe'],
            });
        } catch (e) {
            return fail('spawn-failed', e && e.message);
        }

        let stdout = '';
        let stderr = '';
        let settled = false;
        const finish = (v) => { if (!settled) { settled = true; resolve(v); } };
        const finishFail = (r, d) => { if (!settled) { settled = true; fail(r, d); } };

        const timer = setTimeout(() => {
            try { proc.kill('SIGTERM'); } catch (_) {}
            finishFail('timeout', `${timeoutMs}ms 초과`);
        }, timeoutMs);

        proc.stdout.on('data', (d) => { stdout += d.toString(); });
        proc.stderr.on('data', (d) => { stderr += d.toString(); });
        proc.on('error', (e) => { clearTimeout(timer); finishFail('spawn-error', e && e.message); });

        proc.on('close', (code) => {
            clearTimeout(timer);
            if (settled) return;
            if (code !== 0) return finishFail('exit-' + code, stderr || stdout);

            let body = '';
            try {
                const j = JSON.parse(stdout.trim());
                if (j && j.is_error) return finishFail('cli-error', j.result || stderr);
                body = typeof j.result === 'string' ? j.result : '';
            } catch (e) {
                // Not JSON — treat the raw stdout as the body rather than giving up,
                // since the text is what we actually need.
                body = stdout;
            }

            const parsed = parseUsageText(body);
            parsed.checkedAt = Date.now();
            parsed.durationMs = Date.now() - startedAt;
            if (!parsed.ok) parsed.detail = (stderr || '').slice(0, 400);
            finish(parsed);
        });

        // `-p` reads the prompt from argv, but the CLI still waits on stdin.
        try { proc.stdin.end(); } catch (_) {}
    });
}

// ---- cache -----------------------------------------------------------------

let _cached = null;      // last result (ok or not)
let _inflight = null;    // dedupes concurrent callers

/**
 * Cached read. Never throws.
 * @param {{force?: boolean, ttlMs?: number, timeoutMs?: number}} [opts]
 */
async function readUsage(opts = {}) {
    const ttl = opts.ttlMs === undefined ? DEFAULT_TTL_MS : opts.ttlMs;
    if (!opts.force && _cached && Date.now() - _cached.checkedAt < ttl) {
        return { ..._cached, cached: true };
    }
    if (_inflight) return _inflight;

    _inflight = runUsageProbe(opts)
        .then((res) => {
            // Keep the last good reading if this probe failed, but mark it stale
            // so callers can tell. A failed probe must never look like 100%.
            if (res.ok || !_cached) _cached = res;
            else _cached = { ..._cached, lastProbeFailed: res.reason };
            return { ..._cached, cached: false };
        })
        .catch((e) => ({
            ok: false, reason: 'unexpected', detail: String(e && e.message || e),
            subscription: false, windows: [], gatePercent: null,
            gateLabel: '', gateResetsRaw: '', gateResetsAt: null, raw: '',
            checkedAt: Date.now(), cached: false,
        }))
        .finally(() => { _inflight = null; });

    return _inflight;
}

/** Last reading without touching the CLI. null when never read. */
function peekUsage() {
    return _cached ? { ..._cached, cached: true } : null;
}

/** Drop the cache (used after a manual refresh request). */
function resetUsageCache() { _cached = null; }

module.exports = {
    readUsage,
    peekUsage,
    resetUsageCache,
    runUsageProbe,
    parseUsageText,
    parseResetPhrase,
    DEFAULT_TTL_MS,
    DEFAULT_TIMEOUT_MS,
};
