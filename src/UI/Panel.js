import styles from "./style.css";
import settingsStore from "../settingsStore";

function injectCSS(css) {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
}

injectCSS(styles);

export default class {
    constructor(title, toggle = true) {
        this.panel = document.createElement('div');
        this.panel.className = "Thugware-panel";
        document.body.appendChild(this.panel);

        this.header = document.createElement('h2');
        this.header.className = "Thugware-header";
        this.header.textContent = title;
        this.panel.appendChild(this.header);

        this.buttonContainer = document.createElement('div');
        this.buttonContainer.className = "Thugware-button-container";
        this.panel.appendChild(this.buttonContainer);

        this.isDragging = false;
        this.offset = { x: 0, y: 0 };
        this.activeDrawer = null;
        // Settings/enabled-state persistence (IndexedDB "Thugware").
        // Saving stays off until restore() has read the stored state, so the
        // defaults created at startup can never overwrite saved settings.
        this.persistenceReady = false;
        this._syncTimer = null;

        this.initDrag();

        if (toggle) {
            this.initToggleButton();
        }
    }

    toggle () {
        if (this.panel.style.display === 'none') {
            this.panel.style.display = 'block';
        } else {
            this.panel.style.display = 'none';
        }
    }

    initToggleButton () {
        let toggleButton = document.createElement("div");
        toggleButton.textContent = "💣";
        toggleButton.style.position = "fixed";
        toggleButton.style.top = "50px";
        toggleButton.style.left = "0px";
        toggleButton.style.padding = "10px 10px";
        toggleButton.style.backgroundColor = "rgba(25, 25, 25, 0.75)";
        toggleButton.style.border = "1px solid rgb(0 255 10)";
        toggleButton.style.color = "#fff";
        toggleButton.style.borderRadius = "0 5px 5px 0";
        toggleButton.style.cursor = "pointer";
        toggleButton.style.zIndex = "9999999";
        toggleButton.style.userSelect = "none";

        toggleButton.addEventListener("click", this.toggle.bind(this));

        let isDragging = false;
        let offsetY = 0;

        toggleButton.addEventListener("mousedown", function (event) {
            isDragging = true;
            offsetY = event.clientY - toggleButton.getBoundingClientRect().top;
            event.preventDefault();
        });

        document.addEventListener("mousemove", function (event) {
            if (isDragging) {
                toggleButton.style.top = `${event.clientY - offsetY}px`;
            }
        });

        document.addEventListener("mouseup", function () {
            isDragging = false;
        });

        document.body.appendChild(toggleButton);

    }

    initDrag() {
        this.header.style.cursor = 'grab';

        this.header.addEventListener('pointerdown', (event) => {
            this.isDragging = true;
            this.offset.x = event.clientX - this.panel.getBoundingClientRect().left;
            this.offset.y = event.clientY - this.panel.getBoundingClientRect().top;
            this.header.setPointerCapture(event.pointerId);
            this.header.style.cursor = 'grabbing';
        });

        this.header.addEventListener('pointermove', (event) => {
            if (this.isDragging) {
                this.panel.style.left = `${event.clientX - this.offset.x}px`;
                this.panel.style.top = `${event.clientY - this.offset.y}px`;
            }
        });

        this.header.addEventListener('pointerup', (event) => {
            this.isDragging = false;
            this.header.releasePointerCapture(event.pointerId);
            this.header.style.cursor = 'grab';
        });
    }

    syncSettingsToggle(button) {
        if (!button?.settingsToggle) {
            return;
        }

        button.settingsToggle.textContent = button.settingsDrawer?.parentElement ? '−' : '+';
    }

    closeSettings(button = null) {
        const buttons = Array.from(this.buttonContainer.querySelectorAll('.Thugware-button'));

        buttons.forEach((entry) => {
            if (entry.settingsDrawer?.parentElement) {
                entry.settingsDrawer.remove();
            }

            entry.settingsDrawer = null;
            entry.classList.remove('Thugware-settings-open');
            this.syncSettingsToggle(entry);
        });

        if (button && button.settingsDrawer?.parentElement) {
            button.settingsDrawer.remove();
            button.settingsDrawer = null;
            button.classList.remove('Thugware-settings-open');
            this.syncSettingsToggle(button);
        }

        this.activeDrawer = null;
    }

