// Identity guard ("spoofing") for the Zoom web client.
//
// Why this exists: the web client stores a page/meeting instance UUID
// (`window.pageUUID`, mirrored in localStorage as a base64 key that decodes to
// something like "WEB-CLIENT_MeetingUqiueId") plus a bunch of fingerprint
// cookies / telemetry ids. Every tab, iframe bot or popup window that joins
// the same meeting overwrites that SHARED localStorage value with its own
// UUID. The main client then notices the mismatch and throws
// "You have joined this meeting on another platform. This window will be
// exited." / refuses to rejoin with "you were previously removed by the host".
//
// The fix is to pick ONE meeting UUID (the main client's), pin it in memory
// (`pageUUID` getter) and keep rewriting the localStorage entry back to it
// (and rotate the peripheral ids) continuously, in the main window AND in
// every bot window. Everything is discovered dynamically from storage keys /
// cookie names so a Zoom update that renames things is tolerated.

import utils from "./utils";

const UID_NAME_RE = /MeetingUq|MeetingUnique/i;
const STORAGE_FINGERPRINT_RE = /fingerprint|visitor_guid|mtk_guid|join_utid/i;
const COOKIE_FINGERPRINT_RE = /fingerprint/i;
const COOKIE_SESSION_RE = /fingerprint|visitor_guid|mtk_guid|join_utid/i;
// Cookies the web client uses as the *meeting login session ticket* (shared by
// every window of the profile — they are what makes Zoom shout "another platform").
const COOKIE_JOIN_SESSION_RE = /^(wc_info|wc_dn|wc_join|wc_el|wc_epk|wc_webinar|wc_ht|wc_sign|session_tracker)$/i;
const LAPLACE_NAME_RE = /laplace-(device-id|uuid)/i;
const STATIC_UID_KEY = "V0VCLUNMSUVOVF9NZWV0aW5nVXFpdWVJZA"; // b64("WEB-CLIENT_MeetingUqiueId")

