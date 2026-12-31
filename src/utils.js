// Shared helpers. Everything here is defensive: the Zoom web client is a
// minified SPA that changes its DOM/storage layout every release, so nothing
// may throw and everything falls back gracefully.

const utils = {
    sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    },

    randInt(min, max) {
        return Math.floor(Math.random() * (max - min + 1)) + min;
    },

    pick(list) {
        if (!list || !list.length) return undefined;
        return list[Math.floor(Math.random() * list.length)];
    },

    uuid() {
        try {
            if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
        } catch (e) { /* ignore */ }
        return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
            const r = (Math.random() * 16) | 0;
            const v = c === "x" ? r : (r & 0x3) | 0x8;
            return v.toString(16);
        });
    },

    hex(len = 32) {
        let out = "";
        while (out.length < len) out += Math.random().toString(16).slice(2);
        return out.slice(0, len);
    },

    b64(str) {
        return btoa(unescape(encodeURIComponent(String(str))));
    },

    /**
     * Zoom's wire encoding for user-supplied strings in command packets
     * (rename dn2/olddn2, meetingTopic): URL-safe base64, padding stripped
     * (loginview `Pa` = EV.Base64.encode(s, true)). Matches window.encodeBase64.
     */
    zoomB64(str) {
        try {
            if (typeof window !== "undefined" && typeof window.encodeBase64 === "function") {
                return window.encodeBase64(String(str));
            }
        } catch (e) { /* fall through */ }
        return utils.b64(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    },

    /** Clamp a numeric setting (settings are stored as strings by the panel). */
    num(value, fallback, min = 0, max = Infinity) {
        const n = Number(value);
        if (value === undefined || value === null || value === "" || !isFinite(n)) return fallback;
        return Math.min(max, Math.max(min, n));
    },

    /**
     * Read a per-module "interval" setting (ms).
     * Every recurring module exposes an `interval` field (see main.js
     * withInterval), so the user can tune each module's speed individually.
     */
    getInterval(settings, fallback = 250, min = 20, max = 3600000) {
        return utils.num(settings?.interval, fallback, min, max);
    },

    /** Names of all cookies visible to `win` (document.cookie). */
    cookieNames(win = window) {
        try {
            const doc = win.document;
            if (!doc) return [];
            return (doc.cookie || "")
                .split(";")
                .map((c) => c.split("=")[0].trim())
                .filter(Boolean);
        } catch (e) {
            return [];
        }
    },

    deleteCookie(name, win = window, path = "/") {
        try {
            const hostname = win.location?.hostname || "";
            const parts = hostname.split(".");
            const domains = [""];
            for (let i = 0; i < parts.length; i++) {
                domains.push("." + parts.slice(i).join("."));
            }
            const doc = win.document;
            for (const domain of domains) {
                doc.cookie = `${encodeURIComponent(name)}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=${path}${domain ? "; domain=" + domain : ""}`;
            }
        } catch (e) { /* ignore */ }
    },

    /** {name: rawValue} for every cookie visible to `win` (optionally filtered). */
    cookieMap(win = window, regex = null) {
        const out = {};
        try {
            const raw = (win.document && win.document.cookie) || "";
            for (const part of raw.split(";")) {
                const i = part.indexOf("=");
                if (i < 0) continue;
                const name = part.slice(0, i).trim();
                if (!name || (regex && !regex.test(name))) continue;
                out[name] = part.slice(i + 1).trim();
            }
        } catch (e) { /* ignore */ }
        return out;
    },

    /** Write a cookie back verbatim (no re-encoding) on host-only + .host domains. */
    setCookieRaw(name, value, win = window) {
        try {
            const doc = win.document;
            const host = win.location?.hostname || "";
            doc.cookie = `${name}=${value}; path=/`;
            if (host) doc.cookie = `${name}=${value}; path=/; domain=.${host}`;
        } catch (e) { /* ignore */ }
    },

    /** Delete every cookie whose name matches `regex`. Returns deleted names. */
    deleteCookiesMatching(regex, win = window) {
        const doomed = utils.cookieNames(win).filter((n) => regex.test(n));
        doomed.forEach((n) => utils.deleteCookie(n, win));
        return doomed;
    },

    /** (Re)write an existing cookie with a new value, preserving path/domain-ish. */
    setCookie(name, value, win = window) {
        try {
            const doc = win.document;
            doc.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)}; path=/; domain=.${win.location.hostname.replace(/^www\./, "")}`;
            doc.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)}; path=/`;
        } catch (e) { /* ignore */ }
    },

    /** Find the first localStorage key whose (base64-decoded) name matches `regex`. */
    lsKeyMatching(storage, regex) {
        try {
            const found = [];
            for (let i = 0; i < storage.length; i++) {
                const key = storage.key(i);
                if (!key) continue;
                let decoded = "";
                try { decoded = atob(key); } catch (e) { decoded = key; }
                if (regex.test(key) || regex.test(decoded)) found.push(key);
            }
            return found;
        } catch (e) {
            return [];
        }
    },

    /** All React props attached to `el` (fiber path), shallow walk. */
    reactPropsOf(el) {
        try {
            for (const key of Object.keys(el)) {
                if (key.startsWith("__reactProps$")) return el[key];
                if (key.startsWith("__reactFiber$") || key.startsWith("__reactContainer$")) {
                    let fiber = el[key];
                    const props = [];
                    let guard = 0;
                    while (fiber && guard++ < 30) {
                        if (fiber.memoizedProps) props.push(fiber.memoizedProps);
                        fiber = fiber.return;
                    }
                    return props;
                }
            }
        } catch (e) { /* ignore */ }
        return null;
    }
};

export default utils;
