// Fake Cam / Fake Mic: feed a local video / audio file into Zoom as your camera / microphone.
// Works by overriding navigator.mediaDevices.getUserMedia in the client window:
// whenever Zoom asks for a video (or audio) track, it gets a track cloned from a
// hidden <video> element that plays the chosen file on loop.
//   Fake Cam: any video file.  Fake Mic: any audio file (or a video file → its audio).
// Enabling also restarts the camera / unmutes the mic so Zoom picks up the fake track.

// One active screen per window: main window and every bot window are
// independent (win -> { win, file, slot }).
const camSlots = new Map(); // { win, file, slot }
const micSlots = new Map();

function fakeToast(sdk, msg) {
    try { sdk.hooks.showToast(msg); } catch (e) { console.warn("[Thugware] " + msg); }
}

function fakeCurUser(sdk) {
    try { return sdk.hooks.state.meeting.currentUser; } catch (e) { return null; }
}

// deviceId Zoom asked for in the getUserMedia constraints ("default" if none).
function deviceIdFromConstraint(c) {
    if (typeof c === "string") return c;
    if (c && typeof c === "object") {
        const d = c.deviceId;
        if (typeof d === "string") return d;
        if (d && typeof d === "object") return d.exact || d.ideal || "default";
    }
    return "default";
}

// Zoom's app layer compares the captured track's getSettings().deviceId with its
// camera list and stops the capture ("CAN_NOT_FIND_CAMERA") if it is unknown, so a
// fake track must report the deviceId Zoom asked for.
function patchFakeTrack(t, slot) {
    if (slot.fakeDeviceId && typeof t.getSettings === "function") {
        const real = t.getSettings.bind(t);
        try {
            Object.defineProperty(t, "getSettings", {
                configurable: true, writable: true,
                value: function () { const s = real() || {}; s.deviceId = slot.fakeDeviceId; return s; },
            });
        } catch (e) {}
    }
    if (slot.fakeLabel) {
        try { Object.defineProperty(t, "label", { configurable: true, get: function () { return slot.fakeLabel; } }); } catch (e) {}
    }
    // Zoom reports currentDeviceID from track.getCapabilities().deviceId, then the app
    // checks it against its device list ("CAN_NOT_FIND_CAMERA" for unknown ids).
    if (slot.fakeDeviceId && typeof t.getCapabilities === "function") {
        const realCaps = t.getCapabilities.bind(t);
        try {
            Object.defineProperty(t, "getCapabilities", {
                configurable: true, writable: true,
                value: function () { let c = {}; try { c = realCaps() || {}; } catch (e) {} c.deviceId = slot.fakeDeviceId; return c; },
            });
        } catch (e) {}
    }
    // Chrome's captureStream can flip muted for a moment when the source loops; Zoom
    // stops the capture when it sees that (shouldCaptureVideo), so never report it.
    try { Object.defineProperty(t, "muted", { configurable: true, get: function () { return false; } }); } catch (e) {}
    return t;
}

