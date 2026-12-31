// Anon Whiteboard: hides your whiteboard presence (cursor / viewport follows)
// by monkey-patching the whiteboard SDK's publish methods wherever they live.
//
// Zoom's whiteboard SDK is loaded lazily and its object layout changes between
// releases, so nothing is hard-coded: we dynamically discover objects that
// look like the whiteboard controller (globals named *whiteboard* / wb*,
// iframes, hooks.whiteboard + plugins, and React fiber/props hanging off the
// DOM) and patch any function whose name looks like a cursor/viewport publish.
// Discovery is re-run on every tick, so SDK objects created later get hooked
// as soon as they exist. Switching the module off restores every original.
import utils from "../utils";

const state = {
    active: false,
    timer: null,
    originals: [],          // { obj, prop, orig, wrapper }
    scans: 0,
    fullScans: 0
};

const CURSOR_RE = /cursor/i;
const VIEWPORT_RE = /viewport|follow/i;
// Methods that actually send data out (not getters / subscriptions).
const SEND_NAME_RE = /^(publish|send|emit|update|set|broadcast|sync|report|draw|move|show|follow|request)/i;
// Things that are definitely not whiteboard publishers.
const SKIP_PROP_RE = /^(then|constructor|prototype|__proto__|toJSON|toString|valueOf|hasOwnProperty)$/;
const GLOBAL_NAME_RE = /whiteboard|^_?wb(sdk|_|$|api|inst|client|ctrl|controller|manager|plugin)/i;
const OBJ_NAME_RE = /whiteboard|^wb$/i;

function candidateFrom (obj) {
    try {
        if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return false;
        for (const k of Object.keys(obj)) {
            if (CURSOR_RE.test(k) || VIEWPORT_RE.test(k)) return true;
        }
    } catch (e) { /* ignore */ }
    return false;
}

function collectFrom (obj, out, seen, depth, budget) {
    try {
        if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return;
        if (seen.has(obj) || budget.n <= 0) return;
        seen.add(obj);
        budget.n--;
        if (candidateFrom(obj)) out.push(obj);
        if (depth <= 0) return;
        let keys = [];
        try { keys = Object.keys(obj); } catch (e) { return; }
        for (const k of keys) {
            if (keys.length > 400 && budget.n <= 0) break;
            let v;
            try { v = obj[k]; } catch (e) { continue; }
            if (!v || (typeof v !== "object" && typeof v !== "function")) continue;
            // Only descend into things that are plausibly whiteboard-ish or shallow containers.
            if (k === "plugins" || k === "plugin" || Array.isArray(v) || /whiteboard|^wb$/i.test(k)) {
                if (Array.isArray(v)) {
                    for (const item of v.slice(0, 40)) collectFrom(item, out, seen, depth - 1, budget);
                } else if (typeof v === "object") {
                    collectFrom(v, out, seen, depth - 1, budget);
                }
            }
            // Also check for a .plugins map / .get("followPlugin") style container.
            try {
                if (v && typeof v.get === "function" && !seen.has(v)) {
                    const fp = v.get("followPlugin");
                    if (fp) collectFrom(fp, out, seen, depth - 1, budget);
                }
            } catch (e) { /* ignore */ }
        }
    } catch (e) { /* ignore */ }
}

function scanGlobals (win, out, seen) {
    let names = [];
    try { names = Object.getOwnPropertyNames(win); } catch (e) { return; }
    for (const name of names) {
        if (name.length > 64) continue;
        if (/^(whiteboard|wb)/i.test(name) === false && name !== "Whiteboard" && name !== "WB") continue;
        let v;
        try { v = win[name]; } catch (e) { continue; }
        if (!v || typeof v !== "object") continue;
        if (!GLOBAL_NAME_RE.test(name) && !candidateFrom(v)) continue;
        const budget = { n: 250 };
        collectFrom(v, out, seen, 3, budget);
    }
}

function scanHooks (sdk, out, seen) {
    try {
        const hooks = sdk?.hooks;
        const wb = hooks?.whiteboard;
        if (wb) {
            const budget = { n: 250 };
            collectFrom(wb, out, seen, 3, budget);
            try {
                const fp = wb.plugins?.get?.("followPlugin");
                if (fp) collectFrom(fp, out, seen, 2, { n: 80 });
            } catch (e) { /* ignore */ }
        }
        try {
            const st = hooks?.state?.whiteboard;
            if (st && typeof st === "object") collectFrom(st, out, seen, 2, { n: 80 });
        } catch (e) { /* ignore */ }
    } catch (e) { /* ignore */ }
}

function scanIframes (doc, out, seen) {
    try {
        const frames = doc.querySelectorAll("iframe");
        for (const f of frames) {
            let w = null;
            try { w = f.contentWindow; } catch (e) { continue; }
            if (!w || seen.has(w)) continue;
            seen.add(w);
            scanGlobals(w, out, seen);
            try { if (w.__whiteboard || w.whiteboard) collectFrom(w.__whiteboard || w.whiteboard, out, seen, 2, { n: 120 }); } catch (e) { /* ignore */ }
            try {
                chordFiber(f, out, seen, 3);
            } catch (e) { /* ignore */ }
        }
    } catch (e) { /* ignore */ }
}

