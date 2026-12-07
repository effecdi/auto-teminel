// agent/fallback-runtime.js
// Holds the injected electron-store + a broadcast fn, and owns the CLI cooldown
// state for the usage-limit -> API fallback.
//
// WHY INJECTION: debate-engine.js and the streamClaude wrapper are deep call
// sites with no store access. main.js calls initFallbackRuntime() once at
// startup, matching the agent-ipc.register({...}) convention.
//
// FAIL-SAFE: until initialised, every accessor degrades to "fallback disabled",
// so nothing can accidentally bill.
//
// No repo dependencies -> cannot participate in a require cycle.

const STORE_KEY_UNTIL = 'claudeCliLimitUntil';   // epoch ms
const STORE_KEY_REASON = 'claudeCliLimitReason';
const STORE_KEY_RAW = 'claudeCliLimitRaw';
// Percentage of the subscription window at which work moves to the API
// *before* the CLI starts failing.
const STORE_KEY_THRESHOLD = 'usageFallbackThreshold';

// Not 100: at 100 the CLI is already erroring, which is what the reactive path
// already handles. Pre-empting slightly early is the whole point.
const DEFAULT_THRESHOLD = 95;
const MIN_THRESHOLD = 50;   // below this, pre-empting would burn money for no reason
// A reading older than this does not gate anything. The poller refreshes every
// 10 min, so a stale reading means polling broke — and a broken poller must not
// be able to route work onto the paid API.
const USAGE_STALE_MS = 30 * 60 * 1000;

// Used when the limit message carries no parseable reset time.
const DEFAULT_COOLDOWN_MS = 30 * 60 * 1000;      // 30 min
// Clamp for parsed reset times, so a bogus far-future value can't disable the
// CLI (and keep billing) for days.
const MAX_COOLDOWN_MS = 6 * 60 * 60 * 1000;      // 6 h

let _store = null;
let _broadcast = () => {};
let _memUntil = 0; // mirror, so a missing store still cools down within a session
// Last usage reading. Memory-only on purpose: a reading persisted across a
// restart could pre-empt the CLI using hours-old data. The poller re-reads at
// startup, and until it does, nothing pre-empts.
let _usage = null;
let _preemptAnnouncedFor = -1; // throttles the "switched to API" notice to once per percent

/**
 * Inject dependencies. Safe to call once at startup.
 * @param {{store: object, broadcast: (channel: string, msg: object) => void}} deps
 */
function initFallbackRuntime({ store, broadcast } = {}) {
    _store = store || null;
    if (typeof broadcast === 'function') _broadcast = broadcast;
    // Reset the in-memory mirror: on init the persisted store value is the only
    // source of truth, so a stale cooldown can't leak in.
    _memUntil = 0;
    _usage = null;
    _preemptAnnouncedFor = -1;
    return { ok: !!_store };
}

function getSetting(key, dflt) {
    if (!_store) return dflt;
    try {
        const v = _store.get(key, dflt);
        return v === undefined ? dflt : v;
    } catch (_) {
        return dflt;
    }
}

/**
 * The real cost gate. apiFallbackEnabled defaults to true (user decision), so in
 * practice the deciding factor is whether an API key is actually set.
 */
function isFallbackEnabled() {
    if (!_store) return false;
    if (getSetting('apiFallbackEnabled', true) !== true) return false;
    if (!getSetting('anthropicApiKey', '')) return false;
    // Already on the API path — there is nothing to fall back to.
    if (getSetting('claudeMode', 'cli') === 'api') return false;
    return true;
}

/**
 * "API만" mode chosen in settings (claudeMode === 'api') AND a key is stored.
 * Without a key this is false, so the request stays on the free CLI and
 * nothing can bill.
 */
function isApiModeActive() {
    if (!_store) return false;
    if (getSetting('claudeMode', 'cli') !== 'api') return false;
    return !!getSetting('anthropicApiKey', '');
}

/** claudeMode === 'api' was chosen but no key is stored (request stays on CLI). */
function isApiModeMissingKey() {
    if (!_store) return false;
    return getSetting('claudeMode', 'cli') === 'api' && !getSetting('anthropicApiKey', '');
}

function getApiKey() { return getSetting('anthropicApiKey', ''); }
function getApiModel() { return getSetting('claudeApiModel', '') || undefined; }

/**
 * Epoch ms the CLI is considered unusable until (0 = usable).
 * Self-expiring on read.
 */
function getCooldownUntil() {
    const persisted = Number(getSetting(STORE_KEY_UNTIL, 0)) || 0;
    const until = Math.max(persisted, _memUntil);
    if (until && until <= Date.now()) {
        clearCooldown('expired');
        return 0;
    }
    return until;
}

function isCoolingDown() { return getCooldownUntil() > Date.now(); }

/**
 * Record that the subscription limit was hit. Persisted so an app restart during
 * the limit window doesn't re-probe a known-exhausted CLI.
 * @param {{reason?: string, resetAt?: number|null, raw?: string}} cls
 * @returns {number} epoch ms the cooldown runs until
 */
function noteUsageLimit(cls) {
    const now = Date.now();
    let until = (cls && cls.resetAt) ? cls.resetAt : now + DEFAULT_COOLDOWN_MS;
    if (until - now > MAX_COOLDOWN_MS) until = now + MAX_COOLDOWN_MS;
    _memUntil = until;
    if (_store) {
        try {
            _store.set(STORE_KEY_UNTIL, until);
            _store.set(STORE_KEY_REASON, (cls && cls.reason) || 'usage-limit');
            _store.set(STORE_KEY_RAW, String((cls && cls.raw) || '').slice(0, 600));
        } catch (_) {}
    }
    return until;
}

