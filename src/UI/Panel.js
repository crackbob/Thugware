import styles from "./style.css";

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
                    });
                } else if (field.type === 'textarea') {
                    input = document.createElement('textarea');
                    input.rows = 2;
                    input.placeholder = field.placeholder || '';
                    input.value = button.moduleSettings?.[field.name] ?? field.default ?? '';
                    input.addEventListener('input', () => {
                        button.moduleSettings = button.moduleSettings || {};
                        button.moduleSettings[field.name] = input.value;
                    });
                } else {
                    input = document.createElement('input');
                    input.type = field.type || 'text';
                    input.placeholder = field.placeholder || '';
                    input.value = button.moduleSettings?.[field.name] ?? field.default ?? '';
                    input.addEventListener('input', () => {
                        button.moduleSettings = button.moduleSettings || {};
                        button.moduleSettings[field.name] = input.value;
                    });
                }

                input.className = 'Thugware-settings-input';
                controlWrap.appendChild(input);
                row.appendChild(controlWrap);
                drawer.appendChild(row);
            });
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
        button.moduleSettings = { ...(settingsConfig.defaultSettings || {}) };
        button.moduleSettingsConfig = settingsConfig;
        button.hasSettings = !!settingsConfig?.fields?.length;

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

        button.addEventListener("click", function (event) {
            if (event?.button !== undefined && event.button !== 0) {
                return;
            }

            const previousState = button.enabled;
            button.enabled = !button.enabled;
            updateStyle();

            const shouldStayEnabled = callback(button);
            if (shouldStayEnabled === false) {
                button.enabled = previousState;
                updateStyle();
            }
        });

        this.buttonContainer.appendChild(button);
        updateSettingsToggle();
    }
}