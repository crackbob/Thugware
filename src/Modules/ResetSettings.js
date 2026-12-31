// Reset Settings: one-click button (not a toggle). Stops every running
// module, puts every module back to its factory-default settings (AutoEnable
// included), wipes the saved records from the IndexedDB "Thugware" settings
// store and writes the factory defaults back. Modules that ship enabled
// (AutoClearUUID) are started again, exactly like on a fresh load.
//
// The callback returns false so the panel flips the button back to off.
function ResetSettings () {
    const sdk = (this && typeof this === "object") ? this : null;
    const toast = (m) => { try { if (sdk && sdk.hooks && typeof sdk.hooks.showToast === "function") sdk.hooks.showToast(m); } catch (e) { /* ignore */ } };
    const panel = (typeof window !== "undefined") ? window.__thugPanel : null;
    if (!panel || typeof panel.resetAll !== "function") {
        toast("Reset Settings: panel not ready");
        return false;
    }
    try {
        const p = panel.resetAll().then((res) => {
            ResetSettings.lastResult = res;
            toast(`Settings reset: ${res?.stopped ?? 0} modules stopped, defaults restored`);
            return res;
        }).catch((e) => {
            console.warn("[Thugware] Reset Settings", e);
            return null;
        });
        ResetSettings.last = p;
        try { window.__twResetSettings = p; } catch (e) { /* ignore */ }
        // Stay lit while the reset runs, then resolve `false` so the panel flips
        // the button back to off (one-shot button).
        return p.then(() => false, () => false);
    } catch (e) {
        console.warn("[Thugware] Reset Settings", e);
    }
    return false; // one-shot: the panel reverts the button to off
}

ResetSettings.last = null;
ResetSettings.lastResult = null;

export default ResetSettings;
