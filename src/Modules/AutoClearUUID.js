// AutoClearUUID (renamed from AntiFingerprint): keeps the Zoom web client's
// session identity in rotation so parallel windows/bots sharing one storage
// don't trip over "You have joined this meeting on another platform" /
// "previously removed by the host". Zoom keeps the client-generated UUIDs in
// localStorage (laplace-device-id, laplace-uuid, WEBCLIENT_DEVICE_ID,
// WEB-CLIENT_MeetingUqiueId, ...) and the per-meeting state in sessionStorage
// (zoom-storage-*, easy-<mid>); the FingerprintJS visitor id is the
// `_zm_fingerprint` cookie.
//
// Every tick (default 500 ms) this module:
//   1. re-applies the navigator/WebGL spoof when the realm lost it,
//   2. clears localStorage AND sessionStorage (client-generated UUIDs +
//      per-meeting state) in the main realm and the SDK scope,
//   3. deletes the fingerprint cookie(s) (`_zm_fingerprint`),
//   4. optionally rotates `_zm_visitor_guid` / `_zm_mtk_guid` + laplace ids,
//   5. spoofs the per-meeting state: pins window.pageUUID and rewrites the
//      shared localStorage WEB-CLIENT_MeetingUqiueId to the guard's UUID,
//   6. dismisses the "another platform" dialog.
//
// The IndexedDB "Thugware" settings store is NOT touched (only LS/SS/cookies).
import utils from "../utils";
import identity from "../identity";

const DEFAULT_INTERVAL_MS = 500;
const MIN_INTERVAL_MS = 50;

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

/** Apply the navigator/WebGL fingerprint overrides once per window/sdk. */
function spoofNavigator (win) {
    try {
        return identity.spoofFingerprint(win || window).ok;
    } catch (e) {
        console.warn("[Thugware] AutoClearUUID", e);
        return false;
    }
}

/** moduleSettings.rotate may be a string ("false") or a Panel checkbox boolean. */
function rotationDisabled (settings) {
    const v = settings ? settings.rotate : undefined;
    return v === false || v === "false";
}

function start (sdk, win, button) {
    const intervalMs = utils.getInterval(button?.moduleSettings, DEFAULT_INTERVAL_MS, MIN_INTERVAL_MS);

    // Cheap one-time guard: this.__navSpoofed (falls back to the window when
    // called without `this`).
    const navHolder = sdk || win;
    if (!navHolder.__navSpoofed && !win.__twNavSpoofed) {
        spoofNavigator(win);
        try { navHolder.__navSpoofed = true; } catch (e) { /* ignore */ }
        try { win.__twNavSpoofed = true; } catch (e) { /* ignore */ }
    }

    const tick = () => {
        try {
            AutoClearUUID.ticks++;

            // Realm reset (the page navigated / the patch was lost): re-apply
            // the navigator/WebGL spoof before anything else.
            try {
                if (!win.__twFpSpoofed && !win.__twNoRespoof) spoofNavigator(win);
            } catch (e) {
                console.warn("[Thugware] AutoClearUUID", e);
            }

            // Clear client-generated UUIDs: localStorage + sessionStorage
            // (top realm and the SDK scope).
            try { win.localStorage.clear(); } catch (e) { /* ignore */ }
            try { win.sessionStorage.clear(); } catch (e) { /* ignore */ }
            try {
                const sc = sdk && sdk.scope;
                if (sc && sc !== win) {
                    sc.localStorage?.clear();
                    sc.sessionStorage?.clear();
                }
            } catch (e) { /* ignore */ }

            // Fingerprint cookie(s): _zm_fingerprint (FingerprintJS visitorId).
            try { identity.scrubFingerprint(win); } catch (e) {
                console.warn("[Thugware] AutoClearUUID", e);
            }

            if (!rotationDisabled(button?.moduleSettings)) {
                try { identity.rotateCookies(win); } catch (e) {
                    console.warn("[Thugware] AutoClearUUID", e);
                }
                try { identity.rotateLaplace(win); } catch (e) {
                    console.warn("[Thugware] AutoClearUUID", e);
                }
            }

            // Per-meeting state spoof: keep the meeting's pageUUID pinned to
            // one UUID and rewrite the localStorage copy (it was just cleared)
            // so windows sharing storage don't break each other's session.
            try {
                const uuid = win.__thugIdentityGuard?.uuid || identity.getMeetingUuid(win);
                if (uuid) identity.forceMeetingUuid(win, uuid);
            } catch (e) {
                console.warn("[Thugware] AutoClearUUID", e);
            }

            try { identity.dismissPlatformDialog(win); } catch (e) {
                console.warn("[Thugware] AutoClearUUID", e);
            }
        } catch (e) {
            console.warn("[Thugware] AutoClearUUID", e);
        }
    };

    if (AutoClearUUID.timer) clearInterval(AutoClearUUID.timer);
    AutoClearUUID.active = true;
    AutoClearUUID.ticks = 0;
    tick();
    AutoClearUUID.timer = setInterval(tick, intervalMs);
    toast(sdk, `AutoClearUUID on (every ${intervalMs}ms)`);
}

function stop (sdk) {
    if (AutoClearUUID.timer) clearInterval(AutoClearUUID.timer);
    AutoClearUUID.timer = null;
    const wasActive = !!AutoClearUUID.active;
    AutoClearUUID.active = false;
    if (wasActive) toast(sdk, "AutoClearUUID off");
}

/**
 * Called as AutoClearUUID.call(sdk, button) (or plain AutoClearUUID() from
 * main.js to start it by default).
 *  - button given  -> button.enabled is the desired state (idempotent).
 *  - no button     -> plain toggle.
 */
function AutoClearUUID (button) {
    try {
        const sdk = (this && typeof this === "object") ? this : null;
        const win = (sdk && sdk.scope) || window;
        const hasButton = button !== undefined && button !== null;

        if (hasButton) {
            const want = !!button.enabled;
            if (want === !!AutoClearUUID.active) return; // already in desired state
            if (want) start(sdk, win, button);
            else stop(sdk);
            return;
        }

        // No button -> toggle
        if (AutoClearUUID.active) stop(sdk);
        else start(sdk, win, button);
    } catch (e) {
        console.warn("[Thugware] AutoClearUUID", e);
    }
}

AutoClearUUID.timer = null;
AutoClearUUID.active = false;
AutoClearUUID.ticks = 0;
AutoClearUUID.DEFAULT_INTERVAL_MS = DEFAULT_INTERVAL_MS;

export default AutoClearUUID;
