import utils from "../utils";
import config from "../config.js";

// Chaos Raid: every tick it picks a random annoying action (raise/lower hand,
// rename, reaction, AI request, screenshare request...).
function ChaosMode (button) {
    let mainSDKInstance = this;

    const delay = () => utils.getInterval(button?.moduleSettings, 800, 100);

    if (ChaosMode.interval) {
        clearInterval(ChaosMode.interval);
        ChaosMode.interval = undefined;
        try {
            const cur = mainSDKInstance.hooks.state?.meeting?.currentUser;
            if (cur?.bRaiseHand) mainSDKInstance.actions.toggleHand(false);
        } catch (e) { /* ignore */ }
        return;
    }

    const randomOf = (list) => list[Math.floor(Math.random() * list.length)];

    const actions = [
        (sdk) => {
            const cur = sdk.hooks.state?.meeting?.currentUser;
            if (cur) sdk.actions.toggleHand(!cur.bRaiseHand);
        },
        (sdk) => sdk.actions.changeUsername(randomOf(config.namesList)),
        (sdk) => sdk.actions.sendReaction(randomOf(config.reactionList)),
        (sdk) => sdk.actions.requestAI(),
        (sdk) => {
            const sharer = sdk.hooks.attendees.find(a => a?.sharerOn);
            if (sharer) sdk.actions.requestScreenshare(sharer.userId);
            else sdk.actions.requestAI();
        }
    ];

    ChaosMode.interval = setInterval(() => {
        const sdk = mainSDKInstance;
        try {
            const cur = sdk.hooks.state?.meeting?.currentUser;
            if (!cur) return;
            randomOf(actions)(sdk);
        } catch (e) { /* ignore */ }
    }, delay());
}

export default ChaosMode;