    openSettings(button) {
        if (button.settingsDrawer?.parentElement) {
            this.closeSettings(button);
            return;
        }

        this.closeSettings();

        const config = button?.moduleSettingsConfig || {};
        const fields = config.fields || [];
        const title = config.title || `${button?.innerText || 'Module'} Settings`;

        const drawer = document.createElement('div');
        drawer.className = 'Thugware-settings-drawer';

        if (fields.length) {
            fields.forEach((field) => {
                const row = document.createElement('div');
                row.className = 'Thugware-settings-row';

                const label = document.createElement('span');
                label.className = 'Thugware-settings-label';
                label.textContent = field.label || field.name;
                row.appendChild(label);

                const controlWrap = document.createElement('div');
                controlWrap.className = 'Thugware-settings-control';

                let input;
                if (field.type === 'checkbox') {
                    input = document.createElement('input');
                    input.type = 'checkbox';
                    input.checked = Boolean(button.moduleSettings?.[field.name] ?? field.default ?? false);
                    input.addEventListener('change', () => {
                        button.moduleSettings = button.moduleSettings || {};
                        button.moduleSettings[field.name] = input.checked;
                        this.saveButton(button);
                    });
                } else if (field.type === 'textarea') {
                    input = document.createElement('textarea');
                    input.rows = 2;
                    input.placeholder = field.placeholder || '';
                    input.value = button.moduleSettings?.[field.name] ?? field.default ?? '';
                    input.addEventListener('input', () => {
                        button.moduleSettings = button.moduleSettings || {};
                        button.moduleSettings[field.name] = input.value;
                        this.saveButton(button);
                    });
                } else if (field.type === 'file') {
                    input = document.createElement('input');
                    input.type = 'file';
                    if (field.accept) input.accept = field.accept;
                    const current = button.moduleSettings?.[field.name];
                    const showPicked = () => {
                        const picked = button.moduleSettings?.[field.name];
                        label.textContent = (field.label || field.name) + (picked?.name ? ': ' + picked.name : '');
                    };
                    input.addEventListener('change', () => {
                        button.moduleSettings = button.moduleSettings || {};
                        button.moduleSettings[field.name] = input.files && input.files[0] || null;
                        showPicked();
                        this.saveButton(button);
                    });
                    if (current?.name) label.textContent = (field.label || field.name) + ': ' + current.name;
                } else {
                    input = document.createElement('input');
                    input.type = field.type || 'text';
                    input.placeholder = field.placeholder || '';
                    input.value = button.moduleSettings?.[field.name] ?? field.default ?? '';
                    input.addEventListener('input', () => {
                        button.moduleSettings = button.moduleSettings || {};
                        button.moduleSettings[field.name] = input.value;
                        this.saveButton(button);
                    });
                }

                input.className = 'Thugware-settings-input';
                controlWrap.appendChild(input);
                row.appendChild(controlWrap);
                drawer.appendChild(row);
            });
        }

        // Generic per-module "AutoEnable" checkbox (default off): when ticked,
        // this module is turned on automatically after a reload/refresh. It is
        // offered on every toggle module, even those without their own fields.
        if (!button.isOneShot && !fields.some((f) => f && f.name === "autoEnable")) {
            const row = document.createElement('div');
            row.className = 'Thugware-settings-row';

            const label = document.createElement('span');
            label.className = 'Thugware-settings-label';
            label.textContent = 'AutoEnable';
            row.appendChild(label);

            const controlWrap = document.createElement('div');
            controlWrap.className = 'Thugware-settings-control';

            const input = document.createElement('input');
            input.type = 'checkbox';
            input.title = 'Turn this module on automatically after a reload';
            input.checked = button.moduleSettings?.autoEnable === true;
            input.addEventListener('change', () => {
                button.moduleSettings = button.moduleSettings || {};
                button.moduleSettings.autoEnable = input.checked;
                this.saveButton(button);
            });
            input.className = 'Thugware-settings-input';
            controlWrap.appendChild(input);
            row.appendChild(controlWrap);
            drawer.appendChild(row);
        }

        button.after(drawer);
        button.settingsDrawer = drawer;
        button.classList.add('Thugware-settings-open');
        this.syncSettingsToggle(button);
        this.activeDrawer = drawer;
    }

