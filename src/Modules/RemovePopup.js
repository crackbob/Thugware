// Closes the top-most modal popup (e.g. "host has muted you", surveys...).
function RemovePopup () {
    let doc = this.scope.document;

    const portals = doc.getElementsByClassName("ReactModalPortal");
    if (portals.length) {
        portals[portals.length - 1].remove();
        return false;
    }

    // Fallback for the new client modals.
    const modals = doc.querySelectorAll('.zm-modal, .zm-modal-legacy, [class*="zm-modal__"], [class*="zm-new-modal"]');
    if (modals.length) {
        const topModal = modals[modals.length - 1];
        topModal.remove();
        return false;
    }

    this.hooks.showToast("No popup found");
    return false;
}

export default RemovePopup;
