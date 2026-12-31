import utils from "../utils";

// Keeps you unmuted with video on (useful when the host keeps muting you).
function AutoUnmute (button) {
    let mainSDKInstance = this;

    if (AutoUnmute.interval) {
        clearInterval(AutoUnmute.interval);
        AutoUnmute.interval = undefined;
        return;
    }

    const unblock = (target) => {
        try {
            const user = target.hooks?.state?.meeting?.currentUser;
            if (!user) return;

            if (user.muted) {
                target.actions.toggleMute(false);
            }

            if (!user.bVideoOn) {
                try { target.actions.toggleVideo(true); } catch (e) { /* ignore */ }
            }
        } catch (e) { /* ignore */ }
    };

    AutoUnmute.interval = setInterval(function () {
        unblock(mainSDKInstance);

        if (Array.isArray(window.bots)) {
            window.bots.forEach((bot) => {
                if (bot?.loaded) unblock(bot);
            });
        }
    }, utils.getInterval(button?.moduleSettings, 250, 100));
}

export default AutoUnmute;
