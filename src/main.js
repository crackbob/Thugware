import AnonWhiteboard from "./Modules/AnonWhiteboard";
import AutoClearUUID from "./Modules/AutoClearUUID";
import AutoRejoin from "./Modules/AutoRejoin";
import AutoUnmute from "./Modules/AutoUnmute";
import BotMeeting from "./Modules/BotMeeting";
import BotPool from "./Bots/BotPool";
import ChatSpammer from "./Modules/ChatSpammer";
import ChaosMode from "./Modules/ChaosMode";
import ClearAllFingerprints from "./Modules/ClearAllFingerprints";
import ImpersonateHost from "./Modules/ImpersonateHost";
import ForceHostKey from "./Modules/ForceHostKey";
import ForceWebJoin from "./Modules/ForceWebJoin";
import HandSpammer from "./Modules/HandSpammer";
import HideNotifications from "./Modules/HideNotifications";
import HideReactions from "./Modules/HideReactions";
import NameSpammer from "./Modules/NameSpammer";
import ReactionSpammer from "./Modules/ReactionSpammer";
import RecordMembers from "./Modules/RecordMembers";
import RemovePopup from "./Modules/RemovePopup.js";
import ResetSettings from "./Modules/ResetSettings";
import SpamRequestAI from "./Modules/SpamRequestAI";
import SpamSSControl from "./Modules/SpamSSControl";
import SpoofHardware from "./Modules/SpoofHardware";
import { ForceMuteAll, FakeHandAll, RenameAll, CamOffAll } from "./Modules/RaidExtras";
import { FakeCam, FakeMic } from "./Modules/FakeMedia";
import HostToolsRaid from "./Modules/HostToolsRaid";
import SDK from "./SDK/SDK"
import Panel from "./UI/Panel"
import config from "./config.js"
import utils from "./utils";
import identity from "./identity";

/**
 * Builds a settings config whose first field is always the module's own
 * "Interval (ms)" so every recurring module can be tuned independently.
 */
function withInterval(defaultMs, { title, fields = [], defaultSettings = {}, min, max } = {}) {
    const minMs = min || 50;
    const maxMs = max || 3600000;
    return {
        title: title || "Settings",
        defaultSettings: { interval: defaultMs, ...defaultSettings },
        fields: [
            {
                name: "interval",
                label: `Interval (ms, min ${minMs})`,
                type: "number",
                default: defaultMs,
                placeholder: String(defaultMs)
            },
            ...fields
        ],
        intervalMin: minMs,
        intervalMax: maxMs
    };
}

let alreadyInjected = !!top?.Thugware || window?.thugbot;
let isUserscript = performance.now() < 1000;

let shouldInject = !alreadyInjected;

// prevent loading in the top frame, if the meeting is in an iframe
if (isUserscript && window?.getPageLoadEvent) {
    shouldInject = false;
}

