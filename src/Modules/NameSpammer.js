function NameSpammer(button) {
    let mainSDKInstance = this;
    let settings = button?.moduleSettings || {};
    let impersonate = Boolean(settings.impersonate);
    let names = (settings.names || "").split(",").map(name => name.trim()).filter(Boolean);

    function getMeetingNames() {
        const attendeeList = mainSDKInstance?.hooks?.state?.attendeesList?.attendeesList || [];
        const attendees = Array.isArray(attendeeList)? attendeeList: Object.values(attendeeList || {});

        return [...new Set(attendees.map(attendee => attendee?.displayName?.trim()).filter(Boolean))];
    }

    let activeNames = impersonate ? getMeetingNames() : names;

    if (!activeNames.length) {
        mainSDKInstance.hooks.showToast(
            impersonate
                ? "No participant names"
                : "Add some names in the module settings (right click the button)"
        );
        return false;
    }

    if (NameSpammer.interval) {
        clearInterval(NameSpammer.interval);
        NameSpammer.interval = undefined;
        return true;
    }

    button.moduleSettings = button.moduleSettings || {};

    if (!impersonate) {
        button.moduleSettings.names = names.join(", ");
    }

    let currentNameIndex = 0;

    NameSpammer.interval = setInterval(() => {
        activeNames = impersonate ? getMeetingNames() : names;

        if (!activeNames.length) {
            return;
        }

        currentNameIndex = (currentNameIndex + 1) % activeNames.length;
        mainSDKInstance.actions.changeUsername(activeNames[currentNameIndex]);

        if (window.bots) {
            window.bots.forEach((bot) => {
                if (bot?.loaded) {
                    currentNameIndex = (currentNameIndex + 1) % activeNames.length;
                    bot.actions.changeUsername(activeNames[currentNameIndex]);
                }
            });
        }
    }, window.spammerSpeed);

    return true;
}

export default NameSpammer;