// One patched getUserMedia per window, shared by both modules.
function getMediaCtrl(win) {
    if (win.__thugFakeMedia && win.__thugFakeMedia.v === 7) return win.__thugFakeMedia;
    const md = win.navigator && win.navigator.mediaDevices;
    if (!md || typeof md.getUserMedia !== "function") return null;

    // Keep the real getUserMedia from the first time we patch, so re-injecting
    // Thugware rebuilds the wrapper instead of stacking wrappers on wrappers.
    if (typeof win.__thugGumNative !== "function") {
        const legacy = win.__thugFakeMedia && win.__thugFakeMedia.orig;
        const native = typeof legacy === "function" && legacy !== md.getUserMedia ? legacy : md.getUserMedia.bind(md);
        try { Object.defineProperty(win, "__thugGumNative", { value: native, configurable: true, writable: true }); }
        catch (e) { win.__thugGumNative = native; }
    }
    const ctrl = { v: 7, win, md, orig: win.__thugGumNative, video: null, audio: null, calls: 0, last: [] };

    const acquire = async (kind, constraint) => {
        const slot = ctrl[kind];
        if (slot) {
            if (!slot.fakeDeviceId) {
                // Report a deviceId Zoom knows about: the requested one if it is a real
                // device, else the first real device of that kind, else "default".
                const requested = deviceIdFromConstraint(constraint);
                let did = null, label = null;
                try {
                    const list = md.enumerateDevices ? await md.enumerateDevices() : [];
                    const kd = (list || []).filter((d) => d.kind === (kind === "video" ? "videoinput" : "audioinput"));
                    const pick = kd.find((d) => d.deviceId === requested) ||
                        kd.find((d) => d.deviceId && d.deviceId !== "default") || kd[0];
                    if (pick && pick.deviceId) { did = pick.deviceId; label = pick.label; }
                } catch (e) {}
                slot.fakeDeviceId = did || "default";
                if (label) slot.fakeLabel = label;
            }
            const attempt = () => {
                try { return slot.tracks() || []; } catch (e) { return []; }
            };
            let tracks = attempt();
            if (tracks.length) return { tracks, fake: true };
            // File not decoded yet: wait for the element, then fall back to the real device.
            if (slot.waitReady) await slot.waitReady(5000);
            tracks = attempt();
            if (tracks.length) return { tracks, fake: true };
            return acquireReal(kind, constraint);
        }
        return acquireReal(kind, constraint);
    };
    const acquireReal = (kind, constraint) => {
        const cons = {};
        cons[kind] = constraint;
        return ctrl.orig(cons).then((s) => ({ tracks: s.getTracks(), fake: false }));
    };

    md.getUserMedia = function (constraints) {
        const cc = constraints || {};
        const wantVideo = cc.video !== undefined && cc.video !== false;
        const wantAudio = cc.audio !== undefined && cc.audio !== false;
        if (!wantVideo && !wantAudio) return ctrl.orig(constraints);

        ctrl.calls++;
        const jobs = [];
        if (wantVideo) jobs.push(acquire("video", cc.video));
        if (wantAudio) jobs.push(acquire("audio", cc.audio));
        return Promise.all(jobs.map((p) => p.then((r) => r, (e) => ({ err: e })))).then((res) => {
            const tracks = [];
            let err = null, fv = false, fa = false;
            res.forEach((r) => {
                if (r.err) { err = r.err; return; }
                tracks.push(...r.tracks);
                if (r.fake) { if (r.tracks[0] && r.tracks[0].kind === "audio") fa = true; else fv = true; }
            });
            ctrl.last.push({ v: wantVideo, a: wantAudio, n: tracks.length, fakeV: fv, fakeA: fa });
            if (ctrl.last.length > 20) ctrl.last.shift();
            if (!tracks.length) throw err || new Error("getUserMedia failed");
            const stream = new win.MediaStream(tracks);
            ctrl.stream = stream;
            ctrl.tracks = tracks;
            return stream;
        });
    };

    try { Object.defineProperty(win, "__thugFakeMedia", { value: ctrl, configurable: true, writable: true }); }
    catch (e) { win.__thugFakeMedia = ctrl; }
    return ctrl;
}

