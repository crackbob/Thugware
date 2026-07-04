export default function (hooks) {
    let ts = {
        initialized: false
    };

    ts.packetHandlers = [];

    ts.onPacket = function (handler) {
        ts.packetHandlers.push(handler);
        return ts.packetHandlers.length - 1;
    }

    ts.init = function () {
        ts.initialized = true;
        const originalOnMessage = hooks.eventBusClass.getInstance().notifyCommandSocoket;

        hooks.eventBusClass.getInstance().notifyCommandSocoket = function(data) {
            let canceled = false;
            const context = {
                cancel: () => { canceled = true; }
            };

            for (const handler of ts.packetHandlers) {
                handler(data, context);
                if (canceled) return;
            }


            return originalOnMessage.call(this, data);
        };
    }

    return ts;
}