// IndexedDB databases that no wipe/spoof may delete. "Thugware" holds the
// persisted module settings + enabled state (src/settingsStore.js).
const PROTECTED_IDB_NAMES = ["Thugware"];
function isProtectedDb(name) {
    try { return PROTECTED_IDB_NAMES.some((n) => String(name).toLowerCase() === n.toLowerCase()); } catch (e) { return false; }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function looksLikeUuid(v) {
    return typeof v === "string" && UUID_RE.test(v);
}

/** localStorage keys that store the meeting instance UUID (dynamic lookup). */
function meetingUidKeys(win) {
    const keys = new Set();
    try {
        const ls = win.localStorage;
        utils.lsKeyMatching(ls, UID_NAME_RE).forEach((k) => keys.add(k));
    } catch (e) { /* ignore */ }
    keys.add(STATIC_UID_KEY); // always include the known key (harmless if gone)
    return [...keys];
}

/** The UUID currently stored in localStorage for the meeting instance. */
function storedMeetingUuid(win) {
    try {
        const ls = win.localStorage;
        for (const key of meetingUidKeys(win)) {
            const raw = ls.getItem(key);
            if (!raw) continue;
            let decoded = raw;
            try { const d = atob(raw); if (looksLikeUuid(d)) decoded = d; } catch (e) { /* not b64 */ }
            if (looksLikeUuid(decoded)) return decoded;
        }
    } catch (e) { /* ignore */ }
    return null;
}

/** The main client's meeting UUID (in-memory pageUUID wins, storage backup). */
function getMeetingUuid(win) {
    try {
        if (looksLikeUuid(win.pageUUID)) return win.pageUUID;
    } catch (e) { /* ignore */ }
    return storedMeetingUuid(win);
}

/**
 * Pin pageUUID + the shared localStorage value to `uuid`.
 * Safe to call continuously (idempotent).
 */
function forceMeetingUuid(win, uuid) {
    if (!win || !looksLikeUuid(uuid)) return false;
    let ok = false;
    try {
        const current = Object.getOwnPropertyDescriptor(win, "pageUUID");
        if (!current || current.get?.__twUuid !== uuid || current.configurable) {
            if (win.pageUUID !== uuid || !current?.get?.__twUuid) {
                const getter = () => uuid;
                getter.__twUuid = uuid;
                Object.defineProperty(win, "pageUUID", {
                    configurable: true,
                    enumerable: true,
                    get: getter,
                    set: () => { /* swallow every attempt to overwrite it */ }
                });
            }
        }
        ok = win.pageUUID === uuid;
    } catch (e) {
        try { win.pageUUID = uuid; ok = win.pageUUID === uuid; } catch (e2) { /* ignore */ }
    }
    try {
        const ls = win.localStorage;
        const b64 = utils.b64(uuid);
        for (const key of meetingUidKeys(win)) {
            let raw = null;
            try { raw = ls.getItem(key); } catch (e) { /* ignore */ }
            // Write if missing, or if it holds a (different) uuid already
            let decoded = raw;
            try { if (raw) { const d = atob(raw); if (looksLikeUuid(d)) decoded = d; } } catch (e) { /* ignore */ }
            if (raw === null || looksLikeUuid(decoded)) {
                if (raw !== b64) ls.setItem(key, b64);
            }
        }
    } catch (e) { /* ignore */ }
    return ok;
}

/** Wipe fingerprint-ish storage keys and cookies on `win`. */
function scrubFingerprint(win) {
    let removed = 0;
    try {
        utils.deleteCookiesMatching(COOKIE_FINGERPRINT_RE, win).forEach(() => removed++);
    } catch (e) { /* ignore */ }
    for (const store of ["localStorage", "sessionStorage"]) {
        try {
            const storage = win[store];
            const doomed = [];
            for (let i = 0; i < storage.length; i++) {
                const key = storage.key(i);
                if (!key) continue;
                let decoded = key;
                try { decoded = atob(key); } catch (e) { /* not b64 */ }
                if (STORAGE_FINGERPRINT_RE.test(key) || STORAGE_FINGERPRINT_RE.test(decoded)) doomed.push(key);
            }
            doomed.forEach((key) => storage.removeItem(key));
            removed += doomed.length;
        } catch (e) { /* ignore */ }
    }
    return removed;
}

/**
 * Rotate the session/visitor cookies (fingerprint cookies are deleted).
 * Zoom keeps _zm_mtk_guid / _zm_visitor_guid as several copies (host-only,
 * .app.zoom.us, .zoom.us). Every copy is cleared first and then rewritten with
 * ONE new value so a request never carries two different ids at once.
 */
function rotateCookies(win) {
    const scrubbed = utils.deleteCookiesMatching(COOKIE_FINGERPRINT_RE, win);
    const names = [...new Set(utils.cookieNames(win))];
    for (const name of names) {
        if (COOKIE_FINGERPRINT_RE.test(name)) continue;
        if (!COOKIE_SESSION_RE.test(name)) continue;
        try {
            if (/visitor_guid|mtk_guid/i.test(name)) {
                const value = utils.hex(32);
                utils.deleteCookie(name, win);
                const host = win.location.hostname || "";
                const parts = host.split(".").filter(Boolean);
                const doc = win.document;
                // .app.zoom.us, .zoom.us (every parent domain) ...
                for (let i = 0; i < parts.length - 1; i++) {
                    try { doc.cookie = `${name}=${value}; path=/; domain=.${parts.slice(i).join(".")}`; } catch (e) { /* ignore */ }
                }
                // ... and the host-only copy.
                doc.cookie = `${name}=${value}; path=/`;
            } else {
                utils.deleteCookie(name, win);
            }
        } catch (e) { /* ignore */ }
    }
    return scrubbed;
}

// Realistic GPU strings for the WebGL UNMASKED_VENDOR/RENDERER_WEBGL query that
// Zoom's media SDK (js_media "getGpuInfo") and FingerprintJS both read.
const GPU_POOL = [
    ["Google Inc. (Intel)", "ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)"],
    ["Google Inc. (Intel)", "ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)"],
    ["Google Inc. (NVIDIA)", "ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 Direct3D11 vs_5_0 ps_5_0, D3D11)"],
    ["Google Inc. (NVIDIA)", "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)"],
    ["Google Inc. (AMD)", "ANGLE (AMD, AMD Radeon RX 580 Direct3D11 vs_5_0 ps_5_0, D3D11)"],
    ["Google Inc. (Intel)", "ANGLE (Intel, Intel(R) HD Graphics 520 Direct3D11 vs_5_0 ps_5_0, D3D11)"]
];

function defineNav (nav, prop, value) {
    try {
        Object.defineProperty(nav, prop, { configurable: true, enumerable: true, get: () => value });
        return true;
    } catch (e) { return false; }
}

/**
 * Evidence-based fingerprint spoof for one window. Every property below is
 * read by Zoom's own bundles:
 *  - navigator.webdriver / deviceMemory / hardwareConcurrency -> Snowplow
 *    browser context (loginview/main-client "webdriver:window.navigator.webdriver")
 *    and FingerprintJS v3.3.3 (deviceMemory, hardwareConcurrency, platform,
 *    vendor, maxTouchPoints, plugins); loginview also branches on
 *    hardwareConcurrency < 4.
 *  - WebGL UNMASKED_VENDOR_WEBGL / UNMASKED_RENDERER_WEBGL -> js_media getGpuInfo()
 *    -> "Browser capabilities" deviceEntity log.
 * Values are picked once per window (win.__twFp) so they stay consistent.
 */
function spoofFingerprint(win) {
    const out = { ok: false };
    try {
        if (!win || win.__twFpSpoofed) return out;
        const nav = win.navigator;
        if (!nav) return out;
        win.__twFpSpoofed = true;
        let fp = win.__twFp;
        if (!fp) { fp = win.__twFp = {}; }
        if (!fp.hc) fp.hc = utils.pick([8, 12, 16]);        // must stay >= 4 (loginview low-end gate)
        if (!fp.dm) fp.dm = utils.pick([8, 16]);
        if (fp.touch === undefined) fp.touch = utils.pick([0, 10]);
        if (!fp.gpu) fp.gpu = utils.pick(GPU_POOL);
        defineNav(nav, "webdriver", false);
        defineNav(nav, "language", "en-US");
        defineNav(nav, "languages", ["en-US", "en"]);
        defineNav(nav, "platform", "Win32");
        defineNav(nav, "vendor", "Google Inc.");
        defineNav(nav, "hardwareConcurrency", fp.hc);
        defineNav(nav, "deviceMemory", fp.dm);
        defineNav(nav, "maxTouchPoints", fp.touch);
        try { win.__twHw = fp.hc; win.__twDm = fp.dm; } catch (e) { /* ignore */ }
        // WebGL: js_media reads UNMASKED_RENDERER_WEBGL(0x9246) / UNMASKED_VENDOR_WEBGL(0x9245).
        for (const name of ["WebGLRenderingContext", "WebGL2RenderingContext"]) {
            try {
                const C = win[name];
                const proto = C && C.prototype;
                if (!proto || typeof proto.getParameter !== "function" || proto.getParameter.__twSpoof) continue;
                const orig = proto.getParameter;
                const patched = function (p) {
                    if (p === 0x9245) return fp.gpu[0];
                    if (p === 0x9246) return fp.gpu[1];
                    return orig.call(this, p);
                };
                patched.__twSpoof = true;
                proto.getParameter = patched;
            } catch (e) { /* ignore */ }
        }
        out.ok = true;
        out.fp = fp;
    } catch (e) { /* ignore */ }
    return out;
}

/**
 * Delete the shared meeting-session cookies (wc_info = "meetingId#userId#token##name",
 * wc_dn/wc_join/..., session_tracker). Must be called right BEFORE opening a bot
 * window so the bot starts as an anonymous client instead of presenting the
 * main window's ticket (which the server answers with a duplicate-session kick).
 */
function clearJoinSessionCookies(win) {
    const removed = [];
    for (const name of utils.cookieNames(win)) {
        if (!COOKIE_JOIN_SESSION_RE.test(name)) continue;
        try { utils.deleteCookie(name, win); removed.push(name); } catch (e) { /* ignore */ }
    }
    return removed;
}

/** Give the telemetry "laplace" device ids a brand new identity. */
function rotateLaplace(win) {
    try {
        const ls = win.localStorage;
        const keys = utils.lsKeyMatching(ls, LAPLACE_NAME_RE);
        for (const key of keys) ls.setItem(key, utils.uuid());
        return keys.length;
    } catch (e) {
        return 0;
    }
}

/** Remove per-meeting session leftovers (zoom-storage-*, easy-*, ...). */
function clearMeetingSession(win, { keepAnalytics = true } = {}) {
    let n = 0;
    try {
        const ss = win.sessionStorage;
        const doomed = [];
        for (let i = 0; i < ss.length; i++) {
            const key = ss.key(i);
            if (!key) continue;
            let decoded = key;
            try { decoded = atob(key); } catch (e) { /* not b64 */ }
            const isMeeting = /zoom-storage|easy-|MeetingUq|fingerprint|__storage_probe__/i.test(key) || /zoom-storage|easy-|MeetingUq|fingerprint/i.test(decoded);
            if (keepAnalytics ? isMeeting : true) doomed.push(key);
        }
        doomed.forEach((k) => ss.removeItem(k));
        n = doomed.length;
    } catch (e) { /* ignore */ }
    try {
        const ls = win.localStorage;
        for (const key of utils.lsKeyMatching(ls, /zoom-storage|easy-|fingerprint/i)) {
            // Only drop cache-ish keys ("-latest-"/stale) — never the meeting uuid.
            if (/zoom-storage|easy-/i.test(key) || /zoom-storage|easy-/i.test((() => { try { return atob(key); } catch (e) { return ""; } })())) ls.removeItem(key);
        }
    } catch (e) { /* ignore */ }
    return n;
}

const CLEAN_REJOIN_PREFIX = "tw-cleanrejoin:";

/**
 * Delete EVERYTHING the site keeps in the browser for this profile:
 * cookies (all domains), localStorage, sessionStorage, IndexedDB databases,
 * CacheStorage and service workers. This is the "clear application data"
 * that makes Zoom forget a removed/kicked user: the join ticket
 * (`wc_info` = meetingId#userId#token##name) and the `session_tracker`
 * visitor id are what make the server answer "you were previously removed
 * by the host" - after this wipe the reload is a brand-new client.
 */
async function wipeAll(win) {
    const res = {};
    try {
        const names = utils.cookieNames(win);
        names.forEach((n) => { try { utils.deleteCookie(n, win); } catch (e) { /* ignore */ } });
        res.cookies = names.length;
        res.cookiesLeft = utils.cookieNames(win).length;
    } catch (e) { res.cookieErr = String(e); }
    try { win.localStorage.clear(); res.ls = true; } catch (e) { res.lsErr = String(e); }
    try { win.sessionStorage.clear(); res.ss = true; } catch (e) { res.ssErr = String(e); }
    try {
        const idb = win.indexedDB;
        if (idb && typeof idb.databases === "function") {
            const dbs = await idb.databases();
            res.idb = 0;
            res.idbKept = [];
            // deleteDatabase stays pending ("blocked") while this page still
            // holds connections; it completes when the document unloads.
            // The Thugware settings DB is never deleted.
            dbs.forEach((d) => {
                if (!d || !d.name) return;
                if (isProtectedDb(d.name)) { res.idbKept.push(d.name); return; }
                try { idb.deleteDatabase(d.name); res.idb++; } catch (e) { /* ignore */ }
            });
        }
    } catch (e) { res.idbErr = String(e); }
    try {
        if (win.caches) {
            const ks = await win.caches.keys();
            await Promise.all(ks.map((k) => win.caches.delete(k)));
            res.caches = ks.length;
        }
    } catch (e) { res.cacheErr = String(e); }
    try {
        if (win.navigator && win.navigator.serviceWorker && win.navigator.serviceWorker.getRegistrations) {
            const regs = await win.navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((r) => { try { return r.unregister(); } catch (e) { return null; } }));
            res.sw = regs.length;
        }
    } catch (e) { res.swErr = String(e); }
    return res;
}

