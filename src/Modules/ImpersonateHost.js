import utils from "../utils";

// Renames you to the host's display name (plus an optional "(Host)" style
// suffix) so you look like the host in the participant list / chat.
function ImpersonateHost (button) {
    let mainSDKInstance = this;
    let settings = button?.moduleSettings || {};
    let suffix = typeof settings.suffix === "string" ? settings.suffix : " (Host)";

    if (ImpersonateHost.interval) {
        clearInterval(ImpersonateHost.interval);
        ImpersonateHost.interval = undefined;
        return;
    }

    const hostName = () => {
        try {
            const host = mainSDKInstance.hooks.hostAttendee;
            return host?.displayName?.trim() || null;
        } catch (e) {
            return null;
        }
    };

    if (!hostName()) {
        mainSDKInstance.hooks.showToast("Host not found in attendee list");
        return false;
    }

    button.moduleSettings = button.moduleSettings || {};
    button.moduleSettings.suffix = suffix;

    const apply = () => {
        try {
            const name = hostName();
            if (!name) return;
            const wanted = name + suffix;
            const cur = mainSDKInstance.hooks.state?.meeting?.currentUser;
            if (cur?.displayName === wanted) return;
            mainSDKInstance.actions.changeUsername(wanted);
        } catch (e) { /* ignore */ }
    };

    apply();
    ImpersonateHost.interval = setInterval(apply, utils.getInterval(button?.moduleSettings, 2000, 200));
}

export default ImpersonateHost;
