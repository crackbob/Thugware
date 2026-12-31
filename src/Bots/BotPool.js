// Iframe bot pool ("Bot Meeting" core).
//
// Every bot is an <iframe> hosted inside the "💣 Thugware Bots" panel popup
// window. Why a popup *panel* and not popups-per-bot or iframes in main:
//  - the panel window has its OWN sessionStorage (a clone of main's at
//    window.open time, which we wipe), so bot previews never inherit main's
//    `easy-<mid>` (prefilled name) / stale `captchaVerifyHash` (join 9516).
//  - iframes in main's page share main's sessionStorage; Zoom's leave path
//    does sessionStorage.clear() which would nuke the main client.
//  - the shared cookie jar is still common to all windows, so before each
//    spawn we drop the wc_* meeting ticket cookies (else the bot's join
//    presents main's ticket and the server kicks main: "another platform").
//  - closing a bot is just frame.remove() — full control over every bot.
//
// Session / fingerprint strategy (see identity.js):
//  - All windows of the same meeting have to agree on the meeting-unique-id
//    (pageUUID) -> pool.uuid is captured once from the main window and forced
//    into every bot window on every guard tick (and every spawn).
//  - Everything else (laplace device ids, fingerprint cookies, sessionStorage)
//    is rotated before each spawn so the server never sees two identical
//    "devices" in the meeting.
//
// Bots are exposed as SDK instances in `window.bots` so the existing spammers
// (HandSpammer, ChatSpammer, ...) automatically drive them as well.

import SDK from "../SDK/SDK";
import config from "../config.js";
import utils from "../utils";
import identity from "../identity";
import { FakeCam as fakeCamModule, FakeMic as fakeMicModule } from "../Modules/FakeMedia";

// --- bot sound gate ---------------------------------------------------------
// Every bot window gets a gate that can cut everything it would play to the
// speakers WITHOUT touching its microphone capture:
//   - WebAudio: ctx.destination is swapped for a per-context GainNode (gain 1
//     normally, 0 while cut) that feeds the real destination; AudioNode.connect
//     to the real destination is redirected to the same gain node. Installed
//     before the bot joins audio so every later connection goes through it.
//   - media elements (<audio>/<video>): muted + volume 0 while cut (FakeMedia
//     source elements are marked __twFakeSlot and skipped).
function installSoundGate(w) {
    try {
        if (w.__twSoundGate) return w.__twSoundGate;
        const gate = { cut: true, ctxs: [], applyMedia: null };
        w.__twSoundGate = gate;
        const BC = w.BaseAudioContext || w.AudioContext;
        const AC = w.AudioContext;
        const AN = w.AudioNode && w.AudioNode.prototype;
        const desc = BC && BC.prototype ? Object.getOwnPropertyDescriptor(BC.prototype, "destination") : null;
        if (desc && desc.get && AN && AC) {
            const realGet = desc.get;
            const origConnect = AN.connect;
            gate.sinkFor = (ctx) => {
                let sink = null;
                try { sink = ctx.__twSink; } catch (e) { /* ignore */ }
                if (sink) return sink;
                try {
                    sink = ctx.createGain();
                    sink.gain.value = gate.cut ? 0 : 1;
                    origConnect.call(sink, realGet.call(ctx));
                    ctx.__twSink = sink;
                    gate.ctxs.push(ctx);
                } catch (e) { sink = null; }
                return sink;
            };
            if (!origConnect.__twSndWrapped) {
                const conn = function (dest) {
                    try {
                        if (dest && this && this.context && dest === realGet.call(this.context)) {
                            const sink = gate.sinkFor(this.context);
                            if (sink) return origConnect.apply(this, [sink].concat(Array.prototype.slice.call(arguments, 1)));
                        }
                    } catch (e) { /* fall through to the native connect */ }
                    return origConnect.apply(this, arguments);
                };
                conn.__twSndWrapped = true;
                AN.connect = conn;
            }
            try {
                Object.defineProperty(AC.prototype, "destination", {
                    configurable: true,
                    enumerable: !!desc.enumerable,
                    get: function () {
                        try { return gate.sinkFor(this) || realGet.call(this); } catch (e) { return realGet.call(this); }
                    }
                });
            } catch (e) { /* ignore */ }
        }
        gate.applyMedia = () => {
            try {
                const d = w.document;
                if (!d) return;
                const els = d.querySelectorAll("audio,video");
                for (const el of els) {
                    if (el.__twFakeSlot) continue;
                    try {
                        if (gate.cut) {
                            if (!el.muted) el.muted = true;
                            if (el.volume !== 0) el.volume = 0;
                        }
                    } catch (e) { /* ignore */ }
                }
            } catch (e) { /* ignore */ }
        };
        return gate;
    } catch (e) { return null; }
}

function setSoundCut(w, on) {
    const gate = installSoundGate(w);
    if (!gate) return false;
    gate.cut = !!on;
    try {
        for (const ctx of gate.ctxs) {
            try { const s = ctx.__twSink; if (s && s.gain) s.gain.value = gate.cut ? 0 : 1; } catch (e) { /* ignore */ }
        }
    } catch (e) { /* ignore */ }
    try { gate.applyMedia && gate.applyMedia(); } catch (e) { /* ignore */ }
    return true;
}

// --- bot CPU saver -----------------------------------------------------------
// Bots never need smooth animations: disable CSS animations/transitions and
// throttle requestAnimationFrame to ~8 fps. Zoom's UI / video paint loops slow
// down massively, the meeting logic (timers, websockets) is untouched.
function tuneBot(w) {
    try {
        if (w.__twTuned) return;
        w.__twTuned = true;
        const origRaf = w.requestAnimationFrame ? w.requestAnimationFrame.bind(w) : null;
        if (origRaf) {
            w.requestAnimationFrame = function (cb) {
                return w.setTimeout(function () {
                    try { cb(w.performance ? w.performance.now() : Date.now()); } catch (e) { /* ignore */ }
                }, 120);
            };
            w.cancelAnimationFrame = function (id) { try { w.clearTimeout(id); } catch (e) { /* ignore */ } };
        }
    } catch (e) { /* ignore */ }
}

// --- speed knobs -----------------------------------------------------------
const TICK_MS = 80;            // pilot tick: how fast a bot reacts to a new document/state
const GUARD_MS = 250;          // cookie/uuid guard cadence
const PREVIEW_COMMIT_MS = 300; // React commit wait before clicking Join (was 700)
const SPAWN_GAP_MS = 250;      // minimum gap between two bot spawns (was 900)
const SPAWN_STALE_MS = 20000;  // a loading bot older than this no longer blocks the queue
const JOIN_STALL_MS = 12000;   // in-meeting shell without a real currentUser this long -> reload & retry

function botWindows(win) {
    try {
        const w = win || window;
        if (!Array.isArray(w.bots)) w.bots = [];
        return w.bots;
    } catch (e) {
        return [];
    }
}

function withUname(url, name) {
    try {
        const u = new URL(url);
        u.searchParams.set("uname", name);
        return u.toString();
    } catch (e) {
        const clean = String(url).replace(/([?&])uname=[^&]*/g, "$1").replace(/[?&]$/, "");
        return clean + (clean.includes("?") ? "&" : "?") + "uname=" + encodeURIComponent(name);
    }
}

function randomName() {
    // Plain first names only (user request: no numbers). Prefer a name that no
    // live bot uses yet so the roster stays readable.
    try {
        const list = config.namesList || [];
        if (list.length) {
            const used = new Set();
            try { for (const b of botWindows(pool.win || window)) if (b && !b.closed) used.add(String(b.botName || "")); } catch (e) { /* ignore */ }
            for (let i = 0; i < 25; i++) {
                const nm = utils.pick(list);
                if (nm && !used.has(nm)) return nm;
            }
            return utils.pick(list) || "Bot";
        }
    } catch (e) { /* ignore */ }
    return "Bot";
}

function setNativeValue(w, input, value, force) {
    try {
        if (input.value === value && !force) return;
        const desc = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value");
        const set = (v) => { if (desc && desc.set) desc.set.call(input, v); else input.value = v; };
        // Clear first, then set: React's value tracker only fires onChange when the
        // value it last saw differs. Needed when the DOM already shows our name
        // (preview prefills from ?uname=) while React state still holds the name
        // another bot left in the shared sessionStorage -> stale name + 9516.
        set("");
        input.dispatchEvent(new w.Event("input", { bubbles: true }));
        set(value);
        input.dispatchEvent(new w.Event("input", { bubbles: true }));
        input.dispatchEvent(new w.Event("change", { bubbles: true }));
    } catch (e) {
        try { input.value = value; } catch (e2) { /* ignore */ }
    }
}

function findNameInput(doc) {
    try {
        return doc.querySelector("#input-for-name")
            || doc.querySelector('input[name="input-for-name"]')
            || Array.from(doc.querySelectorAll('input[type="text"], input:not([type])'))
                .find((i) => /name/i.test((i.placeholder || "") + " " + (i.getAttribute("aria-label") || "") + " " + (i.id || "")));
    } catch (e) {
        return null;
    }
}

function findJoinButton(doc) {
    try {
        const buttons = Array.from(doc.querySelectorAll("button"));
        const match = (b) => {
            const aria = (b.getAttribute("aria-label") || "").trim().toLowerCase();
            const text = (b.textContent || "").trim().toLowerCase();
            return aria === "join" || text === "join";
        };
        const usable = buttons.filter((b) => !b.disabled && match(b));
        // Zoom's preview page keeps aria-disabled="true" on the Join button even
        // when it is clickable (the state flag lags behind the input events), so
        // only prefer the aria-enabled one and fall back to any enabled button.
        return usable.find((b) => b.getAttribute("aria-disabled") !== "true") || usable[0] || null;
    } catch (e) {
        return null;
    }
}

/** The meeting passcode (preview page asks for it when the ticket cookie is gone). */
function meetingPasscode(pool) {
    try {
        const st = pool.sdk && pool.sdk.hooks && pool.sdk.hooks.state && pool.sdk.hooks.state.meeting;
        const p = st && (st.password || st.passcode);
        if (p) return String(p);
    } catch (e) { /* ignore */ }
    return (pool && pool.passcode) || "";
}

function findPasscodeInput(doc) {
    try {
        return doc.querySelector("#input-for-pwd")
            || doc.querySelector('input[name="input-for-pwd"]')
            || Array.from(doc.querySelectorAll('input[type="text"], input[type="password"], input:not([type])'))
                .find((i) => /passcode|password/i.test((i.placeholder || "") + " " + (i.getAttribute("aria-label") || "") + " " + (i.id || "") + " " + (i.name || ""))) || null;
    } catch (e) {
        return null;
    }
}

/** Heuristic in-meeting detection that survives DOM/class renames. */
function inMeeting(doc) {
    try {
        if (!doc || !doc.body) return false;
        if (doc.querySelector("#input-for-name")) return false; // still on preview screen
        if (doc.querySelector('#wc-footer, #foot-bar, [class*="footer-button__leave"], [class*="leave-meeting"], [class*="zm-btn--leave"]')) return true;
        const els = doc.querySelectorAll("[aria-label]");
        const limit = Math.min(els.length, 300);
        let hits = 0;
        for (let i = 0; i < limit; i++) {
            const l = (els[i].getAttribute("aria-label") || "").trim();
            if (/^(leave|leave meeting|participants|chat|mute|unmute|start video|stop video|invite|share|reactions|more|meeting info|audio|video|security|host tools|apps)$/i.test(l)) {
                hits++;
                if (hits >= 3) return true;
            }
        }
        return false;
    } catch (e) {
        return false;
    }
}

/** Click "Join with Computer Audio" if Zoom shows the audio dialog. */
function dismissAudioDialog(doc) {
    try {
        const dialogs = doc.querySelectorAll('[role="dialog"], [class*="modal"], [class*="dialog"]');
        for (const d of dialogs) {
            if (d.getClientRects().length === 0) continue; // hidden/closed dialog left in the DOM
            const txt = d.textContent || "";
            if (!/audio/i.test(txt)) continue;
            if (txt.length > 2000) continue;
            const btn = Array.from(d.querySelectorAll("button")).find((b) => {
                const t = ((b.textContent || "") + " " + (b.getAttribute("aria-label") || "")).trim();
                return /join with computer audio|join audio|computer audio/i.test(t) && !b.disabled && b.getClientRects().length > 0;
            });
            if (btn) { btn.click(); return true; }
        }
    } catch (e) { /* ignore */ }
    return false;
}