const MEM_PREFIX = "tw-mem:";

/** Long-lived per-tab memory stored in window.name (survives reloads AND wipes). */
function readMem(win) {
    try {
        const n = win.name || "";
        if (typeof n === "string" && n.indexOf(MEM_PREFIX) === 0) return JSON.parse(n.slice(MEM_PREFIX.length)) || {};
    } catch (e) { /* ignore */ }
    return {};
}

function writeMem(win, mem) {
    try {
        const cur = win.name || "";
        if (typeof cur === "string" && cur.indexOf(CLEAN_REJOIN_PREFIX) === 0) return; // don't clobber an armed rejoin
        win.name = MEM_PREFIX + JSON.stringify(mem);
    } catch (e) { /* ignore */ }
}

/**
 * Remember the join name + passcode from every source available (join URL
 * `?pwd=`, live meeting state `meeting.password` / `currentUser.displayName`).
 * Needed because after a full wipe the preview page asks for the passcode
 * again and the rewritten URL (wpk=...) no longer carries it.
 */
function rememberJoinInfo(win, extra) {
    const mem = readMem(win);
    let changed = false;
    try {
        const p = new URLSearchParams(win.location.search).get("pwd");
        if (p && mem.pwd !== p) { mem.pwd = p; changed = true; }
    } catch (e) { /* ignore */ }
    try {
        const ms = win.Thugware?.hooks?.state?.meeting;
        if (ms && typeof ms.password === "string" && ms.password && mem.pwd !== ms.password) { mem.pwd = ms.password; changed = true; }
        const cu = ms?.currentUser;
        if (cu && cu.displayName && mem.name !== cu.displayName) { mem.name = cu.displayName; changed = true; }
    } catch (e) { /* ignore */ }
    if (extra) {
        for (const k of Object.keys(extra)) {
            if (extra[k] && mem[k] !== extra[k]) { mem[k] = extra[k]; changed = true; }
        }
    }
    if (changed) writeMem(win, mem);
    return mem;
}