if (shouldInject) {
    let mainSDKInstance = new SDK(document.getElementById("webclient")?.contentWindow || window);

    window.Thugware = mainSDKInstance;

    window.spammerSpeed = 250;

    // Identity guard: pins the meeting-unique-id, scrubs fingerprint storage,
    // rotates cookies and auto-dismisses the "another platform"/"removed" dialogs.
    try { identity.startGuard(mainSDKInstance.scope); } catch (e) { console.warn("[Thugware] identity guard", e); }
try { identity.resumeCleanRejoin(mainSDKInstance.scope); } catch (e) { console.warn("[Thugware] clean rejoin", e); }
    // Make the bot pool API available (and its uuid guard active) right away.
    try { BotPool.init(mainSDKInstance); } catch (e) { console.warn("[Thugware] bot pool init", e); }

    let ThugwarePanel = new Panel("THUGWARE", true);

    ThugwarePanel.addButton("Hand Spammer", HandSpammer.bind(mainSDKInstance), false, withInterval(1250, { title: "Hand Spammer Settings", min: 50 }));

    ThugwarePanel.addButton("Name Spammer", NameSpammer.bind(mainSDKInstance), false, withInterval(250, {
        title: "Name Spammer Settings",
        min: 50,
        defaultSettings: {
            names: config.namesList.join(", "),
            impersonate: false
        },
        fields: [
            {
                name: "names",
                label: "Names",
                type: "textarea",
                placeholder: "comma separated names"
            },
            {
                name: "impersonate",
                label: "Impersonate",
                type: "checkbox",
                default: false
            }
        ]
    }));

    ThugwarePanel.addButton("Reaction Spammer", ReactionSpammer.bind(mainSDKInstance), false, withInterval(250, {
        title: "Reaction Spammer Settings",
        min: 100,
        defaultSettings: {
            reactions: config.reactionList.join(", ")
        },
        fields: [
            {
                name: "reactions",
                label: "Reactions",
                type: "textarea",
                placeholder: "comma separated reactions"
            }
        ]
    }));

    ThugwarePanel.addButton("Auto Unmute", AutoUnmute.bind(mainSDKInstance), false, withInterval(250, { title: "Auto Unmute Settings", min: 100 }));

    // Spoofed camera / microphone: kept near the top so they are easy to reach.
    ThugwarePanel.addButton("Fake Cam", FakeCam.bind(mainSDKInstance), false, {
        title: "Fake Cam Settings",
        defaultSettings: { file: null },
        fields: [
            { name: "file", label: "Video file", type: "file", accept: "video/*" }
        ]
    });
    ThugwarePanel.addButton("Fake Mic", FakeMic.bind(mainSDKInstance), false, {
        title: "Fake Mic Settings",
        defaultSettings: { file: null },
        fields: [
            { name: "file", label: "Audio file", type: "file", accept: "audio/*,video/*" }
        ]
    });

    ThugwarePanel.addButton("Chat Spammer", ChatSpammer.bind(mainSDKInstance), false, withInterval(350, {
        title: "Chat Spammer Settings",
        min: 100,
        defaultSettings: {
            message: "",
            memberName: ""
        },
        fields: [
            {
                name: "message",
                label: "Message",
                type: "textarea",
                placeholder: "Message to spam"
            },
            {
                name: "memberName",
                label: "Member name",
                type: "text",
                placeholder: "OPTIONAL"
            }
        ]
    }));

    ThugwarePanel.addButton("Request AI Spammer", SpamRequestAI.bind(mainSDKInstance), false, withInterval(250, { title: "Request AI Settings", min: 100 }));
    ThugwarePanel.addButton("Spam Screenshare Control", SpamSSControl.bind(mainSDKInstance), false, withInterval(250, { title: "Screenshare Control Settings", min: 100 }));
    ThugwarePanel.addButton("Auto Rejoin", AutoRejoin.bind(mainSDKInstance), false, withInterval(500, { title: "Auto Rejoin Settings", min: 100 }));

    ThugwarePanel.addButton("Bot Meeting", BotMeeting.bind(mainSDKInstance), false, {
        title: "Bot Meeting Settings",
        oneShot: true,
        defaultSettings: { count: 1 },
        fields: [
            { name: "count", label: "Bots to add (iframes)", type: "number", default: 1, placeholder: "1" }
        ]
    });

    ThugwarePanel.addButton("Hide Notifications", HideNotifications.bind(mainSDKInstance));
    ThugwarePanel.addButton("Hide Reactions", HideReactions.bind(mainSDKInstance));
    ThugwarePanel.addButton("Record Members", RecordMembers.bind(mainSDKInstance));

    ThugwarePanel.addButton("Force Host Key", ForceHostKey.bind(mainSDKInstance), false, {
        title: "Force Host Key Settings",
        defaultSettings: {
            threads: 24,
            window: 110,
            from: 0,
            to: 999999
        },
        fields: [
            { name: "threads", label: "Parallel lanes", type: "number", default: 24, placeholder: "24" },
            { name: "window", label: "Lane wait (ms, >80)", type: "number", default: 110, placeholder: "110" },
            { name: "from", label: "From key", type: "number", default: 0, placeholder: "0" },
            { name: "to", label: "To key", type: "number", default: 999999, placeholder: "999999" }
        ]
    });

    ThugwarePanel.addButton("Anon Whiteboard", AnonWhiteboard.bind(mainSDKInstance), false, withInterval(1500, {
        title: "Anon Whiteboard Settings",
        min: 300,
        defaultSettings: { jitter: 0.04 },
        fields: [
            { name: "jitter", label: "Pass-through chance (0-1)", type: "number", default: 0.04, placeholder: "0.04" }
        ]
    }));
    ThugwarePanel.addButton("Force Web Join", ForceWebJoin.bind(mainSDKInstance), false, withInterval(1000, { title: "Force Web Join Settings", min: 200 }));

    const autoClearBtn = ThugwarePanel.addButton("AutoClearUUID", AutoClearUUID.bind(mainSDKInstance), true, withInterval(500, {
        title: "AutoClearUUID Settings",
        min: 50,
        defaultSettings: { rotate: true, autoEnable: true },
        fields: [
            { name: "rotate", label: "Rotate cookies/ids", type: "checkbox", default: true }
        ]
    }));
    // One-click nuclear reset (not a toggle): clears every JS-visible cookie,
    // LS/SS, every IDB database except "Thugware", caches, SW, then re-spoofs.
    ThugwarePanel.addButton("ClearAllFingerprints", ClearAllFingerprints.bind(mainSDKInstance), false, { oneShot: true });
    // One-click settings reset (not a toggle): stops every module, restores
    // factory defaults and clears the saved records in IndexedDB "Thugware".
    ThugwarePanel.addButton("Reset Settings", ResetSettings.bind(mainSDKInstance), false, { oneShot: true });
    ThugwarePanel.addButton("Spoof Hardware", SpoofHardware.bind(mainSDKInstance));
    ThugwarePanel.addButton("Remove Popup", RemovePopup.bind(mainSDKInstance));

    // Raid / locked-down meeting helpers
    ThugwarePanel.addButton("Chaos Raid", ChaosMode.bind(mainSDKInstance), false, withInterval(800, { title: "Chaos Raid Settings", min: 100 }));
    ThugwarePanel.addButton("Impersonate Host", ImpersonateHost.bind(mainSDKInstance), false, withInterval(2000, {
        title: "Impersonate Host Settings",
        min: 200,
        defaultSettings: {
            suffix: " (Host)"
        },
        fields: [
            {
                name: "suffix",
                label: "Suffix",
                type: "text",
                placeholder: " (Host)"
            }
        ]
    }));

    // Raid extras: packets about other attendees
    ThugwarePanel.addButton("Force Mute All", ForceMuteAll.bind(mainSDKInstance), false, withInterval(300, { title: "Force Mute All Settings", min: 100 }));
    ThugwarePanel.addButton("Fake Hand All", FakeHandAll.bind(mainSDKInstance), false, withInterval(500, {
        title: "Fake Hand All Settings",
        min: 100,
        defaultSettings: { lower: false },
        fields: [
            { name: "lower", label: "Lower instead", type: "checkbox", default: false }
        ]
    }));
    ThugwarePanel.addButton("Rename All", RenameAll.bind(mainSDKInstance), false, withInterval(800, {
        title: "Rename All Settings",
        min: 150,
        defaultSettings: { name: "🤡 Thugware" },
        fields: [
            { name: "name", label: "Template ({name}/{n})", type: "text", placeholder: "🤡 Thugware" }
        ]
    }));
    ThugwarePanel.addButton("Cam Off All", CamOffAll.bind(mainSDKInstance), false, withInterval(500, { title: "Cam Off All Settings", min: 100 }));

    // Meeting-wide host-control packets (8201 mute-all, 4129 lower-all, 4099 lock, 4105 record, 4147/4149/4151 allow, 4232 topic)
    ThugwarePanel.addButton("Host Tools Raid", HostToolsRaid.bind(mainSDKInstance), false, withInterval(1000, {
        title: "Host Tools Raid Settings",
        min: 100,
        defaultSettings: { muteAll: true, lowerHands: true, allowUnmute: true, lock: false, record: false, topic: "" },
        fields: [
            { name: "muteAll", label: "Mute all (8201)", type: "checkbox", default: true },
            { name: "lowerHands", label: "Lower all hands (4129)", type: "checkbox", default: true },
            { name: "allowUnmute", label: "Allow unmute audio/video/hand (4149/4147/4151)", type: "checkbox", default: true },
            { name: "lock", label: "Lock meeting (4099)", type: "checkbox", default: false },
            { name: "record", label: "Record (4105)", type: "checkbox", default: false },
            { name: "topic", label: "Change topic (blank = off)", type: "text", placeholder: "" }
        ]
    }));

    AutoClearUUID.call(mainSDKInstance, autoClearBtn); // on by default

    // Settings + enabled modules persist in IndexedDB ("Thugware"): restore
    // what was saved (overrides the defaults above when a record exists) and
    // keep syncing every change.
    try {
        window.__thugPanel = ThugwarePanel;
        ThugwarePanel.ready = ThugwarePanel.restore().catch((e) => { console.warn("[Thugware] settings restore", e); });
    } catch (e) { console.warn("[Thugware] settings restore", e); }

}

// auto launch meeting
if (Array.from(document.querySelectorAll('div')).find(btn => btn.textContent.trim() === 'Launch Meeting')) {
    let zoomServer = location.origin;
    let meetingID = location.pathname.replace("/j/", "");
    location.href = zoomServer + "/wc/join/" + meetingID + location.search;
}
