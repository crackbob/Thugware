import utils from "../utils";

function NameSpammer(button) {
    let mainSDKInstance = this;
    let settings = button?.moduleSettings || {};
    let impersonate = Boolean(settings.impersonate);
    let names = (settings.names || "").split(",").map(name => name.trim()).filter(Boolean);

    function getMeetingNames() {
        try {
            return [...new Set(mainSDKInstance.hooks.attendees.map(attendee => attendee?.displayName?.trim()).filter(Boolean))];
        } catch (e) {
            return [];
        }
    }

    let activeNames = impersonate ? getMeetingNames() : names;

    // Stop first: an empty names list must never trap the button ON.
    if (NameSpammer.interval) {
        clearInterval(NameSpammer.interval);
        NameSpammer.interval = undefined;
        return;
    }

    if (!activeNames.length) {
        mainSDKInstance.hooks.showToast(
            impersonate
                ? "No participant names"
                : "Add some names in the module settings (right click the button)"
        );
        return false;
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
        try { mainSDKInstance.actions.changeUsername(activeNames[currentNameIndex]); } catch (e) { /* ignore */ }

        if (Array.isArray(window.bots)) {
            window.bots.forEach((bot) => {
                if (bot?.loaded) {
                    currentNameIndex = (currentNameIndex + 1) % activeNames.length;
                    try { bot.actions.changeUsername(activeNames[currentNameIndex]); } catch (e) { /* ignore */ }
                }
            });
        }
    }, utils.getInterval(settings, 250, 50));
}

export default NameSpammer;