function armCleanRejoin(win, info) {
    try { win.name = CLEAN_REJOIN_PREFIX + JSON.stringify(info); } catch (e) { /* ignore */ }
}

function pendingCleanRejoin(win, maxAgeMs = 120000) {
    try {
        const n = win.name || "";
        if (typeof n !== "string" || n.indexOf(CLEAN_REJOIN_PREFIX) !== 0) return null;
        const info = JSON.parse(n.slice(CLEAN_REJOIN_PREFIX.length));
        if (!info || typeof info !== "object" || Date.now() - (info.at || 0) > maxAgeMs) {
            try { win.name = ""; } catch (e) { /* ignore */ }
            return null;
        }
        return info;
    } catch (e) { return null; }
}

function clearCleanRejoin(win) {
    try {
        if (typeof win.name === "string" && win.name.indexOf(CLEAN_REJOIN_PREFIX) === 0) win.name = "";
    } catch (e) { /* ignore */ }
}

/**
 * Wipe all app data and hard-reload so the client comes back as a brand-new
 * visitor (preview page). The previous display name is kept in `window.name`
 * (which survives reloads and is NOT cleared by the wipe) so resumeCleanRejoin
 * can fill it in again and auto-click Join.
 */
async function cleanRejoin(win, opts = {}) {
    const mem = rememberJoinInfo(win, opts.pwd ? { pwd: opts.pwd } : undefined);
    const name = opts.name || mem.name || "";
    const pwd = opts.pwd || mem.pwd || "";
    armCleanRejoin(win, { at: Date.now(), name, pwd, url: String(win.location && win.location.href || "").slice(0, 2000) });
    let res;
    try { res = await wipeAll(win); } catch (e) { res = { err: String(e) }; }
    await new Promise((r) => { try { win.setTimeout(r, 250); } catch (e) { r(); } });
    try { win.location.reload(); } catch (e) { /* ignore */ }
    return res;
}