// Walk React fiber / props hanging off an element.
function chordFiber(el, out, seen, depth) {
    try {
        const keys = Object.keys(el).filter((k) => k.startsWith("__react"));
        for (const k of keys) {
            const val = el[k];
            if (!val) continue;
            if (k.startsWith("__reactProps")) {
                collectFrom(val, out, seen, depth, { n: 60 });
                continue;
            }
            // Fiber node: walk return + child + sibling a little.
            let node = val;
            let steps = 0;
            while (node && steps < 40) {
                steps++;
                try {
                    if (node.memoizedProps && typeof node.memoizedProps === "object") {
                        collectFrom(node.memoizedProps, out, seen, depth, { n: 40 });
                    }
                    if (node.stateNode && typeof node.stateNode === "object" && !(node.stateNode instanceof Node)) {
                        if (candidateFrom(node.stateNode)) out.push(node.stateNode);
                    }
                } catch (e) { /* ignore */ }
                node = node.return;
            }
        }
    } catch (e) { /* ignore */ }
}

function scanDomFiber (doc, out, seen) {
    try {
        // Whiteboard canvas / container elements are the most likely owners.
        const els = doc.querySelectorAll('[class*="whiteboard" i], [id*="whiteboard" i], [class*="wb-" i], canvas, [class*="white-board" i]');
        let count = 0;
        for (const el of els) {
            if (++count > 60) break;
            chordFiber(el, out, seen, 2);
        }
    } catch (e) { /* ignore */ }
}

function discover (sdk, win, full) {
    const out = [];
    const seen = new Set();
    try { scanHooks(sdk, out, seen); } catch (e) { /* ignore */ }
    try { scanGlobals(win, out, seen); } catch (e) { /* ignore */ }
    try { scanIframes(win.document, out, seen); } catch (e) { /* ignore */ }
    if (full || !out.length) {
        try { scanDomFiber(win.document, out, seen); } catch (e) { /* ignore */ }
    }
    return out;
}

function isWrapped (obj, prop) {
    return state.originals.some((o) => o.obj === obj && o.prop === prop);
}

function passThrough (entry, self, args) {
    try { return entry.orig.apply(self, args); } catch (e) { return undefined; }
}

function patchObject (obj, settings) {
    let added = 0;
    let keys = [];
    try { keys = Object.keys(obj); } catch (e) { return 0; }
    for (const prop of keys) {
        if (SKIP_PROP_RE.test(prop)) continue;
        if (!CURSOR_RE.test(prop) && !VIEWPORT_RE.test(prop)) continue;
        let orig;
        try { orig = obj[prop]; } catch (e) { continue; }
        if (typeof orig !== "function" || isWrapped(obj, prop)) continue;
        if (orig.__twAnonWrapped) continue;
        const entry = { obj, prop, orig, wrapper: null };
        // Jitter: occasionally let a call through (with a small random delay) so
        // the client still looks alive instead of a frozen cursor.
        const wrapper = function () {
            if (!state.active) return entry.orig.apply(this, arguments);
            let passChance = 0;
            try {
                const s = settings();
                passChance = utils.num(s.jitter, 0.04, 0, 1);
            } catch (e) { passChance = 0.04; }
            if (Math.random() < passChance) {
                const delay = utils.randInt(20, 180);
                const self = this;
                const args = arguments;
                setTimeout(() => { if (state.active) passThrough(entry, self, args); }, delay);
            }
            return undefined;
        };
        wrapper.__twAnonWrapped = true;
        wrapper.__twAnonOrig = orig;
        try {
            obj[prop] = wrapper;
            entry.wrapper = wrapper;
            state.originals.push(entry);
            added++;
        } catch (e) { /* read-only property: skip */ }
    }
    return added;
}

function sweep (sdk, win, settings, full) {
    const objs = discover(sdk, win, full);
    let added = 0;
    for (const obj of objs) added += patchObject(obj, settings);
    state.lastFound = objs.length;
    return added;
}

function restoreAll () {
    for (const e of state.originals) {
        try {
            if (e.obj[e.prop] === e.wrapper) e.obj[e.prop] = e.orig;
            else if (typeof e.obj[e.prop] === "function" && e.obj[e.prop].__twAnonWrapped) e.obj[e.prop] = e.orig;
        } catch (err) { /* ignore */ }
    }
    state.originals = [];
}

function toast (sdk, msg) {
    try { sdk?.hooks?.showToast?.(msg); return; } catch (e) { /* ignore */ }
    try { console.log("[Thugware] " + msg); } catch (e) { /* ignore */ }
}

function AnonWhiteboard (button) {
    try {
        const sdk = this;
        const win = sdk?.scope || window;
        const settings = () => (button && button.moduleSettings) || {};
        const want = button ? !!button.enabled : !state.active;

        if (!want) {
            state.active = false;
            if (state.timer) { clearInterval(state.timer); state.timer = null; }
            restoreAll();
            toast(sdk, "Anon Whiteboard off");
            return;
        }

        state.active = true;
        state.scans = 0;
        state.fullScans = 0;
        const interval = utils.getInterval(settings(), 1500, 300);

        // Immediate full scan before announcing so a live whiteboard hooks at once.
        let added = sweep(sdk, win, settings, true);
        if (added) toast(sdk, `Anon Whiteboard on (${added} hook${added === 1 ? "" : "s"})`);
        else toast(sdk, "Anon Whiteboard armed — waiting for the whiteboard…");

        if (state.timer) clearInterval(state.timer);
        state.timer = setInterval(() => {
            if (!state.active) return;
            state.scans++;
            if (!win.document) return;
            const full = (state.scans % 4 === 0) || state.originals.length === 0;
            if (full) state.fullScans++;
            let n = 0;
            try { n = sweep(sdk, win, settings, full); } catch (e) { /* ignore */ }
            if (n) toast(sdk, `Anon Whiteboard: hooked ${n} more whiteboard method${n === 1 ? "" : "s"}`);
        }, interval);
    } catch (e) {
        console.warn("[Thugware] AnonWhiteboard", e);
    }
}

AnonWhiteboard.state = state;

export default AnonWhiteboard;
