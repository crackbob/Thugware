import Actions from "./Actions";
import Hooks from "./Hooks";
import PacketHandler from "./PacketHandler";

export default class {
    constructor(scope) {
        this._scope = scope;
        this.hooks = Hooks(this.scope);
        this.actions = Actions(this.hooks);
        this.packetHandler = PacketHandler(this.hooks);
    }

    get scope() {
        if (this._scope) return this._scope;

        const candidates = [];
        try {
            const f = document.getElementById("webclient");
            if (f?.contentWindow) candidates.push(f.contentWindow);
        } catch {}
        candidates.push(window);

        // Prefer a same-origin window that actually hosts the meeting app
        for (const w of candidates) {
            try {
                if (
                    w.MeetingConfig ||
                    typeof w.sendSocketMessage === "function" ||
                    w.document?.getElementById("root")
                ) {
                    return w;
                }
            } catch {}
        }
        return window;
    }
}