// Records the meeting (all visible video tiles) to a webm file.
// Works by drawing every <video> element onto one canvas and recording the
// canvas stream, which needs no access to zoom's internal renderer.
let mediaRecorder = null;
let recordedChunks = [];
let drawTimer = null;

function pickVideos(doc) {
    return Array.from(doc.querySelectorAll("video")).filter(v => v.videoWidth > 0 && v.videoHeight > 0);
}

function startCanvasRecording(doc) {
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext("2d");

    const draw = () => {
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const current = pickVideos(doc);
        if (!current.length) return; // keep recording black until a video shows up

        const cols = Math.ceil(Math.sqrt(current.length));
        const rows = Math.ceil(current.length / cols);
        const cellW = canvas.width / cols;
        const cellH = canvas.height / rows;

        current.forEach((video, i) => {
            const cx = (i % cols) * cellW;
            const cy = Math.floor(i / cols) * cellH;
            const ratio = Math.min(cellW / video.videoWidth, cellH / video.videoHeight);
            const w = video.videoWidth * ratio;
            const h = video.videoHeight * ratio;
            try {
                ctx.drawImage(video, cx + (cellW - w) / 2, cy + (cellH - h) / 2, w, h);
            } catch (e) { /* ignore */ }
        });
    };

    drawTimer = setInterval(draw, 66); // ~15 fps
    draw();

    recordedChunks = [];
    const stream = canvas.captureStream(15);
    let mimeType = "video/webm; codecs=vp9";
    if (!MediaRecorder.isTypeSupported(mimeType)) mimeType = "video/webm";

    mediaRecorder = new MediaRecorder(stream, { mimeType });

    mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) recordedChunks.push(event.data);
    };

    mediaRecorder.onstop = () => {
        const blob = new Blob(recordedChunks, { type: "video/webm" });
        const url = URL.createObjectURL(blob);

        const a = doc.createElement("a");
        a.href = url;
        a.download = "meeting.webm";
        doc.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    };

    mediaRecorder.start();
    return true;
}

function stopCanvasRecording() {
    if (drawTimer) {
        clearInterval(drawTimer);
        drawTimer = null;
    }
    if (mediaRecorder) {
        try { mediaRecorder.stop(); } catch (e) { /* ignore */ }
        mediaRecorder = null;
    }
}

function RecordMembers () {
    let mainSDKInstance = this;
    const doc = mainSDKInstance.scope.document;

    if (mediaRecorder) {
        stopCanvasRecording();
        return;
    }

    // Legacy client: zoom exposed its own renderer canvas.
    try {
        const videoPanels = doc.getElementsByTagName("video-player");
        const legacyCanvas = videoPanels[0]?.render?.getCanvas?.();
        if (legacyCanvas && legacyCanvas.captureStream && legacyCanvas.width > 0 && legacyCanvas.height > 0) {
            recordedChunks = [];
            const stream = legacyCanvas.captureStream(30);
            mediaRecorder = new MediaRecorder(stream, { mimeType: "video/webm; codecs=vp9" });
            mediaRecorder.ondataavailable = (event) => {
                if (event.data.size > 0) recordedChunks.push(event.data);
            };
            mediaRecorder.onstop = () => {
                const blob = new Blob(recordedChunks, { type: "video/webm" });
                const url = URL.createObjectURL(blob);
                const a = doc.createElement("a");
                a.href = url;
                a.download = "meeting.webm";
                doc.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 10000);
            };
            mediaRecorder.start();
            return;
        }
    } catch (e) { /* fall through to the <video> recorder */ }

    let recOk = false;
    try { recOk = startCanvasRecording(doc); } catch (e) {
        // MediaRecorder creation failed: stop the draw timer it started so it
        // does not leak, and let the panel revert the button.
        if (drawTimer) { clearInterval(drawTimer); drawTimer = null; }
        console.warn("[Thugware] RecordMembers", e);
    }
    if (!recOk) {
        mainSDKInstance.hooks.showToast("Recording is not supported in this browser");
        return false;
    }
}

export default RecordMembers;