// The preview page (name + passcode + Join) - same selectors the bot pool uses.
function fillPreviewAndJoin(win, info) {
    try {
        const doc = win.document;
        if (!doc) return "nodoc";
        const nameEl = doc.querySelector("#input-for-name");
        if (!nameEl) return "noname";
        const name = info && info.name || "";
        const pwd = info && info.pwd || "";
        const setV = (el, v) => {
            try {
                const desc = win.Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value");
                if (desc && desc.set) desc.set.call(el, v); else el.value = v;
                el.dispatchEvent(new win.Event("input", { bubbles: true }));
                el.dispatchEvent(new win.Event("change", { bubbles: true }));
            } catch (e) { el.value = v; }
        };
        let filled = false;
        if (name && nameEl.value !== name) { setV(nameEl, name); filled = true; }
        // passcode: the URL lost `pwd` when Zoom rewrote it to wpk=..., so it
        // comes from the window.name memory captured while we were inside.
        try {
            const pwEl = doc.querySelector("#input-for-pwd");
            if (pwd && pwEl && pwEl.value !== pwd) { setV(pwEl, pwd); filled = true; }
        } catch (e) { /* ignore */ }
        if (filled) return "filled";
        win.setTimeout(() => {
            try {
                const b = Array.from(doc.querySelectorAll("button")).find((x) => /join/i.test((x.getAttribute("aria-label") || "") + " " + (x.textContent || "")) && !/Thugware/.test(x.className || ""));
                if (b && !b.disabled) b.click();
            } catch (e) { /* ignore */ }
        }, 250);
        return "clicked";
    } catch (e) { return "err:" + String(e); }
}