    addButton(title, callback, enabled = false, settingsConfig = {}) {
        let button = document.createElement('button');
        button.className = "Thugware-button";
        button.innerText = title;
        button.enabled = enabled;
        button.moduleTitle = title;
        button.moduleCallback = callback;
        button.moduleSettings = { ...(settingsConfig.defaultSettings || {}) };
        button.moduleSettingsConfig = settingsConfig;
        button.isOneShot = !!settingsConfig?.oneShot;
        // Every toggle module gets a settings drawer: its own fields (if any)
        // plus the generic AutoEnable checkbox. One-shot buttons (ClearAll,
        // Reset Settings, Bot Meeting) never have a drawer unless they declare fields.
        button.hasSettings = !!settingsConfig?.fields?.length || !button.isOneShot;

        function updateStyle () {
            if (button.enabled) {
                button.style.backgroundColor = "rgba(0, 194, 48, 0.85)";
            } else {
                button.style.backgroundColor = "rgb(26 26 26 / 75%)";
            }
        };

        function updateSettingsToggle() {
            if (button.settingsToggle) {
                button.settingsToggle.textContent = button.settingsDrawer?.parentElement ? '−' : '+';
            }
        }

        updateStyle();
        button.refreshStyle = updateStyle;

        if (button.hasSettings) {
            const toggleButton = document.createElement('span');
            toggleButton.className = 'Thugware-settings-toggle';
            toggleButton.textContent = '+';
            toggleButton.setAttribute('aria-hidden', 'true');
            button.appendChild(toggleButton);
            button.settingsToggle = toggleButton;

            toggleButton.addEventListener('click', (event) => {
                event.stopPropagation();
                this.openSettings(button);
            });
        }

        button.addEventListener("contextmenu", (event) => {
            event.preventDefault();
            this.openSettings(button);
        });

        button.addEventListener("click", (event) => {
            if (event?.button !== undefined && event.button !== 0) {
                return;
            }

            this.setButtonEnabled(button, !button.enabled);
            this.saveButton(button);
        });

        this.buttonContainer.appendChild(button);
        updateSettingsToggle();
        return button;
    }

    /**
     * Drive one module button exactly like a user click does: flip `enabled`,
     * call the module callback, and revert when it returns exactly `false`
     * (one-shot buttons / failed starts). Used by clicks and by restore().
     */
    setButtonEnabled(button, want) {
        want = !!want;
        if (!!button.enabled === want) return false;
        const previousState = button.enabled;
        button.enabled = want;
        if (typeof button.refreshStyle === "function") button.refreshStyle();
        let shouldStayEnabled;
        try {
            shouldStayEnabled = button.moduleCallback(button);
        } catch (e) {
            console.warn("[Thugware] module", button.moduleTitle, e);
        }
        // Async callback (e.g. ClearAllFingerprints / Reset Settings): the button
        // stays lit while the work runs and reverts to its previous state when
        // the returned promise resolves to exactly `false`.
        if (shouldStayEnabled && typeof shouldStayEnabled.then === "function") {
            shouldStayEnabled.then((v) => {
                if (v === false && button.enabled === want) {
                    button.enabled = previousState;
                    if (typeof button.refreshStyle === "function") button.refreshStyle();
                    this.saveButton(button);
                }
            }).catch(() => {});
            return true;
        }
        if (shouldStayEnabled === false) {
            button.enabled = previousState;
            if (typeof button.refreshStyle === "function") button.refreshStyle();
            return false;
        }
        return true;
    }

    /** Serializable snapshot of one module: enabled flag + primitive settings. */
    moduleRecord(button) {
        const settings = {};
        const files = {};
        const ms = button.moduleSettings || {};
        for (const k of Object.keys(ms)) {
            const v = ms[k];
            if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean") settings[k] = v;
            // File / Blob settings (Fake Cam video, Fake Mic audio) are
            // structured-cloneable, so they survive in IndexedDB too.
            else if (typeof Blob !== "undefined" && v instanceof Blob) files[k] = v;
        }
        const rec = { enabled: !!button.enabled, settings, updatedAt: Date.now() };
        if (Object.keys(files).length) rec.files = files;
        return rec;
    }

    /** Persist one module to IndexedDB "Thugware" (only when something changed). */
    saveButton(button) {
        if (!this.persistenceReady || !button || !button.moduleTitle) return;
        let rec;
        try { rec = this.moduleRecord(button); } catch (e) { return; }
        const fileSig = rec.files ? Object.keys(rec.files).map((k) => k + ":" + (rec.files[k].name || "") + ":" + rec.files[k].size + ":" + (rec.files[k].lastModified || 0)).join(",") : "";
        const sig = (rec.enabled ? "1" : "0") + "|" + JSON.stringify(rec.settings) + "|" + fileSig;
        if (button._lastSavedSig === sig) return;
        button._lastSavedSig = sig;
        try { settingsStore.saveModule(button.moduleTitle, rec); } catch (e) { /* ignore */ }
    }

    /** Save every module whose enabled flag or settings differ from last save. */
    syncAll() {
        const buttons = Array.from(this.buttonContainer.querySelectorAll('.Thugware-button'));
        for (const button of buttons) this.saveButton(button);
    }

