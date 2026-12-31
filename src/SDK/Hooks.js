export default function (scope) {
    let cache = {};

    const getWin = () => {
        if (!scope) return window;
        if (scope.window && scope.window !== scope) return scope.window;
        return scope;
    };

    const getDoc = () => {
        const w = getWin();
        return w.document || scope?.document || document;
    };

    // ---------- React fiber helpers ----------
    const getFiberRoot = () => {
        const doc = getDoc();
        const root = doc.getElementById("root") || doc.getElementById("meeting-app");
        if (!root) return null;
        const containerKey = Object.keys(root).find(k => k.startsWith("__reactContainer$"));
        if (!containerKey) return null;
        const container = root[containerKey];
        return container?.current || container || null;
    };

    const walkFiber = (visitor) => {
        const start = getFiberRoot();
        if (!start) return;
        const seen = new Set();
        const stack = [start];
        while (stack.length) {
            const node = stack.pop();
            if (!node || typeof node !== "object" || seen.has(node)) continue;
            seen.add(node);
            visitor(node);
            if (node.child) stack.push(node.child);
            if (node.sibling) stack.push(node.sibling);
        }
    };

    const findStore = () => {
        if (cache.store) return cache.store;
        const stores = [];
        const seenStores = new Set();

        walkFiber((node) => {
            for (const field of ["memoizedProps", "pendingProps", "stateNode", "memoizedState"]) {
                const val = node[field];
                if (!val || typeof val !== "object") continue;
                for (const candidate of [val.store, val._store]) {
                    if (
                        candidate &&
                        typeof candidate.getState === "function" &&
                        typeof candidate.dispatch === "function" &&
                        !seenStores.has(candidate)
                    ) {
                        seenStores.add(candidate);
                        stores.push(candidate);
                    }
                }
            }
        });

        // Prefer store with state.meeting.currentUser
        stores.sort((a, b) => {
            let aHas = false, bHas = false;
            try { aHas = !!a.getState()?.meeting?.currentUser; } catch {}
            try { bHas = !!b.getState()?.meeting?.currentUser; } catch {}
            return Number(bHas) - Number(aHas);
        });

        cache.store = stores[0] || null;
        return cache.store;
    };

    const findReactProp = (name) => {
        if (!cache.props) cache.props = new Map();
        if (cache.props.has(name)) return cache.props.get(name);

        let found;
        walkFiber((node) => {
            if (found !== undefined) return;
            for (const field of ["memoizedProps", "pendingProps"]) {
                const props = node[field];
                if (props && typeof props === "object" && props[name] !== undefined) {
                    found = props[name];
                    return;
                }
            }
        });
        cache.props.set(name, found);
        // Do not permanently cache misses: props such as sendNewChatThunk only
        // appear once the related panel (e.g. chat) has been opened.
        if (found === undefined) cache.props.delete(name);
        return found;
    };

    // ---------- Packet constants extraction from loginview.min.js ----------
    const extractPacketsFromScript = async () => {
        if (cache.packetExtractPromise) return cache.packetExtractPromise;
        cache.packetExtractPromise = (async () => {
            try {
                const w = getWin();
                const cdn = w.MeetingConfig?.cdnPath;
                const urls = [];
                if (cdn) urls.push(`${cdn}/js/chunks/loginview.min.js`);
                for (const r of w.performance?.getEntriesByType?.("resource") || []) {
                    if (/loginview.*\.js/i.test(r.name)) urls.push(r.name);
                }
                const url = urls[0];
                if (!url) return null;

                const res = await w.fetch(url, { credentials: "omit" });
                if (!res.ok) return null;
                const text = await res.text();

                // Match harmony export getters: WS_CONF_RENAME_REQ:()=>pIe
                const exportRe = /([A-Z][A-Z0-9_]*)\s*:\s*\(\)\s*=>\s*([A-Za-z0-9_$]+)/g;
                const identMap = {};
                let m;
                while ((m = exportRe.exec(text))) {
                    if (/^(WS_|USER_|ZOOM_|CMD_)/.test(m[1])) {
                        identMap[m[1]] = m[2];
                    }
                }

                const resolved = {};
                for (const [name, ident] of Object.entries(identMap)) {
                    const re = new RegExp(`(?:^|[,;{}\\s])${ident}\\s*=\\s*([^,;}\\n]+)`);
                    const match = text.match(re);
                    if (!match) continue;
                    const raw = match[1].trim();
                    if (/^-?\d+$/.test(raw)) resolved[name] = Number(raw);
                    else if (/^0x[0-9a-f]+$/i.test(raw)) resolved[name] = parseInt(raw, 16);
                    else if (/^["'].*["']$/.test(raw)) resolved[name] = raw.slice(1, -1);
                }

                // Command/action enum constants (e.g. USER_NODE_AUDIO_STATUS_LIST: 51)
                const actionPackets = {};
                const enumRe = /(USER_NODE_AUDIO_STATUS_LIST|USER_NODE_LIST|WHITEBOARD_MESSAGE)\s*:\s*(\d+)/g;
                while ((m = enumRe.exec(text))) {
                    actionPackets[m[1]] = Number(m[2]);
                }

                cache.packets = resolved;
                cache.actionPackets = actionPackets;
                return { packets: resolved, actionPackets };
            } catch (e) {
                console.warn("Zoom packet extraction failed:", e);
                return null;
            }
        })();
        return cache.packetExtractPromise;
    };

    // Kick off extraction in background when meeting iframe is ready
    if (getWin().MeetingConfig?.cdnPath) {
        extractPacketsFromScript();
    }

    const DEFAULT_ACTION_PACKETS = {
        USER_NODE_AUDIO_STATUS_LIST: 51
    };

    // Fallback packet ids used until the async extraction from loginview.min.js
    // finishes (or if it fails, e.g. offline / CSP). Values verified against
    // web client 7.3.0.13515.
    const DEFAULT_PACKETS = {
        WS_CONF_RENAME_REQ: 4109,
        WS_CONF_RAISE_LOWER_HAND_REQ: 4131,
        WS_CONF_HOST_KEY_REQ: 4215,
        WS_CONF_HOST_KEY_RESP: 4216,
        WS_CONF_SEND_REACTION_REQ: 4259,
        WS_CONF_ROSTER_INDICATION: 7937,
        WS_CONF_QUERY_OP_REQ: 8017,
        WS_AUDIO_MUTE_REQ: 8193,
        WS_VIDEO_MUTE_VIDEO_REQ: 12297,
        WS_SHARING_REMOTE_CONTROL_REQ: 16389,
        WS_AUDIO_MUTEALL_REQ: 8201,
        WS_CONF_LOWER_ALL_HAND_REQ: 4129,
        WS_CONF_LOCK_REQ: 4099,
        WS_CONF_RECORD_REQ: 4105,
        WS_CONF_ALLOW_UNMUTE_AUDIO_REQ: 4149,
        WS_CONF_ALLOW_UNMUTE_VIDEO_REQ: 4147,
        WS_CONF_ALLOW_RAISE_HAND_REQ: 4151,
        WS_CONF_MEETING_TOPIC_REQ: 4232,
        WS_CONF_CHAT_REQ: 4135
    };

    return {
        ensurePackets() {
            return extractPacketsFromScript();
        },

        get store() {
            return findStore();
        },

        get state() {
            return this.store ? this.store.getState() : {};
        },

        get sendSocketMessage() {
            if (cache.sendSocketMessage) return cache.sendSocketMessage;
            const w = getWin();
            if (typeof w.sendSocketMessage === "function") {
                return (cache.sendSocketMessage = w.sendSocketMessage);
            }
            const propFn = findReactProp("sendSocketMessage");
            if (typeof propFn === "function") {
                return (cache.sendSocketMessage = propFn);
            }
            return undefined;
        },

        dispatchSocketMessage(msg) {
            if (!this.store) throw new Error("Zoom Redux store not found in meeting iframe");
            const w = getWin();
            if (typeof w.sendSocketMessage === "function") {
                // window.sendSocketMessage (Qt) returns a thunk/action for store.dispatch
                return this.store.dispatch(w.sendSocketMessage(msg));
            }
            const propFn = findReactProp("sendSocketMessage");
            if (typeof propFn === "function") {
                // Bound prop already dispatches internally
                return propFn(msg);
            }
            throw new Error("sendSocketMessage is not available in meeting iframe");
        },

        get packets() {
            if (!cache.packets) {
                extractPacketsFromScript();
            }
            return { ...DEFAULT_PACKETS, ...(cache.packets || {}) };
        },

        get actionPackets() {
            return cache.actionPackets || DEFAULT_ACTION_PACKETS;
        },

        get easyStore() {
            if (cache.easyStore) return cache.easyStore;
            const w = getWin();
            if (w.easyStore) return (cache.easyStore = w.easyStore);
            return undefined;
        },

        get showToast() {
            if (cache.showToast) return cache.showToast;
            const doc = getDoc();
            cache.showToast = (opts) => {
                const text = typeof opts === "string"
                    ? opts
                    : (opts?.messageTip || opts?.message || opts?.text || String(opts));
                const container = doc.getElementById("notificationManager") || doc.body;
                if (!container) return;
                const el = doc.createElement("div");
                el.textContent = text;
                el.style.cssText =
                    "position:fixed;bottom:24px;left:50%;transform:translateX(-50%);" +
                    "background:#222;color:#fff;padding:8px 16px;border-radius:4px;z-index:999999;";
                container.appendChild(el);
                setTimeout(() => el.remove(), 3000);
            };
            return cache.showToast;
        },

        get whiteboard() {
            if (cache.whiteboard !== undefined) return cache.whiteboard;
            const w = getWin();
            if (w.wb) return (cache.whiteboard = w.wb);
            const propWb = findReactProp("wb");
            if (propWb) return (cache.whiteboard = propWb);
            return (cache.whiteboard = this.state?.whiteboard);
        },

        // React prop helpers for Actions.js
        findReactProp,
        get startCaptureVideo() { return findReactProp("startCaptureVideo"); },
        get stopCaptureVideo() { return findReactProp("stopCaptureVideo"); },
        get sendRaiseLowerHandRequestForMeeting() { return findReactProp("sendRaiseLowerHandRequestForMeeting"); },
        get muteAudio() { return findReactProp("muteAudio"); },
        get unmuteAudio() { return findReactProp("unmuteAudio"); },

        get sendChatMessage() {
            if (cache.sendChatMessage) return cache.sendChatMessage;
            const w = getWin();
            if (typeof w.sendChatMessage === "function") {
                return (cache.sendChatMessage = w.sendChatMessage);
            }
            // New web client (7.3+): the chat composer is a bound redux thunk
            // `sendNewChatThunk(text)` (returned as a Promise). It only exists
            // in the React tree while the chat panel has been rendered.
            const names = [
                "sendNewChatThunk",
                "sendChatMessage",
                "sendChatMessageThunk",
                "sendMessageThunk",
                "sendChatThunk",
                "sendMessageWithDLPCheckThunk"
            ];
            for (const name of names) {
                const fn = findReactProp(name);
                if (typeof fn === "function") {
                    // Adapt bound prop to Actions.js signature:
                    // sendChatMessage(payload, target)(dispatch, getState)
                    cache.sendChatMessage = (payload, target) => (dispatch, getState) => {
                        const text = typeof payload === "string"
                            ? payload
                            : (payload?.text ?? payload?.message ?? "");
                        return fn(text);
                    };
                    return cache.sendChatMessage;
                }
            }
            return undefined;
        },

        // Make sure the chat panel is rendered so that sendNewChatThunk is
        // present in the React tree. Returns true if the panel was opened (or
        // an open click is already in flight). In the compact bot iframes the
        // Chat button lives inside the toolbar "More" menu, so fall back to
        // More -> Chat when there is no direct "open the chat panel" button.
        ensureChatPanel() {
            const doc = getDoc();
            const w = getWin();
            const isOpen = () => {
                const btns = Array.from(doc.querySelectorAll("button"));
                if (btns.some(b => /close the chat panel/i.test(b.getAttribute("aria-label") || ""))) return true;
                // Chat panel composer ("Message everyone" / "Message <name>").
                return !!doc.querySelector('[contenteditable="true"][aria-label^="Message"], textarea[aria-label^="Message"]');
            };
            if (isOpen()) return false;
            if (cache.chatOpening && Date.now() - cache.chatOpening < 4000) return true; // click in flight
            const chatItem = () => Array.from(doc.querySelectorAll('button,[role="menuitem"]')).find(b =>
                (b.getAttribute("aria-label") || "").trim() === "Chat" && b.getClientRects().length > 0
            );
            const direct = Array.from(doc.querySelectorAll("button")).find(b =>
                /open the chat panel/i.test(b.getAttribute("aria-label") || "")
            );
            if (direct) {
                cache.chatOpening = Date.now();
                direct.click();
                return true;
            }
            const more = Array.from(doc.querySelectorAll("button")).find(b =>
                /more meeting control/i.test(b.getAttribute("aria-label") || "") || b.textContent.trim() === "More"
            );
            if (!more) return false;
            cache.chatOpening = Date.now();
            try {
                // Menu may already be open from a previous attempt.
                const open = chatItem();
                if (open) { open.click(); cache.chatOpening = 0; return true; }
                more.click();
                w.setTimeout(() => {
                    try {
                        let it = chatItem();
                        if (!it) { try { more.click(); } catch (e) { /* ignore */ } }
                        w.setTimeout(() => {
                            try { it = chatItem(); if (it) it.click(); } catch (e) { /* ignore */ }
                            cache.chatOpening = 0;
                        }, 350);
                    } catch (e) { cache.chatOpening = 0; }
                }, 300);
            } catch (e) { cache.chatOpening = 0; }
            return true;
        },

        // Normalized attendee list (new client stores it as a Map).
        get attendees() {
            const al = this.state?.attendeesList;
            if (!al) return [];
            const map = al.attendeesMap;
            // Duck-type Map: the SDK is injected in the top window but a bot's
            // state comes from its iframe realm, where `instanceof Map` fails.
            if (map && typeof map.values === "function" && typeof map.get === "function") {
                return Array.from(map.values());
            }
            if (Array.isArray(map)) return map;
            if (map && typeof map === "object") return Object.values(map);
            if (Array.isArray(al.attendeesList)) return al.attendeesList;
            if (al.attendeesList && typeof al.attendeesList === "object") return Object.values(al.attendeesList);
            return [];
        },

        get hostAttendee() {
            const hostId = this.state?.attendeesList?.hostUserId;
            return this.attendees.find(a => a?.isHost || a?.userId === hostId) || null;
        },

        recache() {
            cache = {};
        }
    };
}