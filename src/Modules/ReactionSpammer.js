export default function ReactionSpammer (button) {
    let mainSDKInstance = this;
    let settings = button?.moduleSettings || {};
    let reactions = (settings.reactions || window.reactionList.join(", ")).split(",").map(reaction => reaction.trim()).filter(Boolean);

    if (!reactions.length) {
        mainSDKInstance.hooks.showToast("Add some reactions in the module settings (right click the button)");
        return false;
    }

    if (ReactionSpammer.interval) {
        clearInterval(ReactionSpammer.interval);
        ReactionSpammer.interval = undefined;
        return true;
    }

    button.moduleSettings = button.moduleSettings || {};
    button.moduleSettings.reactions = reactions.join(", ");

    let currentReactionIndex = 0;
    ReactionSpammer.interval = setInterval(() => {
        currentReactionIndex = (currentReactionIndex + 1) % reactions.length;
        mainSDKInstance.actions.sendReaction(reactions[currentReactionIndex]);

        if (window.bots) {
            window.bots.forEach((bot) => {
                if (bot?.loaded) {
                    currentReactionIndex = (currentReactionIndex + 1) % reactions.length;
                    bot.actions.sendReaction(reactions[currentReactionIndex]);
                }
            })
        }
    }, window.spammerSpeed);

    return true;
}