function esc(s) {
    return String(s == null ? "" : s).replace(/["&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&quot;"));
}

function statusClass(s) {
    if (s === "in-meeting") return "ok";
    if (s === "timeout" || s === "closed" || s === "dead") return "bad";
    return "warn";
}

// --- all-bot spam engine helpers -------------------------------------------
const SPAM_KINDS = ["chat", "reaction", "hand", "name"];

function spamKind(k) {
    const v = String(k == null ? "" : k).toLowerCase();
    if (v === "chat" || v === "message") return "chat";
    if (v === "react" || v === "reaction" || v === "reactions") return "reaction";
    if (v === "hand" || v === "hands") return "hand";
    if (v === "name" || v === "names") return "name";
    return "";
}

// Accepts an array or a comma-separated string; falls back to `fallback`.
function parseList(v, fallback) {
    let out = [];
    if (Array.isArray(v)) out = v.map((x) => String(x == null ? "" : x).trim()).filter(Boolean);
    else if (typeof v === "string") out = v.split(",").map((x) => x.trim()).filter(Boolean);
    if (!out.length && Array.isArray(fallback)) return fallback.slice();
    return out;
}

// Send ONE chat message from ONE bot without ever blocking: if the bot's chat
// panel is not rendered yet we ask for it and return false (caller retries).
function sendBotChat(bot, message, target, onErr) {
    try {
        if (!bot || bot.closed || !bot.hooks || !bot.actions) return false;
        if (typeof bot.hooks.sendChatMessage !== "function") {
            try { bot.hooks.ensureChatPanel(); } catch (e) { /* ignore */ }
            return false;
        }
        const res = bot.actions.sendMessage(message, null, null, target || 0);
        if (res && typeof res.catch === "function") {
            res.catch((err) => { try { if (onErr) onErr(err); } catch (e) { /* ignore */ } });
        }
        return true;
    } catch (e) {
        try { if (onErr) onErr(e); } catch (e2) { /* ignore */ }
        return false;
    }
}

