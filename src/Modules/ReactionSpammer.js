import utils from "../utils";

function ReactionSpammer (button) {
    let mainSDKInstance = this;
    let settings = button?.moduleSettings || {};
    let reactions = (settings.reactions || "").split(",").map(reaction => reaction.trim()).filter(Boolean);

    // Stop first: an empty Reactions list must never trap the button ON.
    if (ReactionSpammer.interval) {
        clearInterval(ReactionSpammer.interval);
        ReactionSpammer.interval = undefined;
        return;
    }

    if (!reactions.length) {
        mainSDKInstance.hooks.showToast("Add some reactions in the module settings (right click the button)");
        return false;
    }

    button.moduleSettings = button.moduleSettings || {};
    button.moduleSettings.reactions = reactions.join(", ");

    let currentReactionIndex = 0;
    ReactionSpammer.interval = setInterval(() => {
        currentReactionIndex = (currentReactionIndex + 1) % reactions.length;
        try { mainSDKInstance.actions.sendReaction(reactions[currentReactionIndex]); } catch (e) { /* ignore */ }

        if (Array.isArray(window.bots)) {
            window.bots.forEach((bot) => {
                if (bot?.loaded) {
                    currentReactionIndex = (currentReactionIndex + 1) % reactions.length;
                    try { bot.actions.sendReaction(reactions[currentReactionIndex]); } catch (e) { /* ignore */ }
                }
            });
        }
    }, utils.getInterval(button?.moduleSettings, 250, 100));
}

export default ReactionSpammer;
