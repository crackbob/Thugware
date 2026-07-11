function chatSpammer (button) {
    let mainSDKInstance = this;
    let settings = button?.moduleSettings || {};
    let message = settings.message?.trim() || "";
    let memberName = settings.memberName?.trim() || "";

    if (chatSpammer.interval) {
        clearInterval(chatSpammer.interval);
        chatSpammer.interval = undefined;
        return true;
    }

    if (!message) {
        message = prompt("Message to spam?");
    }

    let members = mainSDKInstance.hooks.state.attendeesList.attendeesList
    let targetUID = Object.values(members).find(member => member?.displayName == memberName)?.userId || 0;

    chatSpammer.interval = setInterval(function () {
        mainSDKInstance.actions.sendMessage(message, null, null, targetUID);

        if (window.bots) {
            window.bots.forEach((bot) => { 
                if (bot?.loaded) {
                    bot.actions.sendMessage(message, null, null, targetUID);
                }
            })
        }
    }, window.spammerSpeed);

    return true;
}

export default chatSpammer;