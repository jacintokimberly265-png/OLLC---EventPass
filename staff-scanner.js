import { auth, db, onAuthStateChanged, signOut, doc, getDoc } from "./firebase-config.js";

const SCAN_ENDPOINT = "https://ollc-eventpass.vercel.app/api/scan-ticket";

const authGate    = document.getElementById("authGate");
const scannerPage = document.getElementById("scannerPage");
const staffNameLabel = document.getElementById("staffNameLabel");

let currentUser = null;

// ---- Auth + role check ----
onAuthStateChanged(auth, async (user) => {
    if (!user) {
        window.location.href = "login.html";
        return;
    }

    try {
        const userSnap = await getDoc(doc(db, "users", user.uid));

        if (!userSnap.exists() || userSnap.data().role !== "staff") {
            // Not staff — send them away, same as the old PHP redirect
            window.location.href = "login.html";
            return;
        }

        const userData = userSnap.data();
        currentUser = { uid: user.uid, ...userData };

        staffNameLabel.textContent = userData.name || userData.email || user.email;
        authGate.style.display = "none";
        scannerPage.style.display = "flex";

        detectCameras();
    } catch (err) {
        authGate.textContent = "Could not verify staff access. Please log in again.";
        console.error(err);
    }
});

document.getElementById("logoutBtn").addEventListener("click", () => {
    signOut(auth).then(() => {
        window.location.href = "login.html";
    });
});

// ---------------------------------------------------------------
// Scan result UI
// ---------------------------------------------------------------
const resultBox = document.getElementById("result");
let isProcessing = false;
let clearTimer = null;
let html5QrCode = null;

function showResult(success, message, sub) {
    if (clearTimer) clearTimeout(clearTimer);

    resultBox.className = success ? "success" : "error";
    resultBox.innerHTML = `${message}${sub ? `<div class="sub">${sub}</div>` : ""}`;

    clearTimer = setTimeout(() => {
        resultBox.className = "";
        resultBox.innerHTML = "";
    }, 3000);
}

// ---------------------------------------------------------------
// Ticket validation — POSTs to the Vercel serverless function, which
// verifies the HMAC-signed QR payload and does the Firestore transaction
// server-side. The Firebase ID token authenticates the staff member.
// ---------------------------------------------------------------
async function processScan(rawPayload) {
    try {
        const idToken = await auth.currentUser.getIdToken();

        const res = await fetch(SCAN_ENDPOINT, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": "Bearer " + idToken,
            },
            body: JSON.stringify({ qr_data: rawPayload }),
        });

        return await res.json();
    } catch (err) {
        console.error(err);
        return { status: "error", message: "Network error, try again" };
    }
}

function onScanSuccess(decodedText) {
    if (isProcessing) return;
    isProcessing = true;

    if (clearTimer) clearTimeout(clearTimer);
    resultBox.className = "";
    resultBox.innerHTML = "";

    processScan(decodedText.trim())
        .then((data) => {
            if (data.status === "success") {
                showResult(true, "✅ Admitted: " + data.attendee_name, data.event_name || "");
            } else {
                const scannedAtLabel = data.scanned_at ? new Date(data.scanned_at).toLocaleString() : null;
                showResult(false, "❌ " + data.message, scannedAtLabel ? "Previously scanned at: " + scannedAtLabel : "");
            }
            setTimeout(() => { isProcessing = false; }, 2000);
        })
        .catch(() => {
            showResult(false, "❌ Network error, try again");
            isProcessing = false;
        });
}

// ---------------------------------------------------------------
// Camera handling (unchanged)
// ---------------------------------------------------------------
const VIRTUAL_CAM_KEYWORDS = [
    "virtual", "obs", "snap camera", "manycam", "iriun",
    "droidcam", "epoccam", "xsplit", "ndi", "e2esoft", "camo",
];

function isVirtualCamera(cam) {
    const label = (cam.label || "").toLowerCase();
    return VIRTUAL_CAM_KEYWORDS.some((kw) => label.includes(kw));
}

