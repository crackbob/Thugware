import utils from "../utils";

// Chat spammer. Sends `message` from the main window AND from every loaded bot
// in parallel ("threaded": one message per sender per interval). Zoom limits a
// single client to roughly one chat message per 350 ms, so N bots give N
// messages per interval. Each sender is independent: a bot that isn't in the
// meeting yet (or whose chat panel is still opening) is skipped until ready
// and never blocks the others.
function chatSpammer(button) {
    const mainSDKInstance = this;
    const settings = button?.moduleSettings || {};
    let message = (settings.message || "").trim();
    const memberName = (settings.memberName || "").trim();

    if (chatSpammer.interval) {
        clearInterval(chatSpammer.interval);
        chatSpammer.interval = undefined;
        try { mainSDKInstance?.hooks?.showToast?.("Chat spammer off"); } catch (e) { /* ignore */ }
        return;
    }

    if (!message) {
        // No native prompt(): it blocks the whole page (and CDP). The message
        // is configured in the module's settings drawer (right-click / "+").
        try { mainSDKInstance?.hooks?.showToast?.("Chat Spammer: set a Message in its settings first"); } catch (e) { /* ignore */ }
        return false;
    }

    const period = utils.getInterval(settings, 350, 100);
    const warned = new Set();

    const warnOnce = (key, sdk, text) => {
        if (warned.has(key)) return;
        warned.add(key);
        try { sdk?.hooks?.showToast?.("Chat: " + text); } catch (e) { /* ignore */ }
    };

    const senderKey = (sdk) => (sdk === mainSDKInstance ? "main" : ("bot" + (sdk?.botId ?? "?")));

    // Resolve target uid inside the sender's own meeting state.
    const targetFor = (sdk) => {
        if (!memberName) return 0;
        try {
            const m = sdk.hooks.attendees.find((a) => a?.displayName === memberName);
            return m?.userId || 0;
        } catch (e) { return 0; }
    };

    // Returns true when the sender's chat pipeline is usable this tick.
    const ready = (sdk) => {
        try {
            if (typeof sdk.hooks.sendChatMessage !== "function") {
                sdk.hooks.ensureChatPanel();
                return false; // the thunk appears on the next tick after the panel renders
            }
            return true;
        } catch (e) { return false; }
    };

    const sendFrom = (sdk) => {
        const key = senderKey(sdk);
        if (!sdk || !sdk.hooks) return;
        if (!ready(sdk)) return;
        try {
            const res = sdk.actions.sendMessage(message, null, null, targetFor(sdk));
            if (res && typeof res.catch === "function") {
                res.catch((err) => warnOnce(key, sdk, err?.message || String(err)));
            }
        } catch (e) {
            warnOnce(key, sdk, e?.message || String(e));
        }
    };

    // All senders: the main window plus every bot that is actually in the meeting.
    const senders = () => {
        const out = [mainSDKInstance];
        try {
            const list = Array.isArray(window.bots) ? window.bots.slice() : [];
            for (const bot of list) {
                if (!bot || bot.closed) continue;
                if (bot.loaded) out.push(bot);
            }
        } catch (e) { /* ignore */ }
        return out;
    };

    const tick = () => {
        const list = senders();
        const n = list.length;
        // Fire the burst: all senders at once, each with a tiny spread so their
        // packets don't hit the server on the exact same millisecond.
        list.forEach((sdk, i) => {
            if (i === 0) { sendFrom(sdk); return; }
            const jitter = Math.floor((period * 0.6 / n) * i);
            setTimeout(() => { try { sendFrom(sdk); } catch (e) { /* ignore */ } }, jitter);
        });
        chatSpammer.lastCount = n;
    };

    // Make sure the main chat panel exists right away.
    try { if (typeof mainSDKInstance.hooks.sendChatMessage !== "function") mainSDKInstance.hooks.ensureChatPanel(); } catch (e) { /* ignore */ }

    tick();
    chatSpammer.interval = setInterval(tick, period);
    try { mainSDKInstance?.hooks?.showToast?.(`Chat spammer on (${period}ms, main + bots)`); } catch (e) { /* ignore */ }
}

export default chatSpammer;
