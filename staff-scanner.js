import { auth, db, onAuthStateChanged, signOut, doc, getDoc } from "./firebase-config.js";

const SCAN_ENDPOINT = "https://ollc-eventpass.vercel.app/api/scan-ticket";
const SCAN_COOLDOWN_MS = 4000; // how long the receipt stays up / camera stays paused after a scan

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

        // Require the 6-digit code for THIS sign-in session (see admin-guard.js).
        const claims = (await user.getIdTokenResult()).claims;
        if (claims.otpAuthTime == null || claims.otpAuthTime !== claims.auth_time) {
            window.location.href = "verify-otp.html";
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
// Scan result / receipt UI
//
// A scan now goes through three states:
//   1. "Verifying…"      — brief, while the request is in flight
//   2. Receipt shown      — success / already-scanned / error, with a
//                            visible countdown, and the camera is paused
//                            so it can't immediately re-trigger on the
//                            same ticket still sitting in frame
//   3. Cooldown ends      — receipt clears, camera resumes, ready to scan
//
// Tapping "Scan Next Ticket" (or the countdown reaching 0) ends the
// cooldown early/on schedule either way.
// ---------------------------------------------------------------
const resultBox   = document.getElementById("result");
const nextScanBtn = document.getElementById("nextScanBtn");

let isProcessing   = false; // true from the moment a code is decoded until the cooldown ends
let isCameraActive = false; // true once the live camera feed is actually running
let cooldownTimer  = null;
let cooldownEndsAt = 0;
let html5QrCode = null;

function escapeHtml(str) {
    return String(str ?? "").replace(/[&<>"']/g, (c) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
}

// The QR payload is "ticketCode|eventId|hmacSignature" — pull just the
// ticket code out for display, even if the payload turns out malformed.
function extractTicketCode(rawPayload) {
    const ticketCode = String(rawPayload || "").split("|")[0].trim();
    return ticketCode || "—";
}

function showVerifying() {
    resultBox.className = "verifying";
    resultBox.innerHTML = `<div class="scan-receipt__title">Verifying ticket…</div>`;
    nextScanBtn.style.display = "none";
}

// kind: "success" | "warning" | "error"
function renderReceipt(kind, icon, title, lines) {
    resultBox.className = kind;
    resultBox.innerHTML = `
        <div class="scan-receipt__icon">${icon}</div>
        <div class="scan-receipt__title">${escapeHtml(title)}</div>
        ${lines.filter(Boolean).map((l) => `<div class="scan-receipt__line">${escapeHtml(l)}</div>`).join("")}
        <div class="scan-receipt__countdown">Next scan in <span id="cooldownSeconds">${Math.ceil(SCAN_COOLDOWN_MS / 1000)}</span>s</div>
    `;
    nextScanBtn.style.display = "block";
}

function clearReceipt() {
    resultBox.className = "";
    resultBox.innerHTML = "";
    nextScanBtn.style.display = "none";
}

function startCooldown() {
    if (cooldownTimer) clearInterval(cooldownTimer);
    cooldownEndsAt = Date.now() + SCAN_COOLDOWN_MS;

    cooldownTimer = setInterval(() => {
        const remainingMs = cooldownEndsAt - Date.now();
        const countdownEl = document.getElementById("cooldownSeconds");
        if (countdownEl) countdownEl.textContent = Math.max(0, Math.ceil(remainingMs / 1000));

        if (remainingMs <= 0) endCooldown();
    }, 250);
}

function endCooldown() {
    if (cooldownTimer) {
        clearInterval(cooldownTimer);
        cooldownTimer = null;
    }
    clearReceipt();
    isProcessing = false;

    if (isCameraActive && html5QrCode) {
        try { html5QrCode.resume(); } catch (err) { /* not paused / already stopped */ }
    }
}

nextScanBtn.addEventListener("click", endCooldown);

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
    // Blocks re-entry both while the request is in flight AND for the
    // whole cooldown/receipt window — not just a fixed 2s guess — so the
    // same ticket sitting in frame can't re-trigger a fresh scan.
    if (isProcessing) return;
    isProcessing = true;

    if (cooldownTimer) { clearInterval(cooldownTimer); cooldownTimer = null; }

    // Freeze the camera on the frame that matched, so staff can see what
    // was scanned and it can't immediately re-decode the same code.
    if (isCameraActive && html5QrCode) {
        try { html5QrCode.pause(true); } catch (err) { /* already paused/stopped */ }
    }

    showVerifying();

    const ticketCode = extractTicketCode(decodedText);

    processScan(decodedText.trim())
        .then((data) => {
            const scannedAtNow = new Date().toLocaleTimeString();

            if (data.status === "success") {
                // scan-ticket.js returns status:"success" for THREE distinct
                // outcomes on a tracked event (admit / leave / return) — all
                // used to render as the same green "Admitted" receipt, which
                // let a student LEAVING flash the identical "✅ Admitted"
                // staff see for someone walking in. Branch on the server's
                // message text (it's sent specifically to be matched on,
                // same pattern as the "Ticket already scanned" check below)
                // so leaving/returning get their own distinct look.
                if (data.message === "Time out recorded") {
                    renderReceipt("warning", "🚪", "Checked Out", [
                        data.attendee_name,
                        data.event_name,
                        data.venue,
                        `Ticket ${ticketCode}`,
                        `Left at ${scannedAtNow}`,
                    ]);
                } else if (data.message === "Welcome back — time in recorded") {
                    renderReceipt("success", "🔄", "Welcome Back", [
                        data.attendee_name,
                        data.event_name,
                        data.venue,
                        `Ticket ${ticketCode}`,
                        `Re-entered at ${scannedAtNow}`,
                    ]);
                } else {
                    renderReceipt("success", "✅", "Admitted", [
                        data.attendee_name,
                        data.event_name,
                        data.venue,
                        `Ticket ${ticketCode}`,
                        `Scanned at ${scannedAtNow}`,
                    ]);
                }
            } else if (data.message === "Ticket already scanned") {
                // Full receipt here too — name/event/venue, same shape as a
                // fresh admission — not just the bare ticket code, so staff
                // can tell at a glance WHO this ticket belongs to and
                // whether the person at the door matches it.
                const scannedAtLabel = data.scanned_at ? new Date(data.scanned_at).toLocaleString() : "an earlier time";
                renderReceipt("warning", "⚠️", "Ticket Already Scanned", [
                    data.attendee_name,
                    data.event_name,
                    data.venue,
                    `Ticket ${ticketCode}`,
                    `Previously scanned: ${scannedAtLabel}`,
                ]);
            } else {
                renderReceipt("error", "❌", data.message || "Scan failed", [
                    `Ticket ${ticketCode}`,
                ]);
            }

            startCooldown();
        })
        .catch(() => {
            renderReceipt("error", "❌", "Network error, try again", [`Ticket ${ticketCode}`]);
            startCooldown();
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
    ).then(() => {
        isCameraActive = true;
    }).catch((err) => {
        isCameraActive = false;
        readerEl.style.display = "none";
        stopBtn.style.display = "none";
        startScreen.style.display = "flex";
        renderReceipt("error", "❌", "Could not start camera", [String(err)]);
    });
});

function resetScanState() {
    if (cooldownTimer) { clearInterval(cooldownTimer); cooldownTimer = null; }
    clearReceipt();
    isProcessing = false;
}

stopBtn.addEventListener("click", () => {
    if (!html5QrCode) return;

    html5QrCode.stop().then(() => {
        html5QrCode.clear();
        isCameraActive = false;
        readerEl.style.display = "none";
        stopBtn.style.display = "none";
        startScreen.style.display = "flex";
        resetScanState();
    }).catch(() => {
        isCameraActive = false;
        readerEl.style.display = "none";
        stopBtn.style.display = "none";
        startScreen.style.display = "flex";
        resetScanState();
    });
});

// ---- Scan from an image file (fallback when camera isn't available) ----
scanFileLink.addEventListener("click", () => {
    if (isProcessing) return; // don't let a second file interrupt an active receipt/cooldown
    fileInput.click();
});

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