// SpoofHardware: manual toggle for the navigator/WebGL fingerprint spoof.
// It is the SAME spoof as AutoClearUUID / ClearAllFingerprints / BotPool use (identity.spoofFingerprint)
// so the two modules can never disagree on hardwareConcurrency/deviceMemory.
import identity from "../identity";

const SPOOFED_PROPS = ["webdriver", "language", "languages", "platform", "vendor", "hardwareConcurrency", "deviceMemory", "maxTouchPoints"];

function toast (sdk, message) {
    try {
        const target = sdk || (typeof window !== "undefined" ? window.Thugware : null);
        if (target && target.hooks && typeof target.hooks.showToast === "function") {
            target.hooks.showToast(message);
            return;
        }
    } catch (e) { /* ignore */ }
    try { console.log("[Thugware] " + message); } catch (e) { /* ignore */ }
}

function resolveWindow (sdk) {
    try {
        if (sdk && sdk.scope) return sdk.scope;
    } catch (e) { /* ignore */ }
    return window;
}

function start (sdk, win) {
    try {
        win = win || window;
        try { delete win.__twNoRespoof; } catch (e) { /* ignore */ }
        identity.spoofFingerprint(win); // no-op when already applied (values kept)
        const fp = win.__twFp || {};
        if (!win.__twFpSpoofed) return false;
        SpoofHardware.active = true;
        SpoofHardware.win = win;
        toast(sdk, `Hardware spoofed: ${fp.hc} cores, ${fp.dm} GB, touch ${fp.touch}`);
        return true;
    } catch (e) {
        console.warn("[Thugware] SpoofHardware", e);
        return false;
    }
}

function stop (sdk, win) {
    try {
        win = win || SpoofHardware.win || window;
        // Drop our own props -> the native prototype getters shine through again.
        for (const prop of SPOOFED_PROPS) {
            try { delete win.navigator[prop]; } catch (e) { /* ignore */ }
        }
        win.__twFpSpoofed = false;
        // Tell AutoClearUUID not to immediately re-apply on its next tick.
        win.__twNoRespoof = true;
    } catch (e) { /* ignore */ }
    const wasActive = !!SpoofHardware.active;
    SpoofHardware.active = false;
    if (wasActive) toast(sdk, "Hardware restored");
}

/**
 * Called as SpoofHardware.call(sdk, button).
 *  - button given -> button.enabled is the desired state (idempotent).
 *  - no button    -> toggle (active ? restore : spoof).
 */
function SpoofHardware (button) {
    try {
        const sdk = (this && typeof this === "object") ? this : null;
        const win = resolveWindow(sdk);
        const hasButton = button !== undefined && button !== null;

        if (hasButton) {
            const want = !!button.enabled;
            if (want === !!SpoofHardware.active) return; // already in desired state
            if (want) { if (!start(sdk, win)) return false; } // spoof not applied -> button reverts
            else stop(sdk, win);
            return;
        }

        if (SpoofHardware.active) stop(sdk, win);
        else start(sdk, win);
    } catch (e) {
        console.warn("[Thugware] SpoofHardware", e);
    }
}

SpoofHardware.active = false;
SpoofHardware.win = null;

export default SpoofHardware;
