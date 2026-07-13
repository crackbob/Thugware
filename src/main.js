import AnonWhiteboard from "./Modules/AnonWhiteboard";
import AntiFingerprint from "./Modules/AntiFingerprint";
import AutoRejoin from "./Modules/AutoRejoin";
import AutoUnmute from "./Modules/AutoUnmute";
import BotMeeting from "./Modules/BotMeeting";
import ChatSpammer from "./Modules/ChatSpammer";
import FloodMeeting from "./Modules/FloodMeeting";
import ForceHostKey from "./Modules/ForceHostKey";
import ForceWebJoin from "./Modules/ForceWebJoin";
import HandSpammer from "./Modules/HandSpammer";
import HideNotifications from "./Modules/HideNotifications";
import HideReactions from "./Modules/HideReactions";
import NameSpammer from "./Modules/NameSpammer";
import ReactionSpammer from "./Modules/ReactionSpammer";
import RecordMembers from "./Modules/RecordMembers";
import RemovePopup from "./Modules/RemovePopup.js";
import SpamRequestAI from "./Modules/SpamRequestAI";
import SpamSSControl from "./Modules/SpamSSControl";
import SpoofHardware from "./Modules/SpoofHardware";
import SDK from "./SDK/SDK"
import Panel from "./UI/Panel"
import config from "./config.js"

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

    window.spammerSpeed = 1;

    let ThugwarePanel = new Panel("THUGWARE", true);
    ThugwarePanel.addButton("Hand Spammer", HandSpammer.bind(mainSDKInstance));
    ThugwarePanel.addButton("Name Spammer", NameSpammer.bind(mainSDKInstance), false, {
        title: "Name Spammer Settings",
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
    });

    ThugwarePanel.addButton("Reaction Spammer", ReactionSpammer.bind(mainSDKInstance), false, {
        title: "Reaction Spammer Settings",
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
    });

    ThugwarePanel.addButton("Auto Unmute", AutoUnmute.bind(mainSDKInstance));

    ThugwarePanel.addButton("Chat Spammer", ChatSpammer.bind(mainSDKInstance), false, {
        title: "Chat Spammer Settings",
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
    });

    ThugwarePanel.addButton("Request AI Spammer", SpamRequestAI.bind(mainSDKInstance));
    ThugwarePanel.addButton("Spam Screenshare Control", SpamSSControl.bind(mainSDKInstance));
    ThugwarePanel.addButton("Auto Rejoin", AutoRejoin.bind(mainSDKInstance));
    ThugwarePanel.addButton("Bot Meeting", BotMeeting.bind(mainSDKInstance));
    ThugwarePanel.addButton("Flood Meeting", FloodMeeting.bind(mainSDKInstance));
    ThugwarePanel.addButton("Hide Notifications", HideNotifications.bind(mainSDKInstance));
    ThugwarePanel.addButton("Hide Reactions", HideReactions.bind(mainSDKInstance));
    ThugwarePanel.addButton("Record Members", RecordMembers.bind(mainSDKInstance));
    ThugwarePanel.addButton("Force Host Key", ForceHostKey.bind(mainSDKInstance));
    ThugwarePanel.addButton("Anon Whiteboard", AnonWhiteboard.bind(mainSDKInstance));
    ThugwarePanel.addButton("Force Web Join", ForceWebJoin.bind(mainSDKInstance));

    ThugwarePanel.addButton("Anti Fingerprint", AntiFingerprint.bind(mainSDKInstance), true);
    ThugwarePanel.addButton("Spoof Hardware", SpoofHardware.bind(mainSDKInstance));
    ThugwarePanel.addButton("Remove Popup", RemovePopup.bind(mainSDKInstance));

    AntiFingerprint(); // on by default

}

// auto launch meeting
if (Array.from(document.querySelectorAll('div')).find(btn => btn.textContent.trim() === 'Launch Meeting')) {
    let zoomServer = location.origin;
    let meetingID = location.pathname.replace("/j/", "");
    location.href = zoomServer + "/wc/join/" + meetingID + location.search;
}