/**
 * Called on every Thugware startup: if a clean-rejoin is armed in window.name,
 * watch for the preview page and submit the (prefilled) name automatically.
 * Gives up once we are back inside the meeting.
 */
function resumeCleanRejoin(win) {
    const info = pendingCleanRejoin(win);
    if (!info) return null;
    const st = { attempts: 0, clicks: 0, timer: null, info };
    const stop = () => { if (st.timer) { try { win.clearInterval(st.timer); } catch (e) { /* ignore */ } } st.timer = null; };
    st.timer = win.setInterval(() => {
        try {
            st.attempts++;
            const txt = (win.document && win.document.body && win.document.body.innerText) || "";
            if (/Leave Meeting|Leave meeting/i.test(txt) && win.Thugware?.hooks?.state?.meeting?.currentUser) {
                stop(); clearCleanRejoin(win); return; // back in
            }
            if (win.document.querySelector("#input-for-name")) {
                const r = fillPreviewAndJoin(win, info);
                if (r === "clicked") { st.clicks++; stop(); win.setTimeout(() => { try { clearCleanRejoin(win); } catch (e) { /* ignore */ } }, 15000); }
                else if (r === "filled") { st.fills = (st.fills || 0) + 1; }
            }
            if (st.attempts > 150) { stop(); clearCleanRejoin(win); }
        } catch (e) { /* ignore */ }
    }, 400);
    return st;
}

/**
 * Auto-dismiss the "You have joined this meeting on another platform..."
 * and "unable to rejoin ... previously removed by the host" dialogs.
 * Returns true when a dialog was clicked away.
 */
function dismissPlatformDialog(win) {
    try {
        const doc = win.document;
        if (!doc || !doc.body) return false;
        const txt = doc.body.innerText || "";
        if (!/another platform|previously removed by the host|unable to rejoin|window will be exited/i.test(txt)) return false;
        const nodes = Array.from(doc.querySelectorAll('button, [role="button"], a'));
        const ok = nodes.find((b) => {
            const label = ((b.getAttribute && b.getAttribute('aria-label')) || b.textContent || "").trim();
            let visible = false;
            try { visible = b.offsetParent !== null || b.getClientRects().length > 0; } catch (e) { /* ignore */ }
            return /^(ok|okay|got it|confirm)$/i.test(label) && visible && !b.disabled;
        });
        if (ok) { ok.click(); return true; }
    } catch (e) { /* ignore */ }
    return false;
}

/** Visible "previously removed by the host / unable to rejoin" dialog? */
function removedDialogVisible(win) {
    try {
        const doc = win.document;
        if (!doc || !doc.body) return false;
        const txt = doc.body.innerText || "";
        if (!/previously removed by the host|unable to rejoin/i.test(txt)) return false;
        const ok = Array.from(doc.querySelectorAll('button, [role="button"], a')).find((b) => {
            const label = ((b.getAttribute && b.getAttribute('aria-label')) || b.textContent || "").trim();
            let visible = false;
            try { visible = b.getClientRects().length > 0; } catch (e) { /* ignore */ }
            return /^(ok|okay|got it|confirm)$/i.test(label) && visible && !b.disabled;
        });
        if (ok) return true;
        try { return !!doc.querySelector('[role="dialog"][aria-modal="true"]'); } catch (e) { return false; }
    } catch (e) { return false; }
}

/**
 * Start the identity guard for the main SDK window.
 * Returns a singleton stored on `win.__thugIdentityGuard` so every module /
 * re-injection reuses the same UUID and timers.
 */
function startGuard(win, opts = {}) {
    const period = Math.max(50, Number(opts.period) || 300);
    let guard = win.__thugIdentityGuard;
    if (guard && guard.win === win) {
        if (opts.restart) guard.restart();
        return guard;
    }

    guard = {
        win,
        uuid: null,
        timer: null,
        ticks: 0,
        adopt() {
            const found = getMeetingUuid(win);
            if (looksLikeUuid(found)) this.uuid = found;
            return this.uuid;
        },
        tick() {
            this.ticks++;
            if (!looksLikeUuid(this.uuid)) {
                // pageUUID may get replaced by the app; adopt the new one.
                try {
                    const cur = win.pageUUID;
                    if (looksLikeUuid(cur)) this.uuid = cur;
                } catch (e) { /* ignore */ }
                if (!looksLikeUuid(this.uuid)) this.adopt();
            }
            if (looksLikeUuid(this.uuid)) forceMeetingUuid(win, this.uuid);
            // Keep the join name/passcode in window.name so a clean rejoin
            // can refill the preview even after the URL lost ?pwd=.
            try { rememberJoinInfo(win); } catch (e) { /* ignore */ }
            // Removed-by-host / unable-to-rejoin dialog: Zoom only lets this
            // visitor back in after ALL app data is gone, so wipe everything
            // and reload (resumeCleanRejoin then fills the name and joins).
            if (this.ticks % 3 === 0) {
                if (removedDialogVisible(win)) {
                    if (!this.rejoining && Date.now() - (this.lastCleanRejoin || 0) > 20000) {
                        this.rejoining = true;
                        this.lastCleanRejoin = Date.now();
                        // The wipe removes cookies for the whole profile and reloads
                        // main: bot iframes in the panel popup would be orphaned, so
                        // close them first.
                        try { win.__twBotPool?.closeAll?.(); } catch (e) { /* ignore */ }
                        try { cleanRejoin(win, {}).catch(() => { }).then(() => { setTimeout(() => { if (guard === this) this.rejoining = false; }, 5000); }); } catch (e) { /* ignore */ }
                    }
                } else {
                    // periodically auto-dismiss "joined on another platform" popups
                    dismissPlatformDialog(win);
                }
            }
        },
        start() {
            this.adopt();
            this.tick();
            if (this.timer) clearInterval(this.timer);
            this.timer = setInterval(() => { try { this.tick(); } catch (e) { /* ignore */ } }, period);
            return this;
        },
        restart() {
            this.start();
        },
        stop() {
            if (this.timer) clearInterval(this.timer);
            this.timer = null;
        }
    };

    try {
        Object.defineProperty(win, "__thugIdentityGuard", { value: guard, configurable: true, writable: true });
    } catch (e) { /* ignore */ }

    guard.adopt();
    guard.start();
    return guard;
}

export default {
    UID_NAME_RE,
    COOKIE_FINGERPRINT_RE,
    COOKIE_SESSION_RE,
    COOKIE_JOIN_SESSION_RE,
    PROTECTED_IDB_NAMES,
    isProtectedDb,
    clearJoinSessionCookies,
    looksLikeUuid,
    meetingUidKeys,
    storedMeetingUuid,
    getMeetingUuid,
    forceMeetingUuid,
    scrubFingerprint,
    rotateCookies,
    rotateLaplace,
    spoofFingerprint,
    clearMeetingSession,
    dismissPlatformDialog,
    removedDialogVisible,
    wipeAll,
    cleanRejoin,
    rememberJoinInfo,
    pendingCleanRejoin,
    clearCleanRejoin,
    resumeCleanRejoin,
    startGuard
};
