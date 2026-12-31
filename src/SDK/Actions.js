import utils from "../utils";

export default function (hooks) {
    const toBase64 = (str) => btoa(unescape(encodeURIComponent(str)));

    const currentUser = () => {
        const user = hooks.state?.meeting?.currentUser;
        if (!user) throw new Error("currentUser not available in Zoom state");
        return user;
    };

    return {
        changeUsername(username) {
            const user = currentUser();
            hooks.dispatchSocketMessage({
                evt: hooks.packets.WS_CONF_RENAME_REQ,
                body: {
                    id: user.userId,
                    dn2: utils.zoomB64(username),
                    olddn2: utils.zoomB64(user.displayName),
                    targetID: user.userId
                }
            });
        },

        toggleMute(enabled) {
            const user = currentUser();
            if (enabled === undefined) enabled = !user.muted;

            hooks.dispatchSocketMessage({
                evt: hooks.actionPackets.USER_NODE_AUDIO_STATUS_LIST,
                body: {
                    add: null,
                    remove: null,
                    update: [{
                        id: user.userId,
                        muted: enabled
                    }]
                }
            });

            hooks.dispatchSocketMessage({
                evt: hooks.packets.WS_AUDIO_MUTE_REQ,
                body: {
                    id: user.userId,
                    bMute: enabled
                }
            });
        },

        toggleHand(enabled) {
            const user = currentUser();
            if (enabled === undefined) enabled = !user.bRaiseHand;

            if (typeof hooks.sendRaiseLowerHandRequestForMeeting === "function") {
                return hooks.sendRaiseLowerHandRequestForMeeting(enabled);
            }

            hooks.dispatchSocketMessage({
                evt: hooks.packets.WS_CONF_RAISE_LOWER_HAND_REQ,
                body: {
                    id: user.userId,
                    bOn: enabled
                }
            });
        },

        toggleVideo(enabled) {
            const user = currentUser();
            if (enabled === undefined) enabled = !user.bVideoOn;

            if (enabled) {
                if (typeof hooks.startCaptureVideo === "function") {
                    return hooks.startCaptureVideo();
                }
                throw new Error("startCaptureVideo prop not found");
            } else {
                if (typeof hooks.stopCaptureVideo === "function") {
                    return hooks.stopCaptureVideo();
                }
                hooks.dispatchSocketMessage({
                    evt: hooks.packets.WS_VIDEO_MUTE_VIDEO_REQ,
                    body: {
                        id: user.userId,
                        bOn: true
                    }
                });
            }
        },

        sendReaction(emoji) {
            const user = currentUser();
            hooks.dispatchSocketMessage({
                evt: hooks.packets.WS_CONF_SEND_REACTION_REQ,
                body: {
                    uNodeID: user.userId,
                    strEmojiContent: emoji
                }
            });
        },

        requestAI() {
            hooks.dispatchSocketMessage({
                evt: hooks.packets.WS_CONF_QUERY_OP_REQ,
                body: {
                    type: "reqAICStart"
                }
            });
        },

        requestScreenshare(uid) {
            hooks.dispatchSocketMessage({
                evt: hooks.packets.WS_SHARING_REMOTE_CONTROL_REQ,
                body: {
                    id: uid,
                    bOn: true
                }
            });
        },

        sendMessage(text, mention = [], styleItems = [], target) {
            const payload = {
                text,
                styleItems,
                mention
            };

            const invoke = (sendChat) => {
                const result = sendChat(payload, target);
                if (typeof result === "function") {
                    return result(hooks.store.dispatch, hooks.store.getState);
                }
                return result;
            };

            let sendChat = hooks.sendChatMessage;
            if (typeof sendChat === "function") {
                return invoke(sendChat);
            }

            // Chat panel not rendered yet: open it and wait for the React tree
            // to expose the send thunk (usually < 1s).
            hooks.ensureChatPanel && hooks.ensureChatPanel();
            return new Promise((resolve, reject) => {
                let tries = 0;
                const timer = setInterval(() => {
                    const fn = hooks.sendChatMessage;
                    if (typeof fn === "function") {
                        clearInterval(timer);
                        try { resolve(invoke(fn)); } catch (e) { reject(e); }
                    } else if (++tries > 50) {
                        clearInterval(timer);
                        reject(new Error("Chat send function not available (open Chat and try again)"));
                    }
                }, 100);
            });
        }
    };
}