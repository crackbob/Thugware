function NameSpammer(button) {
    let mainSDKInstance = this;
    let settings = button?.moduleSettings || {};
    let names = (settings.names || window.namesList.join(", ")).split(",").map(name => name.trim()).filter(Boolean);

    if (!names.length) {
        mainSDKInstance.hooks.showToast("Add some names in the module settings (right click the button)");
        return false;
    }

    if (NameSpammer.interval) {
        clearInterval(NameSpammer.interval);
        NameSpammer.interval = undefined;
        return true;
    }

    button.moduleSettings = button.moduleSettings || {};
    button.moduleSettings.names = names.join(", ");

    let currentNameIndex = 0;

    NameSpammer.interval = setInterval(() => {
        currentNameIndex = (currentNameIndex + 1) % names.length;
        mainSDKInstance.actions.changeUsername(names[currentNameIndex]);

        if (window.bots) {
            window.bots.forEach((bot) => {
                if (bot?.loaded) {
                    currentNameIndex = (currentNameIndex + 1) % names.length;
                    bot.actions.changeUsername(names[currentNameIndex]);
                }
            });
        }
    }, window.spammerSpeed);

    return true;
}

export default NameSpammer;