function makeFakeSlot(win, doc, file, kind) {
    const el = doc.createElement("video");
    const objUrl = win.URL.createObjectURL(file);
    el.src = objUrl;
    el.loop = true;
    el.playsInline = true;
    el.autoplay = true;
    el.preload = "auto";
    // Keep it in the DOM but out of sight: Chrome may stop feeding frames from
    // detached / display:none media elements.
    el.style.cssText =
        "position:fixed;left:-8px;top:-8px;width:2px;height:2px;opacity:0.01;" +
        "pointer-events:none;z-index:-1;";
    if (kind === "video") el.muted = true; // no audio leak; audio is Fake Mic's job
    doc.body.appendChild(el);
    const p = el.play();
    if (p && p.catch) p.catch(() => { /* blocked before gesture: enabling is a click, so ok */ });

    el.__twFakeSlot = true; // never muted/removed by the bot sound gate or slimCSS
    const slot = { el, kind, file, stream: null, track: null, audioCtx: null, dest: null, srcNode: null, canvas: null, canvasStop: null };

    if (kind === "audio") {
        // Route the element's audio into a WebAudio stream (not to the speakers).
        try {
            const AC = win.AudioContext || win.webkitAudioContext;
            const ctx = (win.__thugFakeAudioCtx = win.__thugFakeAudioCtx || new AC());
            slot.audioCtx = ctx;
            slot.srcNode = ctx.createMediaElementSource(el);
            slot.dest = ctx.createMediaStreamDestination();
            slot.srcNode.connect(slot.dest);
            if (ctx.state === "suspended") { try { ctx.resume(); } catch (e) {} }
        } catch (e) { console.warn("[Thugware] FakeMic audio graph", e); }
    }

    // Zoom's encode worker copies each frame with its own plane layout. <video>.captureStream()
    // yields I420A frames (coded width padded to 704 + an alpha plane) and the worker's I420A
    // layout is missing, so copyTo throws "destination is not large enough" on every frame:
    // nothing is encoded and the 30 s media health check turns the camera off. A 2D canvas
    // (alpha:false) capture stream yields tightly packed NV12, which the worker copies fine.
    const startVideoCanvas = () => {
        const w = el.videoWidth, h = el.videoHeight;
        if (!w || !h) return;
        const canvas = doc.createElement("canvas");
        canvas.width = w; canvas.height = h;
        let ctx = null;
        try { ctx = canvas.getContext("2d", { alpha: false }); } catch (e) {}
        if (!ctx) return;
        let stopped = false;
        slot.canvas = canvas;
        slot.canvasStop = () => { stopped = true; };
        const draw = () => { try { ctx.drawImage(el, 0, 0, w, h); } catch (e) {} };
        if (typeof el.requestVideoFrameCallback === "function") {
            const onFrame = () => { if (stopped) return; draw(); el.requestVideoFrameCallback(onFrame); };
            el.requestVideoFrameCallback(onFrame);
        } else {
            const tick = () => { if (stopped) return; draw(); win.requestAnimationFrame(tick); };
            win.requestAnimationFrame(tick);
        }
        draw();
    };

    slot.tracks = function () {
        if (kind === "audio" && slot.dest) {
            let t = slot.dest.stream.getAudioTracks()[0];
            if (!t) return [];
            return [patchFakeTrack(t.clone(), slot)];
        }
        if (el.readyState < 2) return []; // no frame data yet
        if (kind === "video" && !slot.canvas) startVideoCanvas();
        if (!slot.track || slot.track.readyState === "ended") {
            if (slot.canvas) slot.stream = slot.canvas.captureStream(30);
            else slot.stream = el.captureStream ? el.captureStream(30) : el.mozCaptureStream(30);
            slot.track = (kind === "audio" ? slot.stream.getAudioTracks() : slot.stream.getVideoTracks())[0] || null;
        }
        if (!slot.track) return [];
        return [patchFakeTrack(slot.track.clone(), slot)];
    };

    slot.waitReady = function (ms) {
        return new Promise((resolve) => {
            if (slot.tracks().length) return resolve(true);
            let done = false;
            const finish = (ok) => {
                if (done) return;
                done = true;
                el.removeEventListener("loadeddata", onEv);
                el.removeEventListener("canplay", onEv);
                el.removeEventListener("playing", onEv);
                win.clearTimeout(to);
                resolve(ok);
            };
            const onEv = () => { if (slot.tracks().length) finish(true); };
            el.addEventListener("loadeddata", onEv);
            el.addEventListener("canplay", onEv);
            el.addEventListener("playing", onEv);
            const to = win.setTimeout(() => finish(false), ms || 5000);
            try { el.play(); } catch (e) {}
        });
    };

    slot.stop = function () {
        try { slot.canvasStop && slot.canvasStop(); } catch (e) {}
        try { slot.stream && slot.stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
        try { el.pause(); } catch (e) {}
        try { el.removeAttribute("src"); el.load(); } catch (e) {}
        try { el.remove(); } catch (e) {}
        try { win.URL.revokeObjectURL(objUrl); } catch (e) {}
        if (slot.audioCtx) {
            // The element's audio graph is single-use; next audio slot gets a fresh context.
            try { slot.srcNode && slot.srcNode.disconnect(); } catch (e) {}
            try { slot.audioCtx.close(); } catch (e) {}
            try { delete win.__thugFakeAudioCtx; } catch (e) {}
        }
    };
    return slot;
}

function restartCameraForFake(sdk, win) {
    // Retry a few times: right after a rejoin / at page load Zoom's capture
    // prop may not be mounted yet and toggleVideo(true) throws.
    const on = (attempt) => {
        try {
            const cu = fakeCurUser(sdk);
            if (cu && cu.bVideoOn) return;
            sdk.actions.toggleVideo(true);
        } catch (e) {
            if (attempt >= 10) { fakeToast(sdk, "Fake Cam: " + (e && e.message || e)); return; }
            win.setTimeout(() => on(attempt + 1), 900);
        }
    };
    const cu = fakeCurUser(sdk);
    if (cu && cu.bVideoOn) {
        try { sdk.actions.toggleVideo(false); } catch (e) {}
        win.setTimeout(() => on(0), 700);
    } else {
        on(0);
    }
}

function findJoinAudioButton(doc) {
    const bs = Array.from(doc.querySelectorAll("button"));
    return bs.find((b) => /^join audio by computer$/i.test((b.getAttribute("aria-label") || "").trim())) ||
        bs.find((b) => /join audio by computer/i.test((b.innerText || "").trim()));
}

// Zoom captures the microphone once, when computer audio is joined, and a plain
// mute/unmute keeps reusing that capture. To make Zoom call getUserMedia again we
// leave computer audio and join it again (same thing the user would do by hand).
function rejoinComputerAudio(sdk, win) {
    return new Promise((resolve) => {
        const h = sdk.hooks;
        const doc = win.document;
        const isJoined = () => {
            const c = fakeCurUser(sdk);
            return !!(c && c.audio === "computer" && c.audioConnectionStatus === 2);
        };
        const doJoin = () => {
            const btn = findJoinAudioButton(doc);
            if (!btn) { resolve(false); return; }
            try { btn.click(); } catch (e) { resolve(false); return; }
            const t0 = Date.now();
            const poll = () => {
                if (isJoined()) return resolve(true);
                if (Date.now() - t0 > 8000) return resolve(false);
                win.setTimeout(poll, 200);
            };
            win.setTimeout(poll, 300);
        };
        const cu = fakeCurUser(sdk);
        const lv = typeof h.findReactProp === "function" ? h.findReactProp("leaveVoipAudio") : null;
        if (cu && cu.audio === "computer" && typeof lv === "function") {
            try { lv(); } catch (e) {}
            win.setTimeout(doJoin, 900);
        } else {
            win.setTimeout(doJoin, 300);
        }
    });
}

function unmuteFakeMic(sdk, win) {
    const h = sdk.hooks;
    try {
        if (typeof h.unmuteAudio === "function") h.unmuteAudio();
        else sdk.actions.toggleMute(false);
    } catch (e) { fakeToast(sdk, "Fake Mic: " + (e && e.message || e)); }
}

function muteRealMic(sdk) {
    const h = sdk.hooks;
    try {
        if (typeof h.muteAudio === "function") h.muteAudio();
        else sdk.actions.toggleMute(true);
    } catch (e) {}
}

function FakeCam(button) {
    const sdk = this;
    const win = sdk.scope;
    const doc = win.document;
    const cu = fakeCurUser(sdk);
    const ctrl0 = win.__thugFakeMedia;
    let camSlot = camSlots.get(win) || null;
    const active = camSlot && ctrl0 && ctrl0.video === camSlot.slot;

    if (active) { // turning off
        ctrl0.video = null;
        if (cu && cu.bVideoOn) { try { sdk.actions.toggleVideo(false); } catch (e) {} }
        const slot = camSlot.slot;
        camSlots.delete(win);
        win.setTimeout(() => { try { slot.stop(); } catch (e) {} }, 800);
        fakeToast(sdk, "Fake Cam off");
        return;
    }
    if (camSlot) { // stale slot (Zoom turned the camera off by itself)
        const old = camSlot.slot;
        camSlots.delete(win);
        win.setTimeout(() => { try { old.stop(); } catch (e) {} }, 500);
    }

    const file = button && button.moduleSettings && button.moduleSettings.file;
    if (!file) { fakeToast(sdk, "Fake Cam: choose a video file first (+)"); return false; }
    const ctrl = getMediaCtrl(win);
    if (!ctrl) { fakeToast(sdk, "Fake Cam: navigator.mediaDevices unavailable"); return false; }

    try {
        const slot = makeFakeSlot(win, doc, file, "video");
        ctrl.video = slot;
        camSlots.set(win, { win, file, slot });
        restartCameraForFake(sdk, win);
        fakeToast(sdk, "Fake Cam on: " + file.name);
    } catch (e) {
        ctrl.video = null; camSlots.delete(win);
        fakeToast(sdk, "Fake Cam failed: " + (e && e.message || e));
        return false;
    }
}

function FakeMic(button) {
    const sdk = this;
    const win = sdk.scope;
    const doc = win.document;
    const cu = fakeCurUser(sdk);
    const ctrl0 = win.__thugFakeMedia;
    let micSlot = micSlots.get(win) || null;
    const active = micSlot && ctrl0 && ctrl0.audio === micSlot.slot;

    if (active) { // turning off
        ctrl0.audio = null;
        const slot = micSlot.slot;
        micSlots.delete(win);
        // Rejoin with the real microphone (ctrl.audio is null now → real device).
        rejoinComputerAudio(sdk, win).then(() => {
            try { slot.stop(); } catch (e) {}
            const c = fakeCurUser(sdk);
            if (c && c.muted === false) muteRealMic(sdk);
        });
        fakeToast(sdk, "Fake Mic off");
        return;
    }
    if (micSlot) {
        const old = micSlot.slot;
        micSlots.delete(win);
        win.setTimeout(() => { try { old.stop(); } catch (e) {} }, 500);
    }

    const file = button && button.moduleSettings && button.moduleSettings.file;
    if (!file) { fakeToast(sdk, "Fake Mic: choose an audio file first (+)"); return false; }
    const ctrl = getMediaCtrl(win);
    if (!ctrl) { fakeToast(sdk, "Fake Mic: navigator.mediaDevices unavailable"); return false; }

    try {
        const slot = makeFakeSlot(win, doc, file, "audio");
        ctrl.audio = slot;
        micSlots.set(win, { win, file, slot });
        fakeToast(sdk, "Fake Mic on: " + file.name);
        // Retry when the join-audio button/audio state is not ready yet (right
        // after a rejoin or at page load).
        const finish = (attempt) => {
            rejoinComputerAudio(sdk, win).then((ok) => {
                const cur = micSlots.get(win);
                if (!cur || cur.slot !== slot) return;
                if (ok || attempt >= 4) { unmuteFakeMic(sdk, win); return; }
                win.setTimeout(() => finish(attempt + 1), 1200);
            });
        };
        finish(0);
    } catch (e) {
        ctrl.audio = null; micSlots.delete(win);
        fakeToast(sdk, "Fake Mic failed: " + (e && e.message || e));
        return false;
    }
}

export { FakeCam, FakeMic };
export default { FakeCam, FakeMic };