function clearCooldown(why = 'manual') {
    _memUntil = 0;
    if (_store) {
        try {
            _store.set(STORE_KEY_UNTIL, 0);
            _store.set(STORE_KEY_REASON, '');
        } catch (_) {}
    }
    console.log(`[fallback] cooldown cleared (${why})`);
}

// ---- proactive usage threshold ---------------------------------------------

/** Configured threshold, clamped so a bad value can't make every request paid. */
function getUsageThreshold() {
    const n = Number(getSetting(STORE_KEY_THRESHOLD, DEFAULT_THRESHOLD));
    if (!Number.isFinite(n)) return DEFAULT_THRESHOLD;
    return Math.min(100, Math.max(MIN_THRESHOLD, Math.round(n)));
}

/**
 * Store the latest reading from agent/usage-meter.
 * @param {object|null} reading a parseUsageText() result
 */
function noteUsageReading(reading) {
    if (!reading || typeof reading !== 'object') return _usage;
    // Only a successfully parsed subscription reading is worth keeping; anything
    // else is "unknown" and must not gate.
    _usage = {
        ok: reading.ok === true,
        subscription: reading.subscription === true,
        percent: Number.isFinite(reading.gatePercent) ? reading.gatePercent : null,
        label: reading.gateLabel || '',
        resetsRaw: reading.gateResetsRaw || '',
        resetsAt: reading.gateResetsAt || null,
        windows: Array.isArray(reading.windows) ? reading.windows : [],
        checkedAt: reading.checkedAt || Date.now(),
        reason: reading.reason || '',
        lastProbeFailed: reading.lastProbeFailed || '',
    };
    if (_usage.percent === null || _usage.percent < getUsageThreshold()) {
        // Dropped back under the line (new window, or threshold raised) — allow
        // the notice to fire again next time.
        _preemptAnnouncedFor = -1;
    }
    return _usage;
}

/** Last reading, or null. */
function getUsageReading() { return _usage ? { ..._usage } : null; }

function usageIsFresh() {
    return !!_usage && (Date.now() - _usage.checkedAt) < USAGE_STALE_MS;
}

/**
 * Should the CLI be skipped because the subscription window is (nearly) full?
 *
 * Every uncertain input answers "no". An unreadable meter, a stale reading, a
 * non-subscription account or a missing key all mean "keep using the CLI",
 * because the reactive path already catches a real limit error and guessing
 * wrong here costs real money.
 *
 * @returns {{preempt: boolean, percent: number|null, threshold: number, why: string}}
 */
function evaluatePreempt() {
    const threshold = getUsageThreshold();
    const base = { preempt: false, percent: _usage ? _usage.percent : null, threshold };

    if (!isFallbackEnabled()) return { ...base, why: 'fallback-disabled' };
    if (!_usage) return { ...base, why: 'no-reading' };
    if (!_usage.ok) return { ...base, why: 'unreadable:' + (_usage.reason || '?') };
    if (!_usage.subscription) return { ...base, why: 'not-subscription' };
    if (!usageIsFresh()) return { ...base, why: 'stale-reading' };
    if (_usage.percent === null) return { ...base, why: 'no-percent' };
    if (_usage.percent < threshold) return { ...base, why: 'under-threshold' };
    return { ...base, preempt: true, why: 'at-threshold' };
}

function shouldPreemptCli() { return evaluatePreempt().preempt; }

/**
 * True the first time a given percent crosses the line, so the user is told
 * once instead of on every request inside the window.
 */
function claimPreemptNotice() {
    const ev = evaluatePreempt();
    if (!ev.preempt) return false;
    if (_preemptAnnouncedFor === ev.percent) return false;
    _preemptAnnouncedFor = ev.percent;
    return true;
}

/** Snapshot for the settings UI / IPC. Never includes the API key itself. */
function state() {
    const until = getCooldownUntil();
    return {
        apiFallbackEnabled: getSetting('apiFallbackEnabled', true) === true,
        hasAnthropicApiKey: !!getSetting('anthropicApiKey', ''),
        claudeMode: getSetting('claudeMode', 'cli'),
        cooldownUntil: until,
        coolingDown: until > Date.now(),
        reason: getSetting(STORE_KEY_REASON, ''),
        raw: getSetting(STORE_KEY_RAW, ''),
        effective: isFallbackEnabled(),
        usageThreshold: getUsageThreshold(),
        usage: getUsageReading(),
        usageFresh: usageIsFresh(),
        preempt: evaluatePreempt(),
    };
}

function notifyFallback(payload) {
    try { _broadcast('ai.backendFallback', payload); } catch (_) {}
}

module.exports = {
    initFallbackRuntime,
    isFallbackEnabled,
    isApiModeActive,
    isApiModeMissingKey,
    getApiKey,
    getApiModel,
    isCoolingDown,
    getCooldownUntil,
    noteUsageLimit,
    clearCooldown,
    state,
    notifyFallback,
    getUsageThreshold,
    noteUsageReading,
    getUsageReading,
    evaluatePreempt,
    shouldPreemptCli,
    claimPreemptNotice,
    DEFAULT_COOLDOWN_MS,
    MAX_COOLDOWN_MS,
    DEFAULT_THRESHOLD,
    MIN_THRESHOLD,
    USAGE_STALE_MS,
    STORE_KEY_UNTIL,
    STORE_KEY_REASON,
    STORE_KEY_RAW,
    STORE_KEY_THRESHOLD,
};