const pool = {
    sdk: null,
    win: null,
    doc: null,
    uuid: null,
    nextId: 0,
    guardTimer: null,
    pilotTimer: null,
    panelWin: null,
    fallbackTimer: null,
    blockedCount: 0,
    ticks: 0,
    queue: [],
    lastSpawnAt: 0,
    soundCut: true,       // bots are silent by default (webAudio sink gain 0 + media muted)
    micDeviceId: "",      // chosen input device for every bot ("" = Zoom default)
    micTries: {},

    alive() {
        try { return botWindows(pool.win || window).filter((b) => b && !b.closed); } catch (e) { return []; }
    },

    /** Remove per-meeting preview/state keys (easy-<mid>, zoom-storage-*) from a tab's sessionStorage. */
    clearMeetingStorage(w) {
        try {
            const ss = w.sessionStorage;
            const doomed = [];
            for (let i = 0; i < ss.length; i++) {
                const k = ss.key(i);
                if (!k) continue;
                let decoded = k;
                try { decoded = atob(k); } catch (e) { /* not b64 */ }
                if (/easy-|zoom-storage/i.test(k) || /easy-|zoom-storage/i.test(decoded)) doomed.push(k);
            }
            doomed.forEach((k) => ss.removeItem(k));
            return doomed.length;
        } catch (e) { return 0; }
    },

    /**
     * Same-origin iframe bots share the panel tab's sessionStorage (easy-<mid>,
     * zoom-storage-*). An in-meeting bot writes its own sessionUserName + join
     * snapshot back there; the next bot's preview then reads that name into React
     * state and posts it with a stale captchaVerifyHash -> 9516. Once a bot is in
     * meeting, make its realm's Storage.setItem ignore those keys.
     */
    lockBotStorage(w) {
        try {
            if (!w || w.__twStorageLocked) return;
            const P = w.Storage && w.Storage.prototype;
            if (!P || !P.setItem) return;
            const orig = P.setItem;
            P.setItem = function (k, v) {
                try {
                    // Keys are stored base64-encoded ("ZWFzeS0yMTQ3Mj..." = easy-<mid>).
                    let dk = String(k);
                    try { dk = atob(dk); } catch (e2) { /* not b64 */ }
                    if (/easy-|zoom-storage/i.test(String(k)) || /easy-|zoom-storage/i.test(dk)) return;
                } catch (e) { /* ignore */ }
                return orig.apply(this, arguments);
            };
            w.__twStorageLocked = true;
        } catch (e) { /* ignore */ }
    },

    /**
     * True when the tab's shared meeting storage names a DIFFERENT participant than
     * this bot (easy-<mid>.sessionUserName or the zoom-storage-<uuid> join snapshot).
     * A clean preview mounts and writes its own keys from ?uname= -> not dirty.
     */
    sharedStoreDirty(w, botName) {
        try {
            if (!w) return false;
            const ss = w.sessionStorage;
            const items = [];
            for (let i = 0; i < ss.length; i++) {
                const k = ss.key(i);
                if (!k) continue;
                let dk = k;
                try { dk = atob(k); } catch (e) { /* raw */ }
                if (/^easy-/i.test(dk)) {
                    let o = null;
                    try { o = JSON.parse(atob(ss.getItem(k))); } catch (e) { o = null; }
                    if (o && o.sessionUserName && o.sessionUserName !== botName) return true;
                } else if (/^zoom-storage-/i.test(dk)) {
                    items.push({ k, dk });
                }
            }
            // Join snapshot: zoom-storage-latest-<mid> -> <uuid>; zoom-storage-<uuid>-<mid> -> {main:{meetingInfo:{name}}}
            let latest = null;
            items.forEach((x) => { if (/^zoom-storage-latest-/i.test(x.dk)) { try { latest = atob(ss.getItem(x.k)); } catch (e) { /* ignore */ } } });
            if (latest) {
                const snap = items.find((x) => x.dk.indexOf("zoom-storage-" + latest) === 0);
                if (snap) {
                    try {
                        const o = JSON.parse(atob(ss.getItem(snap.k)));
                        const n = o && o.main && o.main.meetingInfo && o.main.meetingInfo.name;
                        if (n && n !== botName) return true;
                    } catch (e) { /* ignore */ }
                }
            }
            return false;
        } catch (e) { return false; }
    },

    /** Make sure main's meeting sessionStorage keys are snapshotted before they are cleared. */
    ensureMainSnap() {
        try {
            if (pool.mainSsSnap || !pool.win) return;
            pool.mainSsSnap = {};
            const ss = pool.win.sessionStorage;
            for (let i = 0; i < ss.length; i++) { const k = ss.key(i); pool.mainSsSnap[k] = ss.getItem(k); }
        } catch (e) { /* ignore */ }
    },

    /** Put main's meeting sessionStorage keys back after an in-page iframe bot joined. */
    restoreMainSession() {
        try {
            if (!pool.mainSsSnap || !pool.win) return;
            const ss = pool.win.sessionStorage;
            for (const k of Object.keys(pool.mainSsSnap)) {
                if (ss.getItem(k) !== pool.mainSsSnap[k]) ss.setItem(k, pool.mainSsSnap[k]);
            }
            pool.mainSsSnap = null;
        } catch (e) { /* ignore */ }
    },

    /** Re-write the main client's wc_* ticket cookies if a bot's leave wiped/overwrote them. */
    restoreCookies() {
        try {
            if (!pool.cookieSnap || !pool.win) return 0;
            const cur = utils.cookieMap(pool.win);
            let n = 0;
            for (const name of Object.keys(pool.cookieSnap)) {
                if (cur[name] === pool.cookieSnap[name]) continue;
                utils.setCookieRaw(name, pool.cookieSnap[name], pool.win);
                n++;
            }
            return n;
        } catch (e) { return 0; }
    },

    init(sdk) {
        try {
            if (sdk && sdk.scope) pool.sdk = sdk;
            if (!pool.sdk) return;
            pool.win = pool.sdk.scope;
            pool.doc = pool.win.document;
            if (!pool.uuid) {
                const cur = (pool.win.__thugIdentityGuard && pool.win.__thugIdentityGuard.uuid) || identity.getMeetingUuid(pool.win);
                if (identity.looksLikeUuid(cur)) pool.uuid = cur;
            }
            try { pool.win.__twBotPool = pool.api; } catch (e) { /* ignore */ }
            // Modules read the top-realm `window.bots`. When the meeting runs
            // inside the #webclient iframe, pool.win is that iframe and its
            // bots array would be invisible -> point window.bots at it.
            try { if (window !== pool.win) window.bots = botWindows(pool.win); } catch (e) { /* ignore */ }
            // Snapshot main's meeting ticket cookies (wc_info, ...) so a bot's
            // leave/conf-end path (which wipes every wc_* cookie) can't log main out.
            try { if (!pool.cookieSnap) pool.cookieSnap = utils.cookieMap(pool.win, identity.COOKIE_JOIN_SESSION_RE); } catch (e) { /* ignore */ }
            if (!pool.guardTimer) pool.guardTimer = setInterval(pool.guardTick, GUARD_MS);
            if (!pool.pilotTimer) pool.pilotTimer = setInterval(pool.pilotTick, TICK_MS);
        } catch (e) {
            console.warn("[Thugware] BotPool init", e);
        }
    },

    guardTick() {
        try {
            if (!pool.win || !pool.win.document) return;
            if (!pool.uuid) {
                const cur = identity.getMeetingUuid(pool.win);
                if (identity.looksLikeUuid(cur)) pool.uuid = cur;
            }
            if (pool.uuid) identity.forceMeetingUuid(pool.win, pool.uuid);
            for (const bot of botWindows(pool.win)) {
                if (!bot || bot.closed) continue;
                try {
                    if (bot.isPopup && bot.scope && bot.scope.closed) { pool.dropBot(bot); continue; }
                    if (bot.isFrame && bot.frame && !bot.frame.isConnected) { pool.dropBot(bot); continue; }
                    if (pool.uuid) identity.forceMeetingUuid(bot.scope, pool.uuid);
                    if (bot.loaded) {
                        // Keep the chosen input device on every bot (Zoom resets it on recapture / late join).
                        try {
                            if (pool.micDeviceId && bot.hooks && bot.hooks.state.audio.activeMicrophone !== pool.micDeviceId) {
                                const now = Date.now();
                                if (now - (bot._micSetAt || 0) > 4000) { bot._micSetAt = now; pool.applyMic(bot); }
                            }
                        } catch (e) { /* ignore */ }
                    }
                } catch (e) { /* ignore */ }
            }
            identity.dismissPlatformDialog(pool.win);
        } catch (e) {
            console.warn("[Thugware] BotPool guard", e);
        }
    },

    pilotTick() {
        pool.ticks++;
        let list;
        try { list = botWindows(pool.win || window).slice(); } catch (e) { return; }
        for (const bot of list) {
            if (bot && !bot.closed) pool.processBot(bot);
        }
        // Spawn queued bots one at a time, only after the previous bot is in-meeting.
        try {
            if (pool.queue.length) {
                const now = Date.now();
                const busyNow = list.some((b) => b && !b.closed && !b.loaded && (now - (b.createdAt || 0)) < SPAWN_STALE_MS);
                if (!busyNow && now - (pool.lastSpawnAt || 0) > SPAWN_GAP_MS) {
                    const next = pool.queue.shift();
                    pool.spawn(pool.sdk, next.name, next.opts);
                }
            }
        } catch (e) { /* ignore */ }
    },

    processBot(bot) {
        try {
            const w = bot.scope;
            if (!w) return;
            if (bot.isPopup) {
                let closed = false;
                try { closed = !!w.closed; } catch (e) { closed = false; }
                if (closed) { pool.dropBot(bot); return; }
            }
            if (bot.isFrame && bot.frame && !bot.frame.isConnected) { pool.dropBot(bot); return; }
            // Evidence-based fingerprint spoof for the bot window (same
            // navigator/WebGL fields Zoom reads in the main window). Runs on
            // every pilot tick until the bot document is actually a zoom page;
            // navigation resets the realm so it re-applies per page.
            try {
                const h = w.location && w.location.hostname;
                if (h && /zoom\.us$/.test(h) && !w.__twFpSpoofed) identity.spoofFingerprint(w);
                // Sound gate: installed before the bot joins audio so every
                // WebAudio connection to the speakers goes through a gain we can
                // set to 0 (cut sound) / 1. New bots start silent.
                if (h && /zoom\.us$/.test(h)) {
                    const gate = installSoundGate(w);
                    if (gate) {
                        const want = bot.soundCut === undefined ? !!pool.soundCut : !!bot.soundCut;
                        if (gate.cut !== want) setSoundCut(w, want);
                        const now = Date.now();
                        if (gate.applyMedia && now - (w.__twSndMediaAt || 0) > 800) { w.__twSndMediaAt = now; gate.applyMedia(); }
                    }
                }
            } catch (e) { /* ignore */ }
            let doc;
            try { doc = w.document; } catch (e) { return; }
            if (!doc || !doc.body) return;
            // The bot page navigated (Rejoin, redirect, re-login): its old document's
            // store/React cache is dead. Re-arm detection and drop stale SDK caches.
            if (bot.doc !== doc) {
                bot.doc = doc;
                bot.loaded = false;
                bot.joinClicked = false;
                bot.previewAt = 0;
                bot.namedDoc = null;
                bot.status = "opening";
                try { if (bot.hooks && typeof bot.hooks.recache === "function") bot.hooks.recache(); } catch (e) { /* ignore */ }
            }
            let href = "";
            try { href = doc.location.href; } catch (e) { href = ""; }
            if (!href || href === "about:blank") return;

            if (pool.uuid) identity.forceMeetingUuid(w, pool.uuid);

            // Zoom's "Choose one of the audio conference options" dialog stays up
            // after joining (the bot is already in-meeting with it open -> "Connecting
            // to audio"). It must be dismissed BEFORE any in-meeting early-return.
            if (dismissAudioDialog(doc)) bot.audioClicks = (bot.audioClicks || 0) + 1;

            if (bot.loaded) {
                bot.status = "in-meeting";
                try { pool.patchDialogs(w); } catch (e) { /* ignore */ }
                // Idempotent: also brings bots loaded by an older bundle instance
                // (old pool timers survive a re-inject) onto the current slim/tune.
                try { pool.slimBot(w, doc); } catch (e) { /* ignore */ }
                return;
            }

            if (inMeeting(doc)) {
                // Zoom renders the in-meeting shell while it is still connecting.
                // Only count the bot as joined once its own store has a real
                // currentUser; a join that never completes (rejected ticket /
                // kicked / stale session) otherwise leaves a dead shell that
                // looks loaded forever ("You are viewing undefined's screen").
                let cuId = 0;
                try { cuId = bot.hooks?.state?.meeting?.currentUser?.userId || 0; } catch (e) { /* ignore */ }
                if (!cuId) {
                    bot.status = "joining";
                    const stuckMs = Date.now() - (bot.joinAt || bot.createdAt || Date.now());
                    if (stuckMs > JOIN_STALL_MS) {
                        bot.retries = (bot.retries || 0) + 1;
                        bot.joinClicked = false;
                        bot.previewAt = 0;
                        bot.namedDoc = null;
                        bot.status = bot.retries >= 3 ? "timeout" : "reloading";
                        if (bot.retries < 3) { try { w.location.reload(); } catch (e) { /* ignore */ } }
                    }
                    return;
                }
                bot.loaded = true;
                bot.status = "in-meeting";
                bot.joinedAt = Date.now();
                try { w.thugbot = true; } catch (e) { /* ignore */ }
                // In-page fallback bots share main's sessionStorage: give main its keys back.
                if (bot.inMainPage) { try { pool.restoreMainSession(); } catch (e) { /* ignore */ } }
                // The bot's join overwrote the shared wc_info ticket cookie with its
                // own; put main's back so main keeps presenting its own ticket.
                try { pool.restoreCookies(); } catch (e) { /* ignore */ }
                // Stop this bot from writing its name/join snapshot into the shared
                // panel sessionStorage (would poison the next bot's preview).
                try { pool.lockBotStorage(w); } catch (e) { /* ignore */ }
                // Suppress Zoom's "Leave site?" beforeunload prompt on bot close/rejoin.
                try { pool.patchDialogs(w); } catch (e) { /* ignore */ }
                // Chat panel is opened lazily by Actions.sendMessage / ensureChatPanel
                // when the Chat Spammer first needs it (no join-time warm-up cost).
                // Strip the bot iframe's UI so 10+ bots stop painting/animating.
                try { pool.slimBot(w, doc); } catch (e) { /* ignore */ }
                // Apply the chosen input device to the freshly joined bot.
                try { if (pool.micDeviceId) pool.applyMic(bot); } catch (e) { /* ignore */ }
                return;
            }

            const input = findNameInput(doc);
            if (input) {
                if (bot.retries >= 3) { bot.status = "timeout"; return; }
                if (bot.joinClicked) { bot.joinClicked = false; } // back on preview -> allow another try
                bot.status = "preview";
                // Shared-storage hygiene: the panel's sessionStorage is shared by all
                // bot iframes and the preview reads easy-<mid>.sessionUserName +
                // captchaVerifyHash from it. If another bot's join snapshot landed
                // there, the preview mounts with THAT name in React state and posts
                // it -> 9516. Clear it and remount this preview clean (bounded).
                if (bot.storeCheckDoc !== doc) {
                    bot.storeCheckDoc = doc;
                    const sharedWin = bot.inMainPage ? pool.win : pool.panelWin;
                    if (pool.sharedStoreDirty(sharedWin, bot.botName) && (bot.cleanReloads || 0) < 3) {
                        bot.cleanReloads = (bot.cleanReloads || 0) + 1;
                        if (bot.inMainPage) pool.ensureMainSnap();
                        // Freeze this document's own meeting-key writes first: the
                        // preview's beforeunload handler saves its (stale) session
                        // snapshot back into sessionStorage while reloading, which
                        // would undo the clear right below.
                        pool.lockBotStorage(w);
                        pool.clearMeetingStorage(sharedWin);
                        try { w.location.reload(); return; } catch (e) { /* ignore */ }
                    }
                }
                // Always (re)drive the name through the native setter on the first
                // tick of a preview document, even when the DOM already shows our
                // name (preview prefills from ?uname=): React's state may still hold
                // the sessionUserName another bot left in the shared sessionStorage.
                if (bot.namedDoc !== doc || input.value !== bot.botName) {
                    setNativeValue(w, input, bot.botName, true);
                    bot.namedDoc = doc;
                    bot.previewAt = Date.now();
                }
                // Preview page also asks for the meeting passcode when the ticket
                // cookie was cleared: fill it from the main client's meeting state.
                const pwdInput = findPasscodeInput(doc);
                if (pwdInput) {
                    const pc = meetingPasscode(pool);
                    if (pc && pwdInput.value !== pc) setNativeValue(w, pwdInput, pc);
                }
                // Let React commit the name before clicking Join: clicking in the
                // same tick posted a stale/empty name -> server answered 9516.
                if (!bot.previewAt) bot.previewAt = Date.now();
                const ready = Date.now() - bot.previewAt >= PREVIEW_COMMIT_MS && input.value === bot.botName;
                const joinBtn = ready ? findJoinButton(doc) : null;
                if (joinBtn) {
                    joinBtn.click();
                    bot.joinClicked = true;
                    bot.joinAt = Date.now();
                    bot.status = "joining";
                }
                return;
            }

            if (bot.joinClicked) {
                if (Date.now() - bot.joinAt > 25000) {
                    bot.retries = (bot.retries || 0) + 1;
                    bot.joinClicked = false;
                    bot.status = bot.retries >= 3 ? "timeout" : "joining";
                } else if (bot.status !== "timeout") {
                    bot.status = "joining";
                }
            } else if (bot.status !== "timeout" && bot.status !== "reloading") {
                bot.status = "opening";
            }
        } catch (e) {
            console.warn("[Thugware] BotPool pilot", e);
        }
    },

    // "Remove the junk": once a bot is in the meeting nobody looks at its iframe.
    // Hiding the whole UI with visibility:hidden keeps layout (so Zoom's buttons
    // still get real click events via .click()), but nothing is painted or
    // composited -> far less CPU with 10+ bots, and the panel stays responsive.
    slimBot(w, doc) {
        try {
            if (!doc) return;
            // CPU saver: no CSS animations/transitions, rAF throttled (~8 fps).
            tuneBot(w);
            const css = "html,body{background:#000!important}body>*{visibility:hidden!important}"
                + "*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important;caret-color:transparent!important}";
            let style = doc.getElementById("tw-slim-bot");
            if (!style) {
                style = doc.createElement("style");
                style.id = "tw-slim-bot";
                (doc.head || doc.documentElement).appendChild(style);
            }
            if (style.textContent !== css) style.textContent = css;
            w.__twSlimmed = true;
        } catch (e) { /* ignore */ }
    },

    // Zoom registers a beforeunload handler that makes the browser ask "Leave site?"
    // whenever a bot window is closed, reloaded (Rejoin) or sent to another URL.
    // Neutralise it in the bot's own realm: make returnValue/preventDefault no-ops.
    patchDialogs(w) {
        try {
            const P = w && w.BeforeUnloadEvent && w.BeforeUnloadEvent.prototype;
            if (!P) return;
            if (w.__twNoUnloadPatch) return;
            const d = Object.getOwnPropertyDescriptor(P, "returnValue");
            if (d && d.set && d.configurable !== false) Object.defineProperty(P, "returnValue", { configurable: true, enumerable: d.enumerable, get: d.get, set() {} });
            try { P.preventDefault = function () {}; } catch (e) { /* ignore */ }
            w.__twNoUnloadPatch = true;
        } catch (e) { /* ignore */ }
    },

    dropBot(bot) {
        try {
            bot.closed = true;
            bot.loaded = false;
            bot.status = "closed";
            try {
                if (bot.isFrame && bot.frame && bot.frame.isConnected) {
                    const wr = bot.frame.closest ? bot.frame.closest(".fwrap") : null;
                    (wr || bot.frame).remove();
                }
            } catch (e) { /* ignore */ }
            const list = botWindows(pool.win || window);
            const idx = list.indexOf(bot);
            if (idx !== -1) list.splice(idx, 1);
            // A bot that was in the meeting wipes every wc_* cookie on leave;
            // give main its ticket back.
            if (bot.joinedAt) pool.restoreCookies();
        } catch (e) { /* ignore */ }
    },

    closeBot(bot) {
        if (!bot) return;
        try {
            if (bot.isPopup && bot.scope && !bot.scope.closed) {
                try { bot.scope.onbeforeunload = null; pool.patchDialogs(bot.scope); } catch (e) { /* ignore */ }
                bot.scope.close();
            }
        } catch (e) { /* ignore */ }
        pool.dropBot(bot);
        if (bot.joinedAt) { try { pool.restoreCookies(); } catch (e) { /* ignore */ } }
    },

    spawn(sdk, name, opts = {}) {
        try {
            pool.init(sdk);
            if (!pool.win) return null;
            const mainWin = pool.win;
            const list = botWindows(mainWin);
            name = String(name || randomName()).slice(0, 60);
            // One bot at a time. Two bot windows loading in parallel race the shared
            // login ticket: one of them can pick up main's identity and Zoom then kicks
            // main ("joined on another platform"). Queue extra spawns until the
            // previous bot is in-meeting.
            const busy = list.some((b) => b && !b.closed && !b.loaded && (Date.now() - (b.createdAt || 0)) < SPAWN_STALE_MS);
            if (!opts.force && (busy || Date.now() - (pool.lastSpawnAt || 0) < SPAWN_GAP_MS)) {
                pool.queue.push({ name, opts: { ...opts, force: true } });
                return { queued: true, botName: name };
            }
            pool.lastSpawnAt = Date.now();
            const id = ++pool.nextId;

            if (!pool.uuid) {
                const cur = (mainWin.__thugIdentityGuard && mainWin.__thugIdentityGuard.uuid) || identity.getMeetingUuid(mainWin);
                if (identity.looksLikeUuid(cur)) pool.uuid = cur;
            }

            let url = opts.url || mainWin.location.href;
            try {
                const host = new URL(url).hostname;
                if (!/zoom\.us$/.test(host)) url = mainWin.location.href;
            } catch (e) { /* keep */ }
            // Zoom's SPA strips ?pwd= from the address bar after joining, so a bot
            // spawned from main's current URL lands on the preview page without the
            // passcode. Re-attach the passcode from the main client's meeting state.
            try {
                const u = new URL(url);
                if (!u.searchParams.get("pwd")) {
                    const pc = meetingPasscode(pool);
                    if (pc) { u.searchParams.set("pwd", pc); url = u.toString(); }
                }
            } catch (e) { /* keep */ }

            // Fresh "device" for the new window, then re-pin the meeting uuid.
            if (pool.uuid) identity.forceMeetingUuid(mainWin, pool.uuid);
            try { identity.rotateLaplace(mainWin); } catch (e) { /* ignore */ }
            try { identity.rotateCookies(mainWin); } catch (e) { /* ignore */ }
            // The web client's meeting ticket lives in shared cookies (wc_info...).
            // Drop it so the bot joins as a fresh client instead of re-using main's
            // ticket (Zoom kicks one of two windows presenting the same ticket).
            if (!pool.skipSessionClear) { try { identity.clearJoinSessionCookies(mainWin); } catch (e) { /* ignore */ } }
            if (pool.uuid) identity.forceMeetingUuid(mainWin, pool.uuid);

            // Host: the bot panel popup. Bots live there as visible iframes.
            if (!pool.panelWin || pool.panelWin.closed) { try { pool.openPanel(sdk); } catch (e) { /* ignore */ } }
            const pw = (pool.panelWin && !pool.panelWin.closed) ? pool.panelWin : null;
            let frame = null;
            let scope = null;
            let inMainPage = false;

            if (pw) {
                try {
                    // Fresh preview state for this bot: drop the meeting keys the
                    // panel's sessionStorage clone (from main) or the previous bot
                    // left behind -> no prefilled name, own captchaVerifyHash.
                    pool.clearMeetingStorage(pw);
                    const pd = pw.document;
                    frame = pd.createElement("iframe");
                    frame.className = "bframe";
                    frame.setAttribute("allow", "microphone; camera; autoplay; clipboard-write; display-capture; fullscreen");
                    frame.src = "about:blank";
                    const wrap = pd.createElement("div");
                    wrap.className = "fwrap";
                    wrap.setAttribute("data-frame-for", String(id));
                    wrap.style.cssText = "width:300px;height:190px;position:relative;border:1px solid #2a3442;border-radius:6px;overflow:hidden;background:#000;resize:both";
                    const lab = pd.createElement("div");
                    lab.textContent = "#" + id + " " + name;
                    lab.style.cssText = "position:absolute;left:0;top:0;z-index:2;background:rgba(0,0,0,.65);color:#9affb8;font:700 11px 'Segoe UI',Arial;padding:1px 6px;border-radius:0 0 5px 0;pointer-events:none";
                    wrap.appendChild(frame);
                    wrap.appendChild(lab);
                    const stage = pd.getElementById("stage") || pd.body;
                    stage.appendChild(wrap);
                    scope = frame.contentWindow;
                    try { scope.thugbot = true; } catch (e) { /* ignore */ }
                    try { pool.patchDialogs(scope); } catch (e) { /* ignore */ }
                    frame.src = withUname(url, name);
                } catch (e) {
                    console.warn("[Thugware] BotPool panel iframe failed", e);
                    try { if (frame && frame.parentElement) frame.parentElement.remove(); } catch (e2) { /* ignore */ }
                    frame = null; scope = null;
                }
            } else {
                // Popups blocked: hidden iframe inside main's page. Its sessionStorage
                // is main's, so snapshot main's meeting keys and clear them for the
                // preview; they are restored as soon as the bot is in-meeting.
                try {
                    if (!pool.mainSsSnap) {
                        pool.mainSsSnap = {};
                        const ss = mainWin.sessionStorage;
                        for (let i = 0; i < ss.length; i++) { const k = ss.key(i); pool.mainSsSnap[k] = ss.getItem(k); }
                    }
                    pool.clearMeetingStorage(mainWin);
                    frame = mainWin.document.createElement("iframe");
                    frame.id = "thugware-bot-frame-" + id;
                    frame.style.cssText = "position:fixed;left:-9999px;top:0;width:380px;height:260px;border:0;opacity:0.01;pointer-events:none;";
                    mainWin.document.body.appendChild(frame);
                    scope = frame.contentWindow;
                    try { scope.thugbot = true; } catch (e) { /* ignore */ }
                    frame.src = withUname(url, name);
                    inMainPage = true;
                } catch (e) {
                    console.warn("[Thugware] BotPool iframe fallback failed", e);
                    frame = null; scope = null;
                }
                pool.blockedCount++;
                if (pool.blockedCount === 1) {
                    try { pool.sdk?.hooks?.showToast("Popups blocked — bots running hidden (allow popups to see them)"); } catch (e) { /* ignore */ }
                }
            }
            if (!scope) return null;

            let bot;
            try { bot = new SDK(scope); } catch (e) { console.warn("[Thugware] BotPool SDK", e); bot = { scope, hooks: null, actions: null }; }
            bot.botName = name;
            bot.botId = id;
            bot.botWindow = pw || null;
            bot.frame = frame;
            bot.isPopup = false;
            bot.isFrame = true;
            bot.inMainPage = inMainPage;
            bot.previewAt = 0;
            bot.loaded = false;
            bot.closed = false;
            bot.joinClicked = false;
            bot.joinAt = 0;
            bot.retries = 0;
            bot.audioClicks = 0;
            bot.status = "opening";
            bot.createdAt = Date.now();
            list.push(bot);
            return bot;
        } catch (e) {
            console.warn("[Thugware] BotPool spawn", e);
            return null;
        }
    },

    snapshot() {
        try {
            const list = botWindows(pool.win || window);
            const out = [];
            for (const b of list) {
                if (!b || b.closed) continue;
                let name = b.botName || "Bot";
                let muted = false, hand = false, video = false, isHost = false;
                if (b.loaded) {
                    try {
                        const cu = b.hooks?.state?.meeting?.currentUser;
                        if (cu) {
                            if (cu.displayName) name = cu.displayName;
                            muted = !!cu.muted;
                            hand = !!cu.bRaiseHand;
                            video = !!cu.bVideoOn;
                            isHost = cu.userRole === 1 || !!cu.isHost;
                        }
                    } catch (e) { /* ignore */ }
                }
                out.push({
                    id: b.botId, name, status: b.status || "opening", muted, hand, video, isHost,
                    sound: b.loaded ? pool.soundOf(b) : !!pool.soundCut,
                    fakeCam: b.loaded && pool.botFakeOn(b, "video"),
                    fakeMic: b.loaded && pool.botFakeOn(b, "audio")
                });
            }
            return out;
        } catch (e) {
            return [];
        }
    },

    rejoin(bot) {
        try {
            // A reloaded iframe bot would mount its preview with the shared panel
            // sessionStorage (its own old name + captchaVerifyHash, or another
            // bot's) -> 9516. Clear the meeting keys first so it starts clean.
            if (bot.isFrame) {
                if (bot.inMainPage) {
                    try {
                        if (pool.win && !pool.mainSsSnap) {
                            pool.mainSsSnap = {};
                            const ss = pool.win.sessionStorage;
                            for (let i = 0; i < ss.length; i++) { const k = ss.key(i); pool.mainSsSnap[k] = ss.getItem(k); }
                        }
                        pool.clearMeetingStorage(pool.win);
                    } catch (e) { /* ignore */ }
                } else if (pool.panelWin && !pool.panelWin.closed) {
                    pool.clearMeetingStorage(pool.panelWin);
                }
            }
            bot.loaded = false;
            bot.joinClicked = false;
            bot.joinAt = 0;
            bot.retries = 0;
            bot.previewAt = 0;
            bot.namedDoc = null;
            bot.status = "reloading";
            bot.scope.location.reload();
        } catch (e) {
            console.warn("[Thugware] BotPool rejoin", e);
        }
    },

    act(act, id, arg) {
        try {
            const bot = botWindows(pool.win || window).find((b) => b && b.botId === Number(id));
            if (!bot) return false;
            const actions = bot.actions;
            const hooks = bot.hooks;
            const cu = () => hooks?.state?.meeting?.currentUser || {};
            switch (act) {
                case "mutetoggle": {
                    const u = cu();
                    actions.toggleMute(!u.muted);
                    return true;
                }
                case "hand": {
                    const u = cu();
                    actions.toggleHand(!u.bRaiseHand);
                    return true;
                }
                case "rename": {
                    const nm = String(arg || "").trim();
                    if (!nm) return false;
                    actions.changeUsername(nm);
                    bot.botName = nm;
                    return true;
                }
                case "cam": {
                    const u = cu();
                    if (u.bVideoOn) actions.toggleVideo(false);
                    return true;
                }
                case "chat1": {
                    const cm = pool.spamText("chat") || "👋";
                    return sendBotChat(bot, cm, 0, (err) => {
                        try { pool.sdk?.hooks?.showToast?.("Bot chat: " + ((err && err.message) || err)); } catch (e2) { /* ignore */ }
                    });
                }
                case "react1": {
                    const rl = pool.spamList("reaction");
                    if (!rl.length) return false;
                    actions.sendReaction(rl[Math.floor(Math.random() * rl.length)]);
                    return true;
                }
                case "fakecam":
                    return pool.botFake(bot, "video");
                case "fakemic":
                    return pool.botFake(bot, "audio");
                case "sound": {
                    const cur = pool.soundOf(bot);
                    return pool.setBotSound(bot, arg === undefined ? !cur : !!arg);
                }
                case "rejoin":
                    pool.rejoin(bot);
                    return true;
                case "close":
                    pool.closeBot(bot);
                    return true;
                default:
                    return false;
            }
        } catch (e) {
            console.warn("[Thugware] BotPool act " + act, e);
            try { pool.sdk?.hooks?.showToast("Bot action failed: " + (e?.message || e)); } catch (e2) { /* ignore */ }
            return false;
        }
    },

    muteAll(on = true) {
        for (const b of pool.alive()) {
            try {
                if (!b.loaded) continue;
                const u = b.hooks?.state?.meeting?.currentUser;
                if (!u) continue;
                if (!!u.muted !== !!on) b.actions.toggleMute(!!on);
            } catch (e) { /* ignore */ }
        }
    },

    handAll(on = true) {
        for (const b of pool.alive()) {
            try {
                if (!b.loaded) continue;
                const u = b.hooks?.state?.meeting?.currentUser;
                if (!u) continue;
                if (!!u.bRaiseHand !== !!on) b.actions.toggleHand(!!on);
            } catch (e) { /* ignore */ }
        }
    },

    camOffAll() {
        for (const b of pool.alive()) {
            try {
                if (!b.loaded) continue;
                const u = b.hooks?.state?.meeting?.currentUser;
                if (u && u.bVideoOn) b.actions.toggleVideo(false);
            } catch (e) { /* ignore */ }
        }
    },

    rejoinAll() {
        for (const b of pool.alive()) pool.rejoin(b);
    },

    closeAll() {
        for (const b of pool.alive().slice()) pool.closeBot(b);
    },

    // ---------- bot sound / input device / fake media (2026-12-31) ----------
    toast(msg) { try { pool.sdk?.hooks?.showToast?.(msg); } catch (e) { /* ignore */ } },

    /** True when this bot's speaker output is cut (silent). */
    soundOf(bot) {
        try { const g = bot && bot.scope && bot.scope.__twSoundGate; return g ? !!g.cut : (bot && bot.soundCut !== undefined ? !!bot.soundCut : !!pool.soundCut); } catch (e) { return false; }
    },

    setBotSound(bot, cut) {
        try {
            if (!bot || !bot.scope) return false;
            bot.soundCut = !!cut;
            return setSoundCut(bot.scope, !!cut);
        } catch (e) { return false; }
    },

    /** Cut (silent) or restore the sound of EVERY bot. Returns the new cut state. */
    cutSoundAll(on) {
        pool.soundCut = on === undefined ? !pool.soundCut : !!on;
        for (const b of pool.alive()) pool.setBotSound(b, pool.soundCut);
        return pool.soundCut;
    },

    /** File selected in the main panel's Fake Cam ("video") / Fake Mic ("audio") module. */
    fakeFile(kind) {
        try {
            const p = window.__thugPanel || (pool.win && pool.win.__thugPanel);
            const holder = p && p.buttonContainer;
            if (!holder) return null;
            const title = kind === "video" ? "Fake Cam" : "Fake Mic";
            const btn = Array.from(holder.querySelectorAll(".Thugware-button")).find((b) => b.moduleTitle === title);
            const f = btn && btn.moduleSettings && btn.moduleSettings.file;
            return f && typeof f.size === "number" && f.size > 0 ? f : null;
        } catch (e) { return null; }
    },

    botFakeOn(bot, kind) {
        try { const c = bot && bot.scope && bot.scope.__thugFakeMedia; return !!(c && c[kind] && c[kind].el && c[kind].el.isConnected); } catch (e) { return false; }
    },

    /** Toggle Fake Cam (kind "video") / Fake Mic (kind "audio") on ONE bot. */
    botFake(bot, kind) {
        try {
            if (!bot || !bot.loaded || !bot.actions || !bot.hooks) { pool.toast("Bot not in meeting yet"); return false; }
            const file = pool.fakeFile(kind);
            if (!file) { pool.toast((kind === "video" ? "Fake Cam" : "Fake Mic") + ": pick a file in the main module's settings first"); return false; }
            const fn = kind === "video" ? fakeCamModule : fakeMicModule;
            const r = fn.call({ scope: bot.scope, hooks: bot.hooks, actions: bot.actions, botId: bot.botId, isBotSdk: true, showToast: null }, { moduleSettings: { file } });
            return r !== false;
        } catch (e) { console.warn("[Thugware] botFake", e); return false; }
    },

    /** Turn Fake Cam / Fake Mic on (or off) on EVERY loaded bot. on undefined = toggle. */
    fakeAll(kind, on) {
        try {
            const bots = pool.alive().filter((b) => b && b.loaded);
            const want = on === undefined ? !bots.some((b) => pool.botFakeOn(b, kind)) : !!on;
            if (want && !pool.fakeFile(kind)) { pool.toast((kind === "video" ? "Fake Cam" : "Fake Mic") + ": pick a file in the main module's settings first"); return false; }
            let n = 0;
            for (const b of bots) {
                if (pool.botFakeOn(b, kind) !== want) { try { if (pool.botFake(b, kind)) n++; } catch (e) { /* ignore */ } }
            }
            return n;
        } catch (e) { return false; }
    },

    /** Input devices exactly as Zoom's own microphone dropdown knows them. */
    micDevices() {
        try {
            let best = [];
            const consider = (l) => { if (Array.isArray(l) && l.length > best.length) best = l; };
            try { consider(pool.sdk && pool.sdk.hooks && pool.sdk.hooks.state.audio.microphoneDevicesList); } catch (e) { /* ignore */ }
            for (const b of pool.alive()) { if (b && b.loaded) { try { consider(b.hooks.state.audio.microphoneDevicesList); } catch (e) { /* ignore */ } } }
            const seen = new Set();
            const out = [];
            for (const d of best) {
                if (!d || !d.deviceId || seen.has(d.deviceId)) continue;
                seen.add(d.deviceId);
                out.push({ deviceId: String(d.deviceId), label: String(d.label || d.labelWithoutDeviceType || d.deviceId) });
            }
            return out;
        } catch (e) { return []; }
    },

    /** Make one bot switch its microphone to `id` (same thunk Zoom's dropdown calls). */
    applyMicId(bot, id) {
        try {
            if (!id || !bot || !bot.loaded) return false;
            const cur = bot.hooks.state.audio.activeMicrophone;
            if (cur === id) return true;
            const thunk = bot.hooks.findReactProp("manuallyChangeMicrophoneThunk");
            if (typeof thunk !== "function") return false;
            const wasMuted = !!bot.hooks.state.meeting.currentUser?.muted;
            thunk(id);
            bot._micSetAt = Date.now();
            // Zoom unmutes when the microphone is recaptured; keep a muted bot muted.
            if (wasMuted) {
                setTimeout(() => { try { const u = bot.hooks?.state?.meeting?.currentUser; if (bot.loaded && u && !u.muted) bot.actions.toggleMute(true); } catch (e) { /* ignore */ } }, 1800);
            }
            return true;
        } catch (e) { return false; }
    },

    /** Re-apply the chosen input device to one bot (used for late joins). */
    applyMic(bot) {
        return pool.micDeviceId ? pool.applyMicId(bot, pool.micDeviceId) : false;
    },

    /** Choose the input device EVERY bot uses ("" = Zoom default). Returns bots switched. */
    setMic(deviceId) {
        pool.micDeviceId = String(deviceId || "");
        pool.micTries = {};
        const target = pool.micDeviceId || "default";
        let n = 0;
        for (const b of pool.alive()) { if (b && b.loaded) { try { if (pool.applyMicId(b, target)) n++; } catch (e) { /* ignore */ } } }
        return n;
    },

    // ---------- All-bot spam engine (chat / reaction / hand / name) ----------
    // Every kind has its own timer. Each tick iterates the CURRENT loaded bots
    // and each bot has its own next-due stamp so the bots are spread across the
    // interval instead of all hitting the server on the same millisecond.
    spamRuns: {},

    spamInit() {
        if (!pool.spamRuns) pool.spamRuns = {};
        for (const k of SPAM_KINDS) {
            if (!pool.spamRuns[k]) {
                pool.spamRuns[k] = {
                    on: false, interval: k === "chat" ? 350 : 250, timer: null, due: {},
                    sent: 0, errors: 0, lastError: "", lastAt: 0, bots: 0, waiting: 0,
                    message: "", list: [], idx: 0, target: 0, tickMs: 0
                };
            }
        }
        return pool.spamRuns;
    },

    /** Defaults for the spam controls: reuse the main panel modules' settings (read-only). */
    spamDefaults() {
        const out = { message: "", reactions: [], names: [] };
        try {
            const w = pool.win || window;
            const p = w.__thugPanel;
            const holder = (p && p.buttonContainer) || (w.document && w.document);
            const list = holder && holder.querySelectorAll ? holder.querySelectorAll(".Thugware-button") : [];
            for (const b of list) {
                try {
                    const t = b && b.moduleTitle;
                    const cfg = (b && b.moduleSettings) || {};
                    if (t === "Chat Spammer" && !out.message && cfg.message) out.message = String(cfg.message).trim();
                    if (t === "Reaction Spammer" && !out.reactions.length) out.reactions = parseList(cfg.reactions, []);
                    if (t === "Name Spammer" && !out.names.length) out.names = parseList(cfg.names, []);
                } catch (e) { /* ignore */ }
            }
        } catch (e) { /* ignore */ }
        if (!out.message) out.message = "Hello from the bots";
        if (!out.reactions.length) out.reactions = ["💀", "🍆", "💩"];
        if (!out.names.length) out.names = ["Thugware Bot", "Spoiler", "Zoom User", "Guest"];
        return out;
    },

    /** Current value of a spam input in the popup panel (or the fallback panel). */
    spamInput(id) {
        try {
            const w = (pool.panelWin && !pool.panelWin.closed) ? pool.panelWin : null;
            const el = w && w.document ? w.document.getElementById(id) : null;
            if (el && typeof el.value === "string") return el.value;
        } catch (e) { /* ignore */ }
        try {
            const el2 = pool.doc && pool.doc.getElementById ? pool.doc.getElementById(id) : null;
            if (el2 && typeof el2.value === "string") return el2.value;
        } catch (e) { /* ignore */ }
        return "";
    },

    spamText(kind) {
        try {
            if (spamKind(kind) !== "chat") return "";
            const typed = String(pool.spamInput("spam-msg") || "").trim();
            if (typed) return typed;
            const run = pool.spamInit().chat;
            if (run && run.message) return run.message;
            return pool.spamDefaults().message || "👋";
        } catch (e) { return "👋"; }
    },

    spamList(kind) {
        try {
            const k = spamKind(kind);
            if (k !== "reaction" && k !== "name") return [];
            const typed = parseList(pool.spamInput(k === "reaction" ? "spam-react-list" : "spam-names"), []);
            if (typed.length) return typed;
            const run = pool.spamInit()[k];
            if (run && Array.isArray(run.list) && run.list.length) return run.list;
            const d = pool.spamDefaults();
            return k === "reaction" ? d.reactions : d.names;
        } catch (e) { return []; }
    },

    /** spam(kind, true, opts) starts (or restarts with new opts); spam(kind, false) stops. */
    spam(kind, on, opts) {
        try {
            const k = spamKind(kind);
            if (!k) return false;
            const run = pool.spamInit()[k];
            if (on === undefined || on === null) on = !run.on;
            if (!on) { pool.stopSpam(k); return false; }
            if (run.timer) { try { clearInterval(run.timer); } catch (e) { /* ignore */ } run.timer = null; }
            run.due = {};
            run.waiting = 0;
            opts = opts || {};
            const defs = pool.spamDefaults();
            let interval = Number(opts.interval);
            if (!isFinite(interval) || interval <= 0) interval = k === "chat" ? 350 : 250;
            interval = Math.max(100, Math.min(60000, Math.floor(interval)));
            run.interval = interval;
            run.target = Number(opts.target) || 0;
            if (k === "chat") run.message = String(opts.message == null ? "" : opts.message).trim() || defs.message || "Hello from the bots";
            if (k === "reaction") run.list = parseList(opts.reactions, defs.reactions);
            if (k === "name") run.list = parseList(opts.names, defs.names);
            if (k === "reaction" || k === "name") run.idx = 0;
            run.on = true;
            run.tickMs = Math.max(30, Math.min(250, Math.floor(interval / 4)));
            run.timer = setInterval(() => {
                try { pool.spamTick(k); } catch (e) {
                    try { run.errors++; run.lastError = String((e && e.message) || e); } catch (e2) { /* ignore */ }
                }
            }, run.tickMs);
            try { pool.spamTick(k); } catch (e) { /* ignore */ }
            return true;
        } catch (e) {
            console.warn("[Thugware] BotPool spam " + kind, e);
            return false;
        }
    },

    spamFire(kind, bot, run) {
        try {
            if (!bot || bot.closed || !bot.actions) return false;
            const actions = bot.actions;
            const hooks = bot.hooks;
            if (kind === "chat") {
                const ok = sendBotChat(bot, run.message, run.target, (err) => {
                    run.errors++;
                    run.lastError = String((err && err.message) || err || "send failed");
                });
                if (ok) { run.sent++; run.lastAt = Date.now(); }
                return ok;
            }
            if (kind === "reaction") {
                const list = run.list || [];
                if (!list.length) return false;
                const emoji = list[run.idx % list.length];
                run.idx = (run.idx + 1) % list.length;
                actions.sendReaction(emoji);
                run.sent++; run.lastAt = Date.now();
                return true;
            }
            if (kind === "name") {
                const list = run.list || [];
                if (!list.length) return false;
                const nm = list[run.idx % list.length];
                run.idx = (run.idx + 1) % list.length;
                actions.changeUsername(nm);
                run.sent++; run.lastAt = Date.now();
                return true;
            }
            if (kind === "hand") {
                // Always read fresh redux state (same as HandSpammer).
                const u = hooks && hooks.state && hooks.state.meeting && hooks.state.meeting.currentUser;
                if (!u) return false;
                actions.toggleHand(!u.bRaiseHand);
                run.sent++; run.lastAt = Date.now();
                return true;
            }
            return false;
        } catch (e) {
            try { run.errors++; run.lastError = String((e && e.message) || e); } catch (e2) { /* ignore */ }
            return false;
        }
    },

    spamTick(kind) {
        const run = pool.spamRuns && pool.spamRuns[kind];
        if (!run || !run.on) return;
        const now = Date.now();
        const interval = run.interval || 350;
        const bots = pool.alive().filter((b) => b && b.loaded && !b.closed && b.hooks && b.actions);
        const n = bots.length;
        run.bots = n;
        if (!n) { run.waiting = 0; return; }
        const live = {};
        let waiting = 0;
        for (let i = 0; i < n; i++) {
            const b = bots[i];
            const key = String(b.botId != null ? b.botId : ("i" + i));
            live[key] = 1;
            let due = run.due[key];
            if (due == null) {
                // First sight of this bot: spread the bots across the period.
                due = now + Math.round(interval * 0.8 * (n > 1 ? i / n : 0));
                run.due[key] = due;
            }
            if (now < due) continue;
            run.due[key] = now + interval;
            const fired = pool.spamFire(kind, b, run);
            if (!fired && kind === "chat") waiting++;
        }
        run.waiting = waiting;
        for (const k in run.due) { if (!live[k]) delete run.due[k]; }
    },

    stopSpam(kind) {
        try {
            const runs = pool.spamInit();
            const ks = kind == null ? SPAM_KINDS.slice() : [spamKind(kind)].filter(Boolean);
            for (const k of ks) {
                const run = runs[k];
                if (!run) continue;
                run.on = false;
                if (run.timer) { try { clearInterval(run.timer); } catch (e) { /* ignore */ } run.timer = null; }
                run.due = {};
                run.waiting = 0;
            }
        } catch (e) { /* ignore */ }
    },

    spamState() {
        const out = {};
        try {
            const runs = pool.spamInit();
            for (const k of SPAM_KINDS) {
                const r = runs[k] || {};
                out[k] = {
                    on: !!r.on, interval: r.interval || 0, sent: r.sent || 0, errors: r.errors || 0,
                    lastError: r.lastError || "", lastAt: r.lastAt || 0, bots: r.bots || 0, waiting: r.waiting || 0
                };
            }
        } catch (e) { /* ignore */ }
        for (const k of SPAM_KINDS) {
            if (!out[k]) out[k] = { on: false, interval: 0, sent: 0, errors: 0, lastError: "", lastAt: 0, bots: 0, waiting: 0 };
        }
        return out;
    },

    // ---------- Bot control panel ----------
    rowsHtml(rows) {
        if (!rows.length) {
            return '<div class="empty"><div class="empty-ico">🤖</div><b>No bots yet</b><br>Click <b>＋ Add Bot</b> above, or use <b>Bot Meeting</b> in the main Thugware panel.</div>';
        }
        let h = '';
        for (const b of rows) {
            const loaded = b.status === "in-meeting";
            const st = statusClass(b.status);
            const flags = [];
            if (loaded) {
                flags.push('<span class="chip ' + (b.muted ? "on amber" : "dim") + '">' + (b.muted ? "🔇 muted" : "🔊 live") + '</span>');
                flags.push('<span class="chip ' + (b.hand ? "on blue" : "dim") + '">' + (b.hand ? "✋ hand up" : "✋ hand down") + '</span>');
                flags.push('<span class="chip ' + (b.video ? "on green" : "dim") + '">' + (b.video ? "📷 cam on" : "📷 cam off") + '</span>');
                flags.push('<span class="chip ' + (b.fakeCam ? "on green" : "dim") + '">' + (b.fakeCam ? "🎥 fake cam" : "🎥 fake cam off") + '</span>');
                flags.push('<span class="chip ' + (b.fakeMic ? "on green" : "dim") + '">' + (b.fakeMic ? "🎙 fake mic" : "🎙 fake mic off") + '</span>');
                flags.push('<span class="chip ' + (b.sound ? "on red" : "dim") + '" title="Bot speaker output">' + (b.sound ? "🔇 sound off" : "🔈 sound on") + '</span>');
                if (b.isHost) flags.push('<span class="chip on purple">👑 host</span>');
            } else {
                flags.push('<span class="chip dim">… ' + esc(b.status) + '</span>');
            }
            h += '<div class="bot st-' + st + '">'
                + '<div class="line1"><span class="avatar">' + esc(String(b.name || "?").slice(0, 1).toUpperCase()) + '</span>'
                + '<span class="nm" title="' + esc(b.name) + '">' + esc(b.name) + '</span>'
                + '<span class="st ' + st + '">' + esc(b.status) + '</span>'
                + '<span class="id">#' + b.id + '</span></div>'
                + '<div class="flags">' + flags.join('') + '</div>'
                + '<div class="acts">'
                + '<button class="big ' + (b.muted ? "go-unmute" : "go-mute") + '" data-act="mutetoggle" data-id="' + b.id + '" title="' + (b.muted ? "Unmute this bot" : "Mute this bot") + '">' + (b.muted ? "🔊 Unmute" : "🔇 Mute") + '</button>'
                + '<button data-act="hand" data-id="' + b.id + '" title="Raise / lower hand">' + (b.hand ? "👇 Lower" : "✋ Raise") + '</button>'
                + '<button data-act="cam" data-id="' + b.id + '" title="Turn camera off">📷 Cam off</button>'
                + '<button class="' + (b.fakeCam ? "on" : "") + '" data-act="fakecam" data-id="' + b.id + '" title="Fake Cam on this bot (uses the Fake Cam video file)">🎥 Fake cam</button>'
                + '<button class="' + (b.fakeMic ? "on" : "") + '" data-act="fakemic" data-id="' + b.id + '" title="Fake Mic on this bot (uses the Fake Mic audio file)">🎙 Fake mic</button>'
                + '<button class="' + (b.sound ? "on-amber" : "") + '" data-act="sound" data-id="' + b.id + '" title="Cut / restore this bot\'s speaker sound">' + (b.sound ? "🔇 Sound off" : "🔊 Sound on") + '</button>'
                + '<button data-act="chat1" data-id="' + b.id + '" title="Send one chat message from this bot">💬 Say</button>'
                + '<button data-act="react1" data-id="' + b.id + '" title="Send one reaction from this bot">😀 React</button>'
                + '<button data-act="rejoin" data-id="' + b.id + '" title="Reload this bot (rejoin)">🔄 Rejoin</button>'
                + '<button data-act="close" data-id="' + b.id + '" class="warn" title="Close this bot window">✖ Close</button>'
                + '</div>'
                + '<div class="ren"><input class="rn" data-rn="' + b.id + '" value="' + esc(b.name) + '" placeholder="new bot name" title="Type a new name then click Rename (or press Enter)">'
                + '<button data-act="rename" data-id="' + b.id + '">✎ Rename</button></div>'
                + '</div>';
        }
        return h;
    },

    panelHtml() {
        let sd = { message: "Hello from the bots", reactions: ["💀", "🍆", "💩"], names: ["Thugware Bot", "Spoiler", "Zoom User", "Guest"] };
        try { sd = pool.spamDefaults() || sd; } catch (e) { /* ignore */ }
        const soundCut = !!pool.soundCut;
        return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>💣 Thugware Bots</title><style>'
            + ':root{--bg:#0b0e13;--card:#151b24;--line:#26303d;--txt:#e9eef5;--dim:#7d8a9c;--green:#2ee65a;--amber:#ffd166;--red:#ff7b7b;--blue:#7cc4ff;--purple:#d0a2ff}'
            + '*{box-sizing:border-box}'
            + 'html,body{margin:0;background:radial-gradient(1200px 500px at 110% -10%,#12261a 0%,transparent 60%),#0b0e13;color:#e9eef5;font:13px/1.45 "Segoe UI",system-ui,Arial,sans-serif}'
            + 'header{padding:14px 16px 12px;display:flex;align-items:center;gap:9px;border-bottom:1px solid #26303d;background:linear-gradient(135deg,#132119,#0d1117 70%)}'
            + 'header h1{font-size:16px;margin:0;letter-spacing:1.4px;flex:1;color:#2ee65a;text-shadow:0 0 14px rgba(46,230,90,.35);font-weight:800}'
            + '.pill{display:inline-flex;align-items:center;gap:4px;padding:2px 10px;border-radius:999px;font-size:11px;font-weight:700;background:#16241c;color:#8ff0a8;border:1px solid #2b4a35}'
            + '.pill.zero{background:#2a1b1d;color:#f0a0a0;border-color:#4a2b2f}'
            + '.toolbar{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-bottom:1px solid #26303d;background:rgba(13,17,23,.92);position:sticky;top:0;z-index:5}'
            + '.trow{display:flex;flex-wrap:wrap;align-items:center;gap:6px}'
            + '.tlabel{flex:none;width:54px;font-size:10px;letter-spacing:1.2px;text-transform:uppercase;color:#7d8a9c;font-weight:800}'
            + 'button{background:#1c2430;color:#e9eef5;border:1px solid #313d4e;border-radius:8px;padding:5px 10px;cursor:pointer;font:600 12px "Segoe UI",system-ui,Arial,sans-serif;white-space:nowrap;transition:background .12s,border-color .12s,transform .06s;display:inline-flex;align-items:center;gap:4px}'
            + 'button:hover{background:#27323f;border-color:#4a5b73;transform:translateY(-1px)}'
            + 'button:active{transform:translateY(0) scale(.97)}'
            + 'button.warn{background:#2f181b;border-color:#5c2a30;color:#ff9d9d}button.warn:hover{background:#47222a;border-color:#a33}'
            + 'button.focus{background:linear-gradient(180deg,#1f5a31,#174023);border-color:#2fa452;color:#d6ffe2}button.focus:hover{background:linear-gradient(180deg,#26703d,#1a4c2a);border-color:#3fce6c}'
            + 'button.on{background:#154a26;border-color:#2fb456;color:#c9ffd8;box-shadow:0 0 10px rgba(46,230,90,.25)}'
            + 'button.on-amber{background:#4a3410;border-color:#a87a28;color:#ffe2a0}'
            + 'button.big{font-size:12.5px;padding:6px 12px}'
            + 'button.go-mute{background:#3a2c12;border-color:#6b5220;color:#ffd166}button.go-mute:hover{background:#553f17;border-color:#c79a3a}'
            + 'button.go-unmute{background:#123d1d;border-color:#2c7a45;color:#9affb8}button.go-unmute:hover{background:#1b5a2d;border-color:#46c96c}'
            + 'input[type=text],select{background:#0a0e14;border:1px solid #2c3747;color:#e9eef5;border-radius:7px;padding:5px 8px;font:12px "Segoe UI",system-ui,Arial,sans-serif}'
            + 'input[type=text]:focus,select:focus{outline:none;border-color:#2ee65a;box-shadow:0 0 0 2px rgba(46,230,90,.18)}'
            + 'select{max-width:260px}'
            + 'input.msg{flex:1;min-width:150px}'
            + 'input.sm{width:120px}'
            + '#flash{display:none;padding:7px 14px;font-weight:600;font-size:12.5px;background:#123d1d;color:#a9ffc2;border-bottom:1px solid #2c7a45}'
            + '#flash.err{background:#3d1414;color:#ffb8b8;border-color:#7a2c2c}'
            + '#flash.show{display:block;animation:pop .18s ease-out}'
            + '@keyframes pop{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}'
            + '#stage{display:flex;flex-wrap:wrap;gap:8px;padding:10px 12px;border-bottom:1px solid #26303d;background:#07090c}'
            + '#stage:empty{display:none}'
            + '.fwrap{box-shadow:0 2px 12px rgba(0,0,0,.55);border-radius:6px}'
            + '.fwrap iframe{width:100%;height:100%;border:0;display:block;background:#000;border-radius:6px}'
            + '#rows{padding:12px;display:flex;flex-direction:column;gap:10px}'
            + '.bot{background:linear-gradient(180deg,#161d27,#121821);border:1px solid #26303d;border-left:4px solid #5b6778;border-radius:12px;padding:10px 12px 11px;box-shadow:0 2px 10px rgba(0,0,0,.25)}'
            + '.bot.st-in-meeting{border-left-color:#2ee65a;background:linear-gradient(100deg,#13251a,#141b24 60%)}'
            + '.bot.st-timeout,.bot.st-dead,.bot.st-closed{border-left-color:#f87171}'
            + '.bot.st-opening,.bot.st-loading,.bot.st-joining,.bot.st-queued,.bot.st-preparing,.bot.st-reloading,.bot.st-waiting{border-left-color:#fbbf24}'
            + '.line1{display:flex;align-items:center;gap:8px}'
            + '.avatar{width:26px;height:26px;flex:none;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-weight:800;font-size:12px;background:linear-gradient(135deg,#1f3d2a,#173049);color:#9affb8;border:1px solid #2b4a3a}'
            + '.st-in-meeting .avatar{background:linear-gradient(135deg,#1e5c31,#143d22);color:#d6ffe2;box-shadow:0 0 8px rgba(46,230,90,.3)}'
            + '.nm{font-weight:800;font-size:14.5px;max-width:230px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block}'
            + '.id{color:#5b6678;font-size:11px;margin-left:auto}'
            + '.st{display:inline-block;padding:1px 8px;border-radius:999px;font-size:10px;font-weight:800;letter-spacing:.5px;text-transform:uppercase;background:#232b37;color:#a7b1c2}'
            + '.st.ok{background:#123d1d;color:#5be088}'
            + '.st.warn{background:#3d2e12;color:#fbbf24}'
            + '.st.bad{background:#3d1212;color:#f87171}'
            + '.flags{display:flex;flex-wrap:wrap;gap:4px;margin:7px 0 8px}'
            + '.chip{display:inline-block;padding:1px 7px;border-radius:6px;font-size:10.5px;font-weight:700;background:#1a212b;color:#68758a}'
            + '.chip.on.amber{background:#4a3410;color:#ffd166;box-shadow:0 0 0 1px #8a6520 inset}'
            + '.chip.on.blue{background:#14304d;color:#7cc4ff;box-shadow:0 0 0 1px #2b5c8a inset}'
            + '.chip.on.green{background:#123d1d;color:#6ee796;box-shadow:0 0 0 1px #2b6b3f inset}'
            + '.chip.on.red{background:#40181c;color:#ff9d9d;box-shadow:0 0 0 1px #7a2c33 inset}'
            + '.chip.on.purple{background:#31184a;color:#d0a2ff}'
            + '.acts{display:flex;flex-wrap:wrap;gap:5px}'
            + '.ren{display:flex;gap:5px;margin-top:8px}'
            + '.rn{flex:1;min-width:90px}'
            + '.empty{padding:34px 16px;text-align:center;color:#7d8a9c;font-size:13px;line-height:1.7}'
            + '.empty-ico{font-size:34px;margin-bottom:6px}'
            + '.foot{padding:9px 14px;color:#5f6c80;font-size:11px;border-top:1px solid #26303d}'
            + '</style></head><body>'
            + '<header><h1>💣 THUGWARE BOTS</h1><span id="cnt" class="pill">0 bots</span><span id="inc" class="pill zero">0 in meeting</span></header>'
            + '<div class="toolbar">'
            + '<div class="trow"><span class="tlabel">Bots</span>'
            + '<button class="focus" data-act="add" title="Add a bot iframe to this window">＋ Add Bot</button>'
            + '<button data-act="rejoinall" title="Reload every bot window (rejoin)">🔄 Rejoin All</button>'
            + '<button data-act="closeall" class="warn" title="Close every bot window">✖ Close All</button></div>'
            + '<div class="trow"><span class="tlabel">Audio</span>'
            + '<button data-act="muteall" title="Mute all bots">🔇 Mute All</button>'
            + '<button data-act="unmuteall" title="Unmute all bots">🔊 Unmute All</button>'
            + '<button data-act="soundall" class="' + (soundCut ? "on-amber" : "") + '" title="Cut / restore the speaker sound of every bot">' + (soundCut ? "🔇 Sound Off (cut)" : "🔊 Sound On") + '</button>'
            + '<button data-act="handall" title="Raise hand on all bots">✋ Raise All</button>'
            + '<button data-act="lowerall" title="Lower hand on all bots">👇 Lower All</button>'
            + '<button data-act="camall" title="Turn cameras off on all bots">📷 Cam Off All</button>'
            + '<button data-act="fakecamall" title="Fake Cam on every bot (uses the Fake Cam module\'s video file)">🎥 Fake Cam All</button>'
            + '<button data-act="fakemicall" title="Fake Mic on every bot (uses the Fake Mic module\'s audio file)">🎙 Fake Mic All</button></div>'
            + '<div class="trow"><span class="tlabel">Input</span><select id="mic-select" title="Microphone (input device) every bot uses — Zoom\'s own device list"><option value="">Loading devices…</option></select></div>'
            + '<div class="trow"><span class="tlabel">Spam</span>'
            + '<button data-act="spam-chat" title="Every bot spams the chat message (350 ms)">💬 Chat Spam</button>'
            + '<button data-act="spam-react" title="Every bot spams reactions from the list (250 ms)">😀 React Spam</button>'
            + '<button data-act="spam-hand" title="Every bot toggles its raised hand (250 ms)">✋ Hand Spam</button>'
            + '<button data-act="spam-name" title="Every bot cycles through the names (250 ms)">✎ Name Spam</button>'
            + '<button data-act="spam-stop" class="warn" title="Stop every bot spam timer">⏹ Stop</button></div>'
            + '<div class="trow"><span class="tlabel"></span>'
            + '<input id="spam-msg" class="msg" type="text" placeholder="chat message…" title="Chat message every bot spams" value="' + esc(sd.message) + '">'
            + '<input id="spam-react-list" class="sm" type="text" placeholder="reactions…" title="Comma-separated reactions" value="' + esc((sd.reactions || []).join(", ")) + '">'
            + '<input id="spam-names" class="sm" type="text" placeholder="names…" title="Comma-separated names" value="' + esc((sd.names || []).join(", ")) + '"></div>'
            + '</div>'
            + '<div id="flash"></div>'
            + '<div id="stage"></div>'
            + '<div id="rows"><div class="empty">loading…</div></div>'
            + '<div class="foot" id="foot">Live view — actions apply instantly to the bot windows.</div>'
            + '</body></html>';
    },

    openFallbackPanel() {
        try {
            const doc = pool.win.document;
            if (!doc || !doc.body) return;
            let el = doc.getElementById("thugware-bot-panel");
            if (el) { el.__closed = false; el.style.display = "block"; return; }
            el = doc.createElement("div");
            el.id = "thugware-bot-panel";
            el.style.cssText = "position:fixed;right:16px;top:90px;width:440px;max-height:70vh;overflow:auto;background:#111;color:#eee;z-index:2147483646;border:1px solid #444;border-radius:8px;padding:8px;font:12px 'Segoe UI',Arial,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.5)";
            el.innerHTML = '<div style="display:flex;align-items:center;gap:5px;margin-bottom:6px">'
                + '<b style="color:#19d34b;flex:1">💣 THUGWARE BOTS</b>'
                + '<button data-act="add">+ Bot</button><button data-act="muteall">Mute All</button><button data-act="unmuteall">Unmute All</button>'
                + '<button data-act="soundall">Sound Off All</button><button data-act="fakecamall">Fake Cam All</button><button data-act="fakemicall">Fake Mic All</button>'
                + '<button data-act="spam-chat">💬 Chat Spam</button><button data-act="spam-react">😀 React Spam</button><button data-act="spam-hand">✋ Hand Spam</button><button data-act="spam-name">✎ Name Spam</button><button data-act="spam-stop">⏹ Stop Spam</button>'
                + '<button data-act="rejoinall">Rejoin All</button><button data-act="closeall">Close All</button><button data-act="x">✕</button></div>'
                + '<div data-rows></div>';
            const syncSpam = () => {
                try {
                    const st = pool.spamState();
                    for (const k of SPAM_KINDS) {
                        const b = el.querySelector('[data-act="spam-' + (k === "reaction" ? "react" : k) + '"]');
                        if (b) { b.style.background = st[k].on ? "#123d1d" : ""; b.style.color = st[k].on ? "#9affb8" : ""; }
                    }
                } catch (e) { /* ignore */ }
            };
            el.addEventListener("click", (e) => {
                const t = e.target && e.target.closest ? e.target.closest("[data-act]") : null;
                if (!t) return;
                const a = t.getAttribute("data-act");
                const id = Number(t.getAttribute("data-id") || 0);
                if (a === "x") { el.style.display = "none"; return; }
                if (a === "add") pool.spawn(pool.sdk);
                else if (a === "muteall") pool.muteAll(true);
                else if (a === "unmuteall") pool.muteAll(false);
                else if (a === "handall") pool.handAll(true);
                else if (a === "camall") pool.camOffAll();
                else if (a === "soundall") pool.cutSoundAll();
                else if (a === "fakecamall") pool.fakeAll("video");
                else if (a === "fakemicall") pool.fakeAll("audio");
                else if (a === "rejoinall") pool.rejoinAll();
                else if (a === "closeall") pool.closeAll();
                else if (a === "spam-chat" || a === "spam-react" || a === "spam-hand" || a === "spam-name") {
                    const kind = a === "spam-react" ? "reaction" : a.slice(5);
                    const cur = pool.spamState()[kind] || {};
                    pool.spam(kind, !cur.on, {});
                    syncSpam();
                }
                else if (a === "spam-stop") { pool.stopSpam(); syncSpam(); }
                else if (a === "rename") {
                    const row = t.closest("tr");
                    const inp = row && row.querySelector(".rn");
                    const v = inp ? inp.value.trim() : "";
                    if (v) { pool.act("rename", id, v); inp.blur(); }
                } else pool.act(a, id);
                el.__sig = "";
                pool.renderFallback();
            });
            el.addEventListener("keydown", (e) => {
                if (e.key === "Enter" && e.target && e.target.className === "rn") {
                    const v = e.target.value.trim();
                    if (v) pool.act("rename", Number(e.target.getAttribute("data-rn")), v);
                    e.target.blur();
                    el.__sig = "";
                    pool.renderFallback();
                }
            });
            doc.body.appendChild(el);
            pool.fallbackTimer = setInterval(pool.renderFallback, 600);
            pool.renderFallback();
        } catch (e) {
            console.warn("[Thugware] BotPool fallback panel", e);
        }
    },

    renderFallback() {
        try {
            const doc = pool.win && pool.win.document;
            if (!doc) return;
            const el = doc.getElementById("thugware-bot-panel");
            if (!el || el.style.display === "none") return;
            const rows = pool.snapshot();
            const sig = JSON.stringify(rows);
            if (el.__sig === sig) return;
            const active = doc.activeElement;
            if (active && active.classList && active.classList.contains("rn") && el.contains(active)) return;
            el.__sig = sig;
            const box = el.querySelector("[data-rows]");
            if (box) box.innerHTML = pool.rowsHtml(rows);
        } catch (e) { /* ignore */ }
    },

    // The popup is an about:blank document that inherits zoom.us' CSP, so an inline
    // <script> written into it may never run. Instead the opener realm drives the
    // panel: we write the markup, then bind listeners + the refresh timer from here.
    mountPanel(p) {
        try {
            const d = p.document;
            try { if (pool.panelTimer) p.clearInterval(pool.panelTimer); } catch (e) { /* ignore */ }
            pool.panelTimer = null;
            // This popup's sessionStorage is a clone of main's at window.open
            // time: wipe the meeting keys so bot previews start clean.
            try { pool.clearMeetingStorage(p); } catch (e) { /* ignore */ }
            d.open();
            d.write(pool.panelHtml());
            d.close();
            pool.panelWin = p;
            let rows = [];
            let sig = "";
            let flashTimer = null;
            const $ = (id) => d.getElementById(id);
            const flash = (msg, bad) => {
                const f = $("flash");
                if (!f) return;
                f.textContent = msg;
                f.className = "show" + (bad ? " err" : "");
                if (flashTimer) p.clearTimeout(flashTimer);
                flashTimer = p.setTimeout(() => { f.className = ""; f.textContent = ""; }, 2600);
            };
            const byId = (id) => rows.find((r) => r.id === id) || null;
            const render = (force) => {
                try {
                    rows = pool.snapshot();
                    const act = d.activeElement;
                    const typing = act && act.className === "rn";
                    const st = pool.spamState();
                    const onSig = SPAM_KINDS.map((k) => (st[k] && st[k].on ? "1" : "0")).join("");
                    const s = JSON.stringify(rows) + "|" + onSig + "|" + (pool.soundCut ? "1" : "0") + "|" + (pool.micDeviceId || "");
                    if (!force && (s === sig || typing)) return;
                    sig = s;
                    for (const k of SPAM_KINDS) {
                        const b = d.querySelector('[data-act="spam-' + (k === "reaction" ? "react" : k) + '"]');
                        if (b) b.className = (st[k] && st[k].on) ? "on" : "";
                    }
                    // Sound-all button reflects the pool's cut state.
                    const sb = d.querySelector('[data-act="soundall"]');
                    if (sb) { const cut = !!pool.soundCut; sb.className = cut ? "on-amber" : ""; sb.textContent = cut ? "🔇 Sound Off (cut)" : "🔊 Sound On"; }
                    // Input device dropdown: Zoom's own microphone list (rebuilt when it changes).
                    const micSel = $("mic-select");
                    if (micSel) {
                        const devs = pool.micDevices();
                        const cur = pool.micDeviceId || "";
                        const msig = devs.map((x) => x.deviceId).join("|") + "::" + cur;
                        if (micSel.getAttribute("data-sig") !== msig && d.activeElement !== micSel) {
                            micSel.setAttribute("data-sig", msig);
                            micSel.innerHTML = '<option value="">Zoom default</option>' + devs.map((x) => '<option value="' + esc(x.deviceId) + '">' + esc(x.label) + '</option>').join("");
                            micSel.value = devs.some((x) => x.deviceId === cur) ? cur : "";
                        }
                    }
                    let inc = 0;
                    let mut = 0;
                    rows.forEach((r) => { if (r.status === "in-meeting") inc++; if (r.muted) mut++; });
                    const cnt = $("cnt");
                    if (cnt) cnt.textContent = rows.length + (rows.length === 1 ? " bot" : " bots");
                    const ic = $("inc");
                    if (ic) { ic.textContent = inc + " in meeting"; ic.className = "pill" + (inc ? "" : " zero"); }
                    const foot = $("foot");
                    if (foot) foot.textContent = "Live view · in meeting " + inc + "/" + rows.length + " · muted " + mut + (onSig.indexOf("1") >= 0 ? " · spam " + SPAM_KINDS.filter((k) => st[k] && st[k].on).map((k) => k + ":" + st[k].sent).join(" ") : "");
                    const box = $("rows");
                    if (box && (force || rows.length || box.getAttribute("data-n") !== "0")) {
                        box.innerHTML = pool.rowsHtml(rows);
                        box.setAttribute("data-n", String(rows.length));
                    }
                } catch (e) { /* ignore */ }
            };
            const run = (a, id, el) => {
                const b = id ? byId(id) : null;
                const nm = b ? b.name : ("#" + id);
                let ok = true;
                let msg = "";
                if (a === "add") { ok = !!pool.spawn(pool.sdk); msg = ok ? "Spawning a new bot window…" : "Could not open a bot window"; }
                else if (a === "muteall") { pool.muteAll(true); msg = "🔇 Muted all bots"; }
                else if (a === "unmuteall") { pool.muteAll(false); msg = "🔊 Unmuted all bots"; }
                else if (a === "handall") { pool.handAll(true); msg = "✋ Raised hand on all bots"; }
                else if (a === "lowerall") { pool.handAll(false); msg = "👇 Lowered hand on all bots"; }
                else if (a === "camall") { pool.camOffAll(); msg = "📷 Cameras off"; }
                else if (a === "soundall") { const cut = pool.cutSoundAll(); msg = cut ? "🔇 Cut the sound of every bot" : "🔊 Restored the sound of every bot"; }
                else if (a === "fakecamall" || a === "fakemicall") {
                    const kind = a === "fakecamall" ? "video" : "audio";
                    const what = kind === "video" ? "Fake Cam" : "Fake Mic";
                    if (!pool.fakeFile(kind)) { ok = false; msg = "🎥 " + what + ": pick a " + (kind === "video" ? "video" : "audio") + " file in the main " + what + " module (+) first"; }
                    else {
                        const wasOn = rows.some((r) => (kind === "video" ? r.fakeCam : r.fakeMic));
                        const n = pool.fakeAll(kind, !wasOn);
                        ok = wasOn ? true : (n !== false && n > 0);
                        msg = wasOn ? "⏹ " + what + " off" : what + " on: " + (n === false ? 0 : n) + " bot(s)";
                    }
                }
                else if (a === "rejoinall") { pool.rejoinAll(); msg = "🔄 Rejoining all bots…"; }
                else if (a === "closeall") { if (p.confirm("Close all " + rows.length + " bots?")) { pool.closeAll(); msg = "Closed all bots"; } else { ok = false; } }
                else if (a === "rename") {
                    const inp = el && el.parentElement && el.parentElement.querySelector(".rn");
                    const v = inp ? inp.value.trim() : "";
                    if (!v) { ok = false; msg = "Type a name first"; }
                    else { ok = pool.act("rename", id, v); msg = ok ? "✎ Renamed " + nm + " → " + v : "Rename failed"; if (inp) inp.blur(); }
                }
                else if (a === "spam-chat" || a === "spam-react" || a === "spam-hand" || a === "spam-name") {
                    const kind = a === "spam-react" ? "reaction" : a.slice(5);
                    const cur = pool.spamState()[kind] || {};
                    const on = !cur.on;
                    const mEl = $("spam-msg");
                    const rEl = $("spam-react-list");
                    const nEl = $("spam-names");
                    pool.spam(kind, on, {
                        interval: kind === "chat" ? 350 : 250,
                        message: mEl ? mEl.value : "",
                        reactions: rEl ? rEl.value : "",
                        names: nEl ? nEl.value : ""
                    });
                    msg = (on ? "▶ Spamming " : "⏹ Stopped ") + kind + (on ? " on all bots" : "");
                }
                else if (a === "spam-stop") { pool.stopSpam(); msg = "⏹ Stopped all bot spam"; }
                else if (a === "chat1") { ok = pool.act("chat1", id); msg = ok ? "💬 " + nm + " said the chat message" : "💬 " + nm + " chat panel not ready — opening it…"; }
                else if (a === "react1") { ok = pool.act("react1", id); msg = ok ? "😀 " + nm + " reacted" : "😀 React failed: " + nm; }
                else if (a === "mutetoggle") { msg = (b && b.muted ? "🔊 Unmuted " : "🔇 Muted ") + nm; ok = pool.act(a, id); }
                else if (a === "hand") { msg = (b && b.hand ? "👇 Lowered hand of " : "✋ Raised hand of ") + nm; ok = pool.act(a, id); }
                else if (a === "cam") { msg = "📷 Camera off: " + nm; ok = pool.act(a, id); }
                else if (a === "fakecam") { ok = pool.act(a, id); msg = (ok ? "🎥 Fake Cam toggled: " : "🎥 Fake Cam failed (in meeting? file picked in the main Fake Cam module?): ") + nm; }
                else if (a === "fakemic") { ok = pool.act(a, id); msg = (ok ? "🎙 Fake Mic toggled: " : "🎙 Fake Mic failed (in meeting? file picked in the main Fake Mic module?): ") + nm; }
                else if (a === "sound") { ok = pool.act(a, id); const bb = pool.alive().find((x) => x.botId === id); msg = ((bb && pool.soundOf(bb)) ? "🔇 Sound cut: " : "🔊 Sound restored: ") + nm; }
                else if (a === "rejoin") { msg = "🔄 Rejoining " + nm + "…"; ok = pool.act(a, id); }
                else if (a === "close") { msg = "✖ Closed " + nm; ok = pool.act(a, id); }
                else { ok = pool.act(a, id); msg = ok ? a : "Action failed"; }
                if (msg) flash((ok ? "✓ " : "✗ ") + msg, !ok);
                setTimeout(() => render(true), 150);
            };
            d.addEventListener("click", (e) => {
                const t = e.target && e.target.closest ? e.target.closest("[data-act]") : null;
                if (!t) return;
                run(t.getAttribute("data-act"), Number(t.getAttribute("data-id") || 0), t);
            });
            d.addEventListener("change", (e) => {
                const t = e.target;
                if (!t || t.id !== "mic-select") return;
                const v = t.value || "";
                const n = pool.setMic(v);
                const label = t.options && t.selectedIndex >= 0 ? t.options[t.selectedIndex].textContent : "";
                flash(v ? "✓ Input device → " + label + " (" + n + " bot(s))" : "✓ Input device → Zoom default", false);
                setTimeout(() => render(true), 100);
            });
            d.addEventListener("keydown", (e) => {
                if (e.key === "Enter" && e.target && e.target.className === "rn") {
                    const v = e.target.value.trim();
                    const id = Number(e.target.getAttribute("data-rn"));
                    const b = byId(id);
                    if (v) {
                        const ok = pool.act("rename", id, v);
                        flash(ok ? "✓ ✎ Renamed " + (b ? b.name : "#" + id) + " → " + v : "✗ Rename failed", !ok);
                        setTimeout(() => render(true), 150);
                    }
                    e.target.blur();
                }
            });
            pool.panelTimer = p.setInterval(() => render(false), 500);
            render(true);
        } catch (e) {
            console.warn("[Thugware] BotPool mountPanel", e);
        }
    },

    openPanel(sdk) {
        try {
            pool.init(sdk);
            const w = pool.win || window;
            const aw = (w.screen && w.screen.availWidth) || 1366;
            const features = "width=620,height=800,left=" + Math.max(0, aw - 640) + ",top=20,resizable=yes,scrollbars=yes";
            let p = null;
            if (pool.panelWin && !pool.panelWin.closed) {
                p = pool.panelWin;
                // Already mounted: keep the document (it hosts the bot iframes).
                try { if (p.document && p.document.getElementById("rows")) { p.focus(); return p; } } catch (e) { /* remount */ }
            } else { try { p = w.open("about:blank", "thugware-bots", features); } catch (e) { p = null; } }
            if (!p) {
                pool.openFallbackPanel();
                return null;
            }
            pool.mountPanel(p);
            try { p.focus(); } catch (e) { /* ignore */ }
            return p;
        } catch (e) {
            console.warn("[Thugware] BotPool openPanel", e);
            return null;
        }
    }
};

pool.api = {
    snapshot: () => pool.snapshot(),
    act: (act, id, arg) => pool.act(act, id, arg),
    closeAll: () => pool.closeAll(),
    closeBot: (id) => pool.act("close", id),
    muteAll: (on) => pool.muteAll(on),
    handAll: (on) => pool.handAll(on),
    rejoinAll: () => pool.rejoinAll(),
    camOffAll: () => pool.camOffAll(),
    addBot: () => pool.spawn(pool.sdk),
    openPanel: () => pool.openPanel(pool.sdk),
    panelWin: () => pool.panelWin,
    spam: (kind, on, opts) => pool.spam(kind, on, opts),
    spamState: () => pool.spamState(),
    stopSpam: (kind) => pool.stopSpam(kind),
    cutSoundAll: (on) => pool.cutSoundAll(on),
    soundCut: () => !!pool.soundCut,
    setMic: (deviceId) => pool.setMic(deviceId),
    micDevices: () => pool.micDevices(),
    fakeAll: (kind, on) => pool.fakeAll(kind, on)
};

export default pool;
