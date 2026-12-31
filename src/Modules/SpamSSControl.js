import utils from "../utils";

// Spams remote-control requests at whoever is currently sharing their screen.
function SpamSSControl (button) {
    let mainSDKInstance = this;

    const findSharer = (hooks) => {
        try {
            return hooks.attendees.find(attendee => attendee?.sharerOn)?.userId ?? null;
        } catch (e) {
            return null;
        }
    };

    if (SpamSSControl.interval) {
        clearInterval(SpamSSControl.interval);
        SpamSSControl.interval = undefined;
        return;
    }

    const initialTarget = findSharer(mainSDKInstance.hooks);
    if (!initialTarget) {
        mainSDKInstance.hooks.showToast("Nobody is sharing their screen");
        return false;
    }

    SpamSSControl.interval = setInterval(function () {
        const targets = [{ hooks: mainSDKInstance.hooks, actions: mainSDKInstance.actions }];
        if (Array.isArray(window.bots)) {
            window.bots.forEach((bot) => { if (bot?.loaded) targets.push({ hooks: bot.hooks, actions: bot.actions }); });
        }

        targets.forEach((t) => {
            const targetUser = findSharer(t.hooks);
            if (targetUser === null) return;
            try { t.actions.requestScreenshare(targetUser); } catch (e) { /* ignore */ }
        });

    }, utils.getInterval(button?.moduleSettings, 250, 100));
}

export default SpamSSControl;
