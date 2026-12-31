import utils from "../utils";

// Toggles the local user's raised hand as fast as the server allows.
// State is always read fresh from redux so the module can never get out of
// sync (e.g. when the hand was lowered by something else).
function HandSpammer (button) {
    let mainSDKInstance = this;

    const delay = () => utils.getInterval(button?.moduleSettings, 1250, 50);

    const targets = () => {
        const list = [{ hooks: mainSDKInstance.hooks, actions: mainSDKInstance.actions, own: true }];
        if (Array.isArray(window.bots)) {
            window.bots.forEach((bot) => {
                if (bot?.loaded) list.push({ hooks: bot.hooks, actions: bot.actions });
            });
        }
        return list;
    };

    const currentUser = (t) => {
        try { return t.hooks?.state?.meeting?.currentUser || null; } catch (e) { return null; }
    };

    if (HandSpammer.interval) {
        clearInterval(HandSpammer.interval);
        HandSpammer.interval = undefined;

        // Lower the hand again when the module is switched off.
        targets().forEach((t) => {
            const user = currentUser(t);
            if (user && user.bRaiseHand) {
                try { t.actions.toggleHand(false); } catch (e) { /* ignore */ }
            }
        });
        return;
    }

    HandSpammer.interval = setInterval(() => {
        targets().forEach((t) => {
            const user = currentUser(t);
            if (!user) return;
            try { t.actions.toggleHand(!user.bRaiseHand); } catch (e) { /* ignore */ }
        });
    }, delay());
}

export default HandSpammer;
