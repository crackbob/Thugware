import utils from "../utils";

function RemovePopup () {
    let mainSDKInstance = this;
    Object.values(mainSDKInstance.scope.document.getElementsByClassName("ReactModalPortal")).at(-1).remove();
    return false;
}

export default RemovePopup;