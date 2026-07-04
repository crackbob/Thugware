let spoofing = false;
let _hardwareConcurrency = navigator.hardwareConcurrency;

function SpoofHardware () {
    spoofing = !spoofing;

    if (spoofing) {
        Object.defineProperty(navigator, 'hardwareConcurrency', {
            get: function () {
                return 12;
            },
            configurable: true
        });
    } else {
        Object.defineProperty(navigator, 'hardwareConcurrency', {
            get: function () {
                return _hardwareConcurrency;
            },
            configurable: true
        });
    }
}

export default SpoofHardware;
