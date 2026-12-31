// ClearAllFingerprints: one-click nuclear identity reset — a BUTTON, not a
// toggle. When clicked it clears/spoofs everything JavaScript can reach, then
// the panel flips it back to off (the module callback returns false).
//
// What it removes:
//   - every cookie JavaScript can see (non-httpOnly): _zm_fingerprint,
//     _zm_mtk_guid, _zm_visitor_guid, wc_info, session_tracker, snowplow ids …
//     (httpOnly cookies such as cred, _zm_ssid, _zm_ctaid, _zm_cid2,
//     _zm_page_auth cannot be read or deleted from JS - they stay until the
//     browser closes or the profile's cookies are cleared)
//   - localStorage + sessionStorage (laplace-*, WEBCLIENT_DEVICE_ID,
//     zoom-storage-*, easy-<mid>, ...)
//   - every IndexedDB database EXCEPT the Thugware settings DB ("Thugware")
//     — stores are emptied first (works even while Zoom holds a connection),
//     then the database is deleted (completes when the page unloads)
//   - Cache Storage + service worker registrations
//
// What it spoofs: re-applies identity.spoofFingerprint (navigator/WebGL
// values Zoom reads) and clears the per-meeting uuid key; AutoClearUUID (on by
// default) keeps rotating from there.
import utils from "../utils";
import identity from "../identity";

function toast (sdk, message) {
    try {
        const target = sdk || (typeof window !== "undefined" ? window.Thugware : null);
        if (target && target.hooks && typeof target.hooks.showToast === "function") {
            target.hooks.showToast(message);
            return;
        }
    } catch (e) { /* ignore */ }
    try { console.log("[Thugware] " + message); } catch (e) { /* ignore */ }
}

/** Empty every object store of one IndexedDB database; resolves stores cleared. */
function clearDbContents (win, name) {
    return new Promise((resolve) => {
        let done = false;
        const fin = (v) => { if (!done) { done = true; resolve(v); } };
        try {
            const req = win.indexedDB.open(name);
            req.onerror = () => fin(0);
            req.onblocked = () => fin(0);
            req.onsuccess = () => {
                const db = req.result;
                try {
                    const names = Array.from(db.objectStoreNames);
                    if (!names.length) { try { db.close(); } catch (e) { /* ignore */ } fin(0); return; }
                    const tx = db.transaction(names, "readwrite");
                    names.forEach((n) => { try { tx.objectStore(n).clear(); } catch (e) { /* ignore */ } });
                    tx.oncomplete = () => { try { db.close(); } catch (e) { /* ignore */ } fin(names.length); };
                    tx.onerror = () => { try { db.close(); } catch (e) { /* ignore */ } fin(0); };
                    tx.onabort = () => { try { db.close(); } catch (e) { /* ignore */ } fin(0); };
                } catch (e) { try { db.close(); } catch (e2) { /* ignore */ } fin(0); }
            };
        } catch (e) { fin(0); }
        // never hang the button on a blocked database
        setTimeout(() => fin(0), 1500);
    });
}

async function clearAll (sdk, win) {
    const res = { cookies: [], cookiesLeft: [], ls: false, ss: false, idb: [], idbKept: [], caches: 0, sw: 0, spoofed: false };

    // 1) spoof first (navigator/WebGL overrides live in memory, not storage)
    try {
        identity.spoofFingerprint(win);
        res.spoofed = !!win.__twFpSpoofed;
    } catch (e) { /* ignore */ }

    // 2) every cookie JS can see (document.cookie == non-httpOnly cookies only)
    try {
        const names = [...new Set(utils.cookieNames(win))];
        for (const n of names) {
            try { utils.deleteCookie(n, win); res.cookies.push(n); } catch (e) { /* ignore */ }
        }
        res.cookiesLeft = [...new Set(utils.cookieNames(win))];
    } catch (e) { /* ignore */ }

    // 3) localStorage + sessionStorage (top realm + SDK scope)
    try { win.localStorage.clear(); res.ls = true; } catch (e) { /* ignore */ }
    try { win.sessionStorage.clear(); res.ss = true; } catch (e) { /* ignore */ }
    try {
        const sc = sdk && sdk.scope;
        if (sc && sc !== win) {
            sc.localStorage?.clear();
            sc.sessionStorage?.clear();
        }
    } catch (e) { /* ignore */ }

    // 4) IndexedDB: wipe everything except the Thugware settings database
    try {
        const idb = win.indexedDB;
        if (idb && typeof idb.databases === "function") {
            const dbs = await idb.databases();
            for (const d of dbs) {
                if (!d || !d.name) continue;
                if (identity.isProtectedDb(d.name)) { res.idbKept.push(d.name); continue; }
                const stores = await clearDbContents(win, d.name);
                res.idb.push({ name: d.name, stores });
                try { idb.deleteDatabase(d.name); } catch (e) { /* ignore */ }
            }
        }
    } catch (e) { /* ignore */ }

    // 5) Cache Storage + service workers
    try {
        if (win.caches) {
            const ks = await win.caches.keys();
            await Promise.all(ks.map((k) => win.caches.delete(k)));
            res.caches = ks.length;
        }
    } catch (e) { /* ignore */ }
    try {
        const sw = win.navigator && win.navigator.serviceWorker;
        if (sw && sw.getRegistrations) {
            const regs = await sw.getRegistrations();
            await Promise.all(regs.map((r) => { try { return r.unregister(); } catch (e) { return null; } }));
            res.sw = regs.length;
        }
    } catch (e) { /* ignore */ }

    return res;
}

/**
 * Called as ClearAllFingerprints.call(sdk, button) by the panel's click
 * handler. Always returns false so the button flips back to off immediately
 * (a click button, not a toggle). The async state is exposed on
 * `win.__twClearAll` (Promise) / `ClearAllFingerprints.lastResult`.
 */
function ClearAllFingerprints () {
    const sdk = (this && typeof this === "object") ? this : (typeof window !== "undefined" ? window.Thugware : null);
    const win = (sdk && sdk.scope) || window;
    try {
        const p = clearAll(sdk, win).then((res) => {
            ClearAllFingerprints.lastResult = res;
            toast(sdk, `ClearAllFingerprints: ${res.cookies.length} JS cookies, LS+SS, ${res.idb.length} IDB wiped (kept ${res.idbKept.join(",") || "none"}), ${res.caches} caches; spoofed`);
            return res;
        }).catch((e) => {
            console.warn("[Thugware] ClearAllFingerprints", e);
            return null;
        });
        ClearAllFingerprints.last = p;
        try { win.__twClearAll = p; } catch (e) { /* ignore */ }
        // Keep the button lit (green) for at least 100 ms so the click is visible,
        // then resolve `false` so the panel flips it back to off.
        return Promise.all([p.catch(() => null), new Promise((r) => setTimeout(r, 120))]).then(() => false);
    } catch (e) {
        console.warn("[Thugware] ClearAllFingerprints", e);
    }
    return false; // click button: panel reverts it to off
}

ClearAllFingerprints.last = null;
ClearAllFingerprints.lastResult = null;

export default ClearAllFingerprints;
