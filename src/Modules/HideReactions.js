// Hides reaction pop-ups on your screen (and your own emoji launcher).
// Pure CSS: works on every client version, no packet hook needed.
let hiding = false;
const STYLE_ID = "thugware-hide-reactions-style";
const CLASS_NAME = "thugware-hide-reactions";

function ensureStyle(doc) {
    if (doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
.${CLASS_NAME} .reaction-pop-up-container,
.${CLASS_NAME} [class*="reaction-pop-up"],
.${CLASS_NAME} [class*="reaction-emoji-launcher"],
.${CLASS_NAME} .meeting-reaction-emoji-launcher {
    opacity: 0 !important;
    pointer-events: none !important;
}
`;
    (doc.head || doc.documentElement).appendChild(style);
}

function HideReactions () {
    hiding = !hiding;

    const doc = this.scope.document;
    ensureStyle(doc);

    const targets = [doc, top.document];
    targets.forEach((d) => {
        if (!d?.documentElement) return;
        d.documentElement.classList.toggle(CLASS_NAME, hiding);
    });

    // Also try the old packet hook (only works when the client still exposes
    // an event bus; harmless no-op otherwise).
    try {
        if (!this.packetHandler.initialized) {
            this.packetHandler.init();
        }
    } catch (e) { /* ignore */ }
}

export default HideReactions;
