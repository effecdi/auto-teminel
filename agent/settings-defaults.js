// agent/settings-defaults.js
// Stage 0 — AI-era redesign (agentV2) baseline settings.
//
// These keys are initialized in electron-store ONLY if absent, so existing
// installs keep their current behavior. Nothing reads these yet in Stage 0;
// later stages (provider-factory, agent-ipc) will consume them.
//
// Cost safety: claudeMode defaults to 'cli' (uses the Claude subscription via
// the `claude` CLI — no per-token billing). 'api' mode is opt-in only.

const AGENT_V2_DEFAULTS = {
    // Master switch for the new agent UI/loop. Off = app behaves exactly as before.
    agentV2Enabled: false,
    // Claude backend: 'cli' (default, free via subscription) | 'api' (opt-in, per-token cost).
    claudeMode: 'cli',
    // Fall back to the Anthropic API when the CLI subscription usage limit is
    // exhausted, so work continues instead of stopping. Default ON by user
    // decision; the effective cost gate is whether anthropicApiKey is set — with
    // no key this does nothing and the limit error surfaces as before.
    apiFallbackEnabled: true,
    // Subscription usage % at which work moves to the API *before* the CLI starts
    // failing. Clamped to 50-100 in fallback-runtime. Only takes effect when
    // apiFallbackEnabled is on AND a key is set AND the usage meter can actually
    // read a fresh subscription percentage.
    usageFallbackThreshold: 95,
};

/**
 * Initialize agentV2 default settings in the given electron-store instance.
 * Only sets a key if it is not already present, so user/existing values win.
 * Safe to call every startup. Returns the effective values.
 * @param {import('electron-store')} store
 */
function initAgentV2Defaults(store) {
    for (const [key, value] of Object.entries(AGENT_V2_DEFAULTS)) {
        if (store.get(key) === undefined) {
            store.set(key, value);
        }
    }
    return {
        agentV2Enabled: store.get('agentV2Enabled', AGENT_V2_DEFAULTS.agentV2Enabled),
        claudeMode: store.get('claudeMode', AGENT_V2_DEFAULTS.claudeMode),
        apiFallbackEnabled: store.get('apiFallbackEnabled', AGENT_V2_DEFAULTS.apiFallbackEnabled),
        usageFallbackThreshold: store.get('usageFallbackThreshold', AGENT_V2_DEFAULTS.usageFallbackThreshold),
    };
}

module.exports = { AGENT_V2_DEFAULTS, initAgentV2Defaults };
