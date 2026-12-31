// Hides zoom's toast / notification banners.
let hiding = false;

function HideNotifications () {
    hiding = !hiding;

    const scopedNotification = this.scope.document.getElementById("notificationManager");
    const topNotification = top.document.getElementById("notificationManager");

    const value = hiding ? "0" : "1";
    if (scopedNotification) scopedNotification.style.opacity = value;
    if (topNotification) topNotification.style.opacity = value;
}

export default HideNotifications;
