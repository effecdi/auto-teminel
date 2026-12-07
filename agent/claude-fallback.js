// agent/claude-fallback.js
// Drop-in replacement for ai-clients.streamClaude that continues the SAME
// request on the Anthropic API when — and only when — the Claude *subscription*
// usage limit is exhausted.
//
// Signature and return value are identical to streamClaude(history, callbacks,
// options) -> { abort() }, so call sites only swap the identifier.
//
// COST: the API path bills per token. Every gate lives in fallback-runtime
// (isFallbackEnabled requires an actual anthropicApiKey) and in usage-limit
// (negative patterns always win), so a non-limit failure can never reach it.
//
// REQUIRE-CYCLE AUDIT: this file -> ai-clients (one-way; ai-clients does not
// require this file), -> usage-limit (zero deps), -> fallback-runtime (zero
// deps), -> claude-api-provider (lazy, inside the fallback branch only).

const { streamClaude } = require('../ai-clients');
const { classifyCliFailure } = require('./usage-limit');
const rt = require('./fallback-runtime');

// One notice per app run when "API만" is selected without a key.
let _warnedApiModeNoKey = false;

const FALLBACK_MARKER =
    '\n\n---\n⚠️ 구독 사용량 한도에 도달해 Anthropic API 키로 전환합니다. (토큰당 과금)\n---\n\n';

/** Normalize the callback bag so missing handlers don't throw. */
function norm(callbacks) {
    const cb = callbacks || {};
    return {
        onToken: typeof cb.onToken === 'function' ? cb.onToken : () => {},
        onComplete: typeof cb.onComplete === 'function' ? cb.onComplete : () => {},
        onError: typeof cb.onError === 'function' ? cb.onError : () => {},
    };
}

/**
 * Log the raw stderr for failures we could not classify, so the real wording
 * can be added to usage-limit.js later instead of being guessed forever.
 */
function logUnknown(cls) {
    if (!cls || cls.reason !== 'unknown') return;
    const raw = String(cls.raw || '').slice(0, 1200);
    if (!raw.trim()) return;
    console.log('[fallback] 분류 실패 — 아래 원문을 usage-limit.js 패턴에 추가할 수 있음\nRAW >>>\n' + raw + '\n<<< RAW');
}

/**
 * @param {Array} history conversation array, as streamClaude takes it
 * @param {{onToken?:Function, onComplete?:Function, onError?:Function}} callbacks
 * @param {object} [options] forwarded verbatim to both backends
 * @returns {{abort: Function}}
 */
function streamClaudeWithFallback(history, callbacks, options = {}) {
    const cb = norm(callbacks);

    let settled = false;      // a terminal callback has already been delivered
    let aborted = false;
    let active = null;        // whichever backend handle is currently running
    let streamedChars = 0;    // tokens already shown to the user

    const handle = {
        abort() {
            aborted = true;
            if (active && typeof active.abort === 'function') {
                try { active.abort(); } catch (_) {}
            }
        },
    };

    const onToken = (text) => {
        if (aborted) return;
        streamedChars += String(text || '').length;
        cb.onToken(text);
    };

    const done = (fn) => {
        if (settled || aborted) return;
        settled = true;
        fn();
    };

    /**
     * Run the API backend for the same request. Only called once the limit is
     * confirmed AND rt.isFallbackEnabled() is true (so a key exists).
     */
    const goApi = (cls, opts = {}) => {
        const apiKey = rt.getApiKey();
        const until = opts.skipNote ? rt.getCooldownUntil() : rt.noteUsageLimit(cls);

        // "API만" mode is the user's own choice, not a fallback: no notice.
        if (!opts.silent) rt.notifyFallback({
            from: 'cli', to: 'api', reason: (cls && cls.reason) || 'usage-limit',
            resetAt: cls ? cls.resetAt : null, cooldownUntil: until,
            partialDiscarded: streamedChars > 0,
            quiet: !!opts.quiet,
            // Preempt passes a human-readable reason; the reactive path has only
            // the matched pattern to show.
            detail: opts.detail || (cls && cls.matched) || '',
        });

        // Only visible when tokens already streamed; normally streamedChars is 0
        // because streamClaude's onError only fires with an empty fullText.
        if (streamedChars > 0) onToken(FALLBACK_MARKER);

        const errPrefix = opts.errPrefix || 'API 폴백도 실패: ';
        let ClaudeApiProvider;
        try {
            // Lazy: keeps @anthropic-ai/sdk off the startup path.
            ClaudeApiProvider = require('./providers/claude-api-provider').ClaudeApiProvider;
        } catch (e) {
            return done(() => cb.onError(new Error(errPrefix + 'SDK 로드 불가 — ' + (e && e.message ? e.message : String(e)))));
        }

        const provider = new ClaudeApiProvider(apiKey, { model: rt.getApiModel() });
        try {
            active = provider.stream(history, {
                onToken,
                onComplete: (text) => done(() => cb.onComplete(text)),
                onError: (err) => done(() => cb.onError(new Error(
                    errPrefix + (err && err.message ? err.message : String(err))
                ))),
            }, options);
        } catch (e) {
            return done(() => cb.onError(new Error(errPrefix + (e && e.message ? e.message : String(e)))));
        }
    };

    // "API만" mode (settings > Claude 백엔드): the user chose the API for every
    // request, so the CLI is never spawned. Requires a stored key — without one,
    // isApiModeActive() is false and the request stays on the free CLI below.
    if (rt.isApiModeActive()) {
        goApi({ reason: 'mode-api', resetAt: null, matched: 'mode-api', raw: '' },
              { silent: true, skipNote: true, errPrefix: 'API 호출 실패: ' });
        return handle;
    }
    if (rt.isApiModeMissingKey() && !_warnedApiModeNoKey) {
        _warnedApiModeNoKey = true;
        console.warn('[fallback] claudeMode=api but no anthropicApiKey — using the subscription CLI');
        rt.notifyFallback({ from: 'api', to: 'cli', reason: 'mode-api-no-key',
            detail: '"API만" 모드인데 Anthropic API 키가 없어 구독 CLI로 처리합니다.' });
    }

    // Cooldown fast path: the CLI is known-exhausted, so don't pay a slow
    // re-failure for every request inside the limit window.
    if (rt.isCoolingDown() && rt.isFallbackEnabled()) {
        const until = rt.getCooldownUntil();
        console.log(`[fallback] cooldown active until ${new Date(until).toISOString()} — going straight to API`);
        goApi({ reason: 'usage-limit', resetAt: until, matched: 'cooldown', raw: rt.state().raw },
              { quiet: true, skipNote: true });
        return handle;
    }

    // Proactive fast path: the usage meter says the subscription window is
    // (nearly) full, so move over before the CLI starts erroring. No cooldown is
    // recorded here — the meter is the source of truth and it re-reads on a
    // timer, so when the window resets the CLI comes back on its own.
    const pre = rt.evaluatePreempt();
    if (pre.preempt) {
        console.log(`[fallback] usage ${pre.percent}% >= ${pre.threshold}% — going straight to API (preempt)`);
        const u = rt.getUsageReading() || {};
        goApi(
            { reason: 'usage-threshold', resetAt: u.resetsAt || null, matched: `${pre.percent}%/${pre.threshold}%`, raw: '' },
            {
                quiet: !rt.claimPreemptNotice(),
                skipNote: true,
                detail: `구독 사용량 ${pre.percent}% (임계값 ${pre.threshold}%) — API 키로 전환했습니다.`
                    + (u.resetsRaw ? ` 한도 초기화: ${u.resetsRaw}` : ''),
            }
        );
        return handle;
    }

    /**
     * Decide what to do with a CLI failure.
     * @returns {'taken'|'disabled'|null} 'taken' = the API took over (caller must
     *   stop), 'disabled' = confirmed limit but nothing to fall back to,
     *   null = not a limit, surface the original outcome.
     */
    const tryFallback = (diag) => {
        const cls = classifyCliFailure(diag || {});
        logUnknown(cls);
        if (!cls.isUsageLimit) return null;

        if (!rt.isFallbackEnabled()) {
            // Limit confirmed, but no key / switch off / already on API.
            // Bill NOTHING: record the cooldown, tell the user why, and let the
            // original error surface exactly as it does today.
            const st = rt.state();
            const until = rt.noteUsageLimit(cls);
            rt.notifyFallback({
                from: 'cli', to: null,
                reason: st.hasAnthropicApiKey ? 'usage-limit-fallback-off' : 'usage-limit-disabled',
                resetAt: cls.resetAt, cooldownUntil: until,
                detail: st.hasAnthropicApiKey
                    ? '구독 한도 도달. 설정에서 "한도 초과 시 API로 자동 전환"을 켜면 이어서 작업합니다.'
                    : '구독 한도 도달. 설정에서 Anthropic API 키를 넣으면 자동으로 이어서 작업합니다.',
            });
            console.log(`[fallback] usage limit detected but fallback disabled (key=${st.hasAnthropicApiKey}, enabled=${st.apiFallbackEnabled}, mode=${st.claudeMode})`);
            return 'disabled';
        }

        goApi(cls);
        return 'taken';
    };

    /** Hint appended to the error so the fix is visible in the chat, not just a toast. */
    const DISABLED_HINT = (hasKey) => hasKey
        ? '\n\n구독 사용량 한도에 도달했습니다. 설정 > "구독 사용량 한도 초과 시 API 키로 자동 전환"을 켜면 이어서 작업합니다.'
        : '\n\n구독 사용량 한도에 도달했습니다. 설정 > Anthropic API Key를 등록하면 한도 초과 시 자동으로 이어서 작업합니다.';

    active = streamClaude(history, {
        onToken,
        onComplete: (text, diag) => {
            if (settled || aborted) return;
            const d = diag || {};
            const suspicious = (d.exitCode !== undefined && d.exitCode !== null && d.exitCode !== 0)
                || d.sawErrorResult === true;
            // The nastiest case: the limit notice arrives as a `result` event and
            // lands in fullText, so onComplete fires and the user silently gets
            // the wrong answer. Classify before trusting it.
            if (suspicious) {
                const r = tryFallback({ ...d, text });
                if (r === 'taken') return;
                // A limit notice is not an answer — surface it as an error so it
                // can't be mistaken for Claude's reply.
                if (r === 'disabled') {
                    return done(() => cb.onError(new Error(text + DISABLED_HINT(rt.state().hasAnthropicApiKey))));
                }
            } else {
                rt.clearCooldown('cli-ok');
            }
            done(() => cb.onComplete(text));
        },
        onError: (err, diag) => {
            if (settled || aborted) return;
            const d = diag || {};
            const r = tryFallback({ ...d, message: err && err.message ? err.message : String(err) });
            if (r === 'taken') return;
            if (r === 'disabled') {
                return done(() => cb.onError(new Error(
                    (err && err.message ? err.message : String(err)) + DISABLED_HINT(rt.state().hasAnthropicApiKey)
                )));
            }
            done(() => cb.onError(err));
        },
    }, options);

    return handle;
}

module.exports = { streamClaudeWithFallback, FALLBACK_MARKER };