    startAutoSync(ms = 1000) {
        if (this._syncTimer) return;
        this._syncTimer = setInterval(() => {
            try { this.syncAll(); } catch (e) { /* ignore */ }
        }, ms);
    }

    /**
     * Load the saved settings from IndexedDB "Thugware" and apply them to the
     * buttons created so far. Settings fields are restored from the saved
     * record (file fields keep their default - a File cannot be restored from
     * storage). Enabled state after a reload is driven ONLY by each module's
     * AutoEnable checkbox (default off): modules with autoEnable === true are
     * started through the same path as a click, everything else stays off.
     */
    async restore() {
        let saved = {};
        try { saved = await settingsStore.loadAll(); } catch (e) { saved = {}; }
        const buttons = Array.from(this.buttonContainer.querySelectorAll('.Thugware-button'));
        for (const button of buttons) {
            const rec = saved[button.moduleTitle];
            if (!rec || typeof rec !== "object") continue;
            const fields = button.moduleSettingsConfig?.fields || [];
            if (rec.settings && typeof rec.settings === "object") {
                for (const f of fields) {
                    if (!f || f.type === "file") continue;
                    if (Object.prototype.hasOwnProperty.call(rec.settings, f.name)) {
                        button.moduleSettings = button.moduleSettings || {};
                        button.moduleSettings[f.name] = rec.settings[f.name];
                    }
                }
                // File fields restored from the stored File/Blob (if any).
                if (rec.files && typeof rec.files === "object") {
                    for (const f of fields) {
                        if (!f || f.type !== "file") continue;
                        const v = rec.files[f.name];
                        if (v && typeof v.size === "number") {
                            button.moduleSettings = button.moduleSettings || {};
                            button.moduleSettings[f.name] = v;
                        }
                    }
                }
            }
            // AutoEnable (per module, default off): only modules whose checkbox
            // was ticked are started again after a reload. One-shot buttons are
            // never auto-started. Records written before AutoEnable existed fall
            // back to the module's own default (AutoClearUUID ships ticked).
            const hasAuto = Object.prototype.hasOwnProperty.call(rec.settings || {}, "autoEnable");
            if (!button.isOneShot && hasAuto) {
                button.moduleSettings = button.moduleSettings || {};
                button.moduleSettings.autoEnable = rec.settings.autoEnable === true;
            }
            const auto = !button.isOneShot && (hasAuto ? rec.settings.autoEnable === true : button.moduleSettings?.autoEnable === true);
            if (auto !== !!button.enabled) {
                try { this.setButtonEnabled(button, auto); } catch (e) { console.warn("[Thugware] restore", button.moduleTitle, e); }
            }
        }
        this.persistenceReady = true;
        this.syncAll();          // persist defaults for modules without a record yet
        this.startAutoSync();    // keep IDB in sync with programmatic changes too
        return saved;
    }

    /**
     * Reset Settings (one-shot button): stop every running module, put every
     * module back to its factory-default settings (AutoEnable back to its
     * default too), wipe the saved records from IndexedDB "Thugware" and write
     * the defaults again. Modules that ship enabled (AutoClearUUID) are started
     * again, exactly like on a fresh load.
     */
    async resetAll() {
        if (this._resetting) return { ok: false, busy: true };
        this._resetting = true;
        try {
        const buttons = Array.from(this.buttonContainer.querySelectorAll('.Thugware-button'));
        this.closeSettings();
        let stopped = 0;
        for (const button of buttons) {
            // Never "stop" the Reset Settings button itself (it is mid-click).
            if (button.enabled && button.moduleTitle !== "Reset Settings") {
                try { this.setButtonEnabled(button, false); stopped++; } catch (e) { /* ignore */ }
            }
        }
        for (const button of buttons) {
            button.moduleSettings = { ...(button.moduleSettingsConfig?.defaultSettings || {}) };
            button._lastSavedSig = undefined;
        }
        let cleared = false;
        try { cleared = await settingsStore.clearAll(); } catch (e) { cleared = false; }
        // Fresh-load default: AutoClearUUID is on by default (main.js starts it).
        const autoBtn = buttons.find((b) => b.moduleTitle === "AutoClearUUID");
        if (autoBtn) { try { this.setButtonEnabled(autoBtn, true); } catch (e) { /* ignore */ } }
        this.persistenceReady = true;
        this.syncAll();          // write the factory defaults back
        this.startAutoSync();
        return { ok: true, stopped, cleared };
        } finally {
            this._resetting = false;
        }
    }
}