const startScreen      = document.getElementById("startScreen");
const permissionError  = document.getElementById("permissionError");
const requestPermBtn   = document.getElementById("requestPermBtn");
const cameraSelectWrap = document.getElementById("cameraSelectWrap");
const cameraCountLabel = document.getElementById("cameraCountLabel");
const cameraPicker     = document.getElementById("cameraPicker");
const startBtn         = document.getElementById("startBtn");
const stopBtn          = document.getElementById("stopBtn");
const scanFileLink     = document.getElementById("scanFileLink");
const fileDropInfo     = document.getElementById("fileDropInfo");
const fileInput        = document.getElementById("fileInput");
const readerEl         = document.getElementById("reader");

function isSecureContextOk() {
    return window.isSecureContext === true;
}

function showPermissionError(message) {
    cameraSelectWrap.style.display = "none";
    permissionError.style.display = "block";
    requestPermBtn.style.display = "block";
    permissionError.textContent = message;
}

function populateCameraList(cameras) {
    cameraPicker.innerHTML = "";
    cameras.forEach((cam) => {
        const opt = document.createElement("option");
        opt.value = cam.id;
        opt.textContent = cam.label || `Camera ${cam.id}`;
        cameraPicker.appendChild(opt);
    });
    cameraCountLabel.textContent = `Select Camera (${cameras.length})`;
    permissionError.style.display = "none";
    requestPermBtn.style.display = "none";
    cameraSelectWrap.style.display = "flex";
    cameraSelectWrap.style.flexDirection = "column";
    cameraSelectWrap.style.gap = "10px";
}

function detectCameras() {
    if (!isSecureContextOk()) {
        showPermissionError('Camera access is only supported in a secure context (https or localhost). Open this page over HTTPS or via "localhost" to use the camera, or use "Scan an Image File" below.');
        return;
    }

    // Html5Qrcode is loaded as a plain global script (not a module) in the
    // page — see the <script> tag before this file. That load order still
    // matters: this file must be loaded after it.
    Html5Qrcode.getCameras().then((allCameras) => {
        const cameras = allCameras.filter((cam) => !isVirtualCamera(cam));

        if (!cameras || cameras.length === 0) {
            showPermissionError('No physical camera found — only a virtual camera was detected. Connect a real webcam, or use "Scan an Image File" below.');
            return;
        }

        populateCameraList(cameras);
    }).catch(() => {
        showPermissionError('Camera permission denied or unavailable. Click below to allow access, or use "Scan an Image File".');
    });
}

requestPermBtn.addEventListener("click", detectCameras);

startBtn.addEventListener("click", () => {
    const cameraId = cameraPicker.value;
    if (!cameraId) return;

    startScreen.style.display = "none";
    readerEl.style.display = "block";
    stopBtn.style.display = "block";

    if (!html5QrCode) html5QrCode = new Html5Qrcode("reader");

    html5QrCode.start(
        cameraId,
        { fps: 10, qrbox: 250 },
        onScanSuccess
    ).catch((err) => {
        readerEl.style.display = "none";
        stopBtn.style.display = "none";
        startScreen.style.display = "flex";
        showResult(false, "❌ Could not start camera", String(err));
    });
});

stopBtn.addEventListener("click", () => {
    if (!html5QrCode) return;

    html5QrCode.stop().then(() => {
        html5QrCode.clear();
        readerEl.style.display = "none";
        stopBtn.style.display = "none";
        startScreen.style.display = "flex";
    }).catch(() => {
        readerEl.style.display = "none";
        stopBtn.style.display = "none";
        startScreen.style.display = "flex";
    });
});

// ---- Scan from an image file (fallback when camera isn't available) ----
scanFileLink.addEventListener("click", () => fileInput.click());

fileInput.addEventListener("change", () => {
    const file = fileInput.files[0];
    if (!file) return;

    fileDropInfo.style.display = "block";
    fileDropInfo.textContent = "Reading " + file.name + " ...";

    if (!html5QrCode) html5QrCode = new Html5Qrcode("reader");

    html5QrCode.scanFile(file, true)
        .then((decodedText) => {
            fileDropInfo.textContent = "Choose Another — " + file.name;
            onScanSuccess(decodedText);
        })
        .catch(() => {
            fileDropInfo.textContent = "Could not read a QR code from that image.";
        });
});

// Camera detection kicks off after the auth/role check succeeds
// (see onAuthStateChanged above), not immediately on page load.