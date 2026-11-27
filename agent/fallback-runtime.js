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

// Used when the limit message carries no parseable reset time.
const DEFAULT_COOLDOWN_MS = 30 * 60 * 1000;      // 30 min
// Clamp for parsed reset times, so a bogus far-future value can't disable the
// CLI (and keep billing) for days.
const MAX_COOLDOWN_MS = 6 * 60 * 60 * 1000;      // 6 h

let _store = null;
let _broadcast = () => {};
let _memUntil = 0; // mirror, so a missing store still cools down within a session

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
    };
}

function notifyFallback(payload) {
    try { _broadcast('ai.backendFallback', payload); } catch (_) {}
}

module.exports = {
    initFallbackRuntime,
    isFallbackEnabled,
    getApiKey,
    getApiModel,
    isCoolingDown,
    getCooldownUntil,
    noteUsageLimit,
    clearCooldown,
    state,
    notifyFallback,
    DEFAULT_COOLDOWN_MS,
    MAX_COOLDOWN_MS,
    STORE_KEY_UNTIL,
    STORE_KEY_REASON,
    STORE_KEY_RAW,
};
