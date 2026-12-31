import utils from "../utils";
import identity from "../identity";

// Turn off beforeunload prompts in one window AND every (same-origin) frame
// below it: null the handler, make BeforeUnloadEvent.preventDefault /
// returnValue inert, and stop new "beforeunload" listeners from registering.
function neutralizeUnload (w) {
    if (!w) return;
    try { w.onbeforeunload = null; } catch (e) { /* ignore */ }
    try {
        const P = w.BeforeUnloadEvent && w.BeforeUnloadEvent.prototype;
        if (P && !w.__twNoUnloadPatch) {
            const d = Object.getOwnPropertyDescriptor(P, "returnValue");
            if (d && d.set && d.configurable !== false) Object.defineProperty(P, "returnValue", { configurable: true, enumerable: d.enumerable, get: d.get, set() {} });
            try { P.preventDefault = function () {}; } catch (e) { /* ignore */ }
            w.__twNoUnloadPatch = true;
        }
    } catch (e) { /* ignore */ }
    try {
        const ET = w.EventTarget && w.EventTarget.prototype;
        const add = ET && ET.addEventListener;
        if (add && !add.__twUnloadWrapped) {
            const wrapped = function (type) {
                if (String(type).toLowerCase() === "beforeunload") return;
                return add.apply(this, arguments);
            };
            wrapped.__twUnloadWrapped = true;
            ET.addEventListener = wrapped;
            ET.removeEventListener = (function (orig) {
                return function (type) {
                    if (String(type).toLowerCase() === "beforeunload") return;
                    return orig.apply(this, arguments);
                };
            })(ET.removeEventListener);
        }
    } catch (e) { /* ignore */ }
    try {
        const fr = w.frames;
        for (let i = 0; i < fr.length; i++) neutralizeUnload(fr[i]);
    } catch (e) { /* cross-origin frame: ignore */ }
}

function neutralizeAll (scope) {
    neutralizeUnload(scope);
    // Bot windows live in the bots popup, not inside main's frame tree.
    try {
        if (Array.isArray(window.bots)) {
            for (const b of window.bots) { try { if (b && b.scope) neutralizeUnload(b.scope); } catch (e) { /* ignore */ } }
        }
    } catch (e) { /* ignore */ }
}

// Auto Rejoin: reloads (rejoins) the meeting when you get kicked out, removed
// by the host, or the meeting ends. It ONLY rejoins - it never clears or
// spoofs any storage/cookies/ids (that is AutoClearUUID's and
// ClearAllFingerprints' job; AutoClearUUID is on by default and keeps
// localStorage/sessionStorage/fingerprint cookie empty).
// NOTE: state.meeting.isMeetingEnded proved unreliable (it was `true` while
// still inside a live meeting), so only DOM signals are used.
function AutoRejoin (button) {
    let mainSDKInstance = this;

    if (AutoRejoin.interval) {
        clearInterval(AutoRejoin.interval);
        AutoRejoin.interval = undefined;
        return;
    }

    // No "Leave site?" beforeunload prompts on any frame while Auto Rejoin is on
    neutralizeAll(mainSDKInstance.scope);

    const meetingOver = () => {
        const scope = mainSDKInstance.scope;
        const doc = scope.document;
        if (!doc || !doc.body) return false;

        // "You have been removed from this meeting by the host." / "unable to
        // rejoin ... previously removed by the host" dialogs.
        try { if (identity.removedDialogVisible(scope)) return true; } catch (e) { /* ignore */ }

        const text = doc.body.innerText || "";
        if (/meeting has ended|you have left the meeting|host ended the meeting|the host has ended|you have been removed|previously removed by the host|unable to rejoin/i.test(text)) {
            return true;
        }

        const primary = doc.getElementsByClassName("zm-btn zm-btn-legacy zm-btn--primary")?.[0]?.innerText?.trim();
        const leave = doc.getElementsByClassName("zm-btn zm-btn-legacy zm-btn--primary zm-btn__outline--blue")?.[0]?.innerText?.trim();

        return primary === "Exit" || leave === "Leave";
    };

    AutoRejoin.interval = setInterval(function () {
        neutralizeAll(mainSDKInstance.scope); // Zoom may re-arm its handler; keep every frame clean
        if (!meetingOver()) return;

        clearInterval(AutoRejoin.interval);
        AutoRejoin.interval = undefined;
        mainSDKInstance.scope.location.reload();
    }, utils.getInterval(button?.moduleSettings, 500, 100));
}

export default AutoRejoin;
