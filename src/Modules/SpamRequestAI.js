import utils from "../utils";

function SpamRequestAI (button) {
    let mainSDKInstance = this;
    if (SpamRequestAI.interval) {
        clearInterval(SpamRequestAI.interval);
        SpamRequestAI.interval = undefined;
        return;
    }

    SpamRequestAI.interval = setInterval(function () {
        try { mainSDKInstance.actions.requestAI(); } catch (e) { /* ignore */ }

        if (Array.isArray(window.bots)) {
            window.bots.forEach((bot) => {
                if (bot?.loaded) {
                    try { bot.actions.requestAI(); } catch (e) { /* ignore */ }
                }
            });
        }

    }, utils.getInterval(button?.moduleSettings, 250, 100));
}

export default SpamRequestAI;
