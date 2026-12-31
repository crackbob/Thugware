// Bot Meeting: spawns popup bots (see src/Bots/BotPool.js) and opens the
// per-bot control panel. The button is a one-shot action, not a toggle.
import utils from "../utils";
import pool from "../Bots/BotPool";

function BotMeeting(button) {
    const sdk = this;
    const settings = (button && button.moduleSettings) || {};

    // No native prompt(): the count comes from the module settings drawer
    // ("Bots to add (iframes)"). A blocked prompt would return null and the
    // module would silently do nothing.
    let amount = parseInt(settings.count, 10);
    if (!amount || amount < 1) amount = 1;
    if (amount > 100) amount = 100;

    pool.init(sdk);
    // The panel popup hosts the bot iframes; open it first (still inside the
    // click gesture so the popup is allowed), then queue the bots.
    pool.openPanel(sdk);
    let spawned = 0;
    for (let i = 0; i < amount; i++) {
        const bot = pool.spawn(sdk);
        if (bot) spawned++;
    }

    if (!spawned) {
        try { sdk.hooks.showToast("Could not open any bot windows (popups blocked?)"); } catch (e) { /* ignore */ }
    } else {
        try { sdk.hooks.showToast("Spawning " + spawned + " bot" + (spawned === 1 ? "" : "s") + "…"); } catch (e) { /* ignore */ }
    }

    pool.openPanel(sdk);
    return false; // one-shot
}

export default BotMeeting;
