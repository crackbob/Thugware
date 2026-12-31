// Intercepts zoom socket packets so modules (HideReactions, ForceHostKey, ...)
// can inspect / rewrite them before the client sees them.
// The old webclient exposed `eventBusClass`; the new one does not, so init()
// degrades gracefully instead of throwing.
export default function (hooks) {
    let ts = {
        initialized: false
    };

    ts.packetHandlers = [];

    ts.onPacket = function (handler) {
        ts.packetHandlers.push(handler);
        return ts.packetHandlers.length - 1;
    };

    ts.removePacketHandler = function (id) {
        if (id === undefined || id === null) return;
        ts.packetHandlers[id] = null;
    };

    ts.emit = function (packet, context) {
        let canceled = false;
        const ctx = context || {
            cancel: () => { canceled = true; }
        };

        for (const handler of ts.packetHandlers) {
            if (typeof handler !== "function") continue;
            try {
                handler(packet, ctx);
            } catch (e) {
                console.warn("[Thugware] packet handler failed", e);
            }
            if (canceled) return true;
        }
        return canceled;
    };

    // Returns true when packet interception is actually available.
    ts.init = function () {
        if (ts.initialized) return ts.intercepting === true;

        let bus = null;
        try {
            bus = hooks.eventBusClass?.getInstance?.() || null;
        } catch (e) {
            bus = null;
        }

        if (bus && typeof bus.notifyCommandSocoket === "function") {
            const originalOnMessage = bus.notifyCommandSocoket;

            bus.notifyCommandSocoket = function (data) {
                let canceled = false;
                const context = {
                    cancel: () => { canceled = true; }
                };

                for (const handler of ts.packetHandlers) {
                    if (typeof handler !== "function") continue;
                    try {
                        handler(data, context);
                    } catch (e) {
                        console.warn("[Thugware] packet handler failed", e);
                    }
                    if (canceled) return;
                }

                return originalOnMessage.call(this, data);
            };

            ts.intercepting = true;
        } else {
            // New web client: packets are not interceptable from the outside.
            // Modules fall back to state / CSS based behaviour.
            ts.intercepting = false;
        }

        ts.initialized = true;
        return ts.intercepting;
    };

    return ts;
}
