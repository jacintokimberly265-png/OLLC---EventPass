// Floating Ollie widget for the public landing page (index.html).
// Deliberately guest-only: no Firebase import, no auth check — this
// page has no session gate, so every message here sends userId: null.
// Signed-in users still get the richer, personalized Ollie via the
// existing bubble link on the dashboard (ollie-chatbot.html), which is
// unchanged by this file.

(function () {
    const CHATBOT_ENDPOINT = "https://ollc-eventpass.vercel.app/api/chatbot";

    const widget = document.getElementById('ollie-widget');
    const bubble = document.getElementById('ollie-widget-bubble');
    const panel = document.getElementById('ollie-widget-panel');
    const closeBtn = document.getElementById('ollie-widget-close');
    const messagesEl = document.getElementById('ollie-widget-messages');
    const input = document.getElementById('ollie-widget-input');
    const sendBtn = document.getElementById('ollie-widget-send');

    let hasGreeted = false;
    let hasOpened = false;

    function addMessage(text, sender) {
        const div = document.createElement('div');
        div.className = 'ollie-widget__msg ' + sender;
        div.textContent = text;
        messagesEl.appendChild(div);
        messagesEl.scrollTop = messagesEl.scrollHeight;
        return div;
    }

    // ---- Draggable bubble ----
    // Lets the user drag the floating bubble anywhere on screen — mainly
    // so it can be moved clear of the mobile bottom tab bar
    // (bottom-nav.js / .bottom-nav), which it otherwise overlaps on
    // small screens since both are fixed near the bottom-right corner.
    // Position is remembered across reloads via localStorage.
    const DRAG_POSITION_KEY = 'ollc_ollieWidgetPos';
    const DRAG_THRESHOLD = 6; // px of movement before a press counts as a drag, not a tap
    const EDGE_MARGIN = 8;    // keep this much space from the viewport edge

    let dragging = false;
    let moved = false;
    let startX = 0, startY = 0;
    let startLeft = 0, startTop = 0;

    function clampValue(value, min, max) {
        return Math.min(Math.max(value, min), max);
    }

    // Moves the widget to an explicit left/top pixel position, clamped
    // to stay fully on-screen, and switches it off the default
    // right/bottom CSS anchoring so the new position sticks.
    function applyPosition(left, top) {
        const rect = widget.getBoundingClientRect();
        const width = rect.width || 56;
        const height = rect.height || 56;

        const maxLeft = Math.max(EDGE_MARGIN, window.innerWidth - width - EDGE_MARGIN);
        const maxTop = Math.max(EDGE_MARGIN, window.innerHeight - height - EDGE_MARGIN);
        const clampedLeft = clampValue(left, EDGE_MARGIN, maxLeft);
        const clampedTop = clampValue(top, EDGE_MARGIN, maxTop);

        widget.style.left = `${clampedLeft}px`;
        widget.style.top = `${clampedTop}px`;
        widget.style.right = 'auto';
        widget.style.bottom = 'auto';

        return { left: clampedLeft, top: clampedTop };
    }

    function savePosition(left, top) {
        try {
            localStorage.setItem(DRAG_POSITION_KEY, JSON.stringify({ left, top }));
        } catch (_) {
            /* storage unavailable (e.g. private mode) — position just won't persist */
        }
    }

    function restorePosition() {
        try {
            const saved = JSON.parse(localStorage.getItem(DRAG_POSITION_KEY) || 'null');
            if (saved && typeof saved.left === 'number' && typeof saved.top === 'number') {
                applyPosition(saved.left, saved.top);
            }
        } catch (_) {
            /* corrupted/unavailable — keep the default CSS position */
        }
    }

    restorePosition();

    // Re-clamp on resize/orientation change (e.g. rotating a phone) so a
    // remembered position from a wider viewport never leaves the bubble
    // stranded partly off-screen. Only applies once the user has actually
    // dragged it — before that it still follows the default CSS position.
    window.addEventListener('resize', () => {
        if (!widget.style.left) return;
        const rect = widget.getBoundingClientRect();
        applyPosition(rect.left, rect.top);
    });

    function onPointerDown(e) {
        if (e.button !== undefined && e.button !== 0) return; // primary button/touch only

        dragging = true;
        moved = false;

        const rect = widget.getBoundingClientRect();
        startX = e.clientX;
        startY = e.clientY;
        startLeft = rect.left;
        startTop = rect.top;

        if (bubble.setPointerCapture) {
            try { bubble.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        }
    }

    function onPointerMove(e) {
        if (!dragging) return;

        const dx = e.clientX - startX;
        const dy = e.clientY - startY;

        if (!moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) {
            moved = true;
        }
        if (!moved) return;

        applyPosition(startLeft + dx, startTop + dy);
    }

    function onPointerUp(e) {
        if (!dragging) return;
        dragging = false;

        if (moved) {
            const rect = widget.getBoundingClientRect();
            const { left, top } = applyPosition(rect.left, rect.top);
            savePosition(left, top);
        }

        if (bubble.releasePointerCapture) {
            try { bubble.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        }
    }

    bubble.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);

    function openPanel() {
        panel.hidden = false;
        if (!hasGreeted) {
            addMessage("Hi! I'm Ollie 👋 Ask me about events, tickets, or how to sign up!", 'bot');
            hasGreeted = true;
        }
        if (!hasOpened) {
            hasOpened = true;
            input.focus();
        }
    }

    function closePanel() {
        panel.hidden = true;
    }

    bubble.addEventListener('click', (e) => {
        // A drag that actually moved the bubble still fires a click on
        // release — swallow that one so dragging never also toggles
        // the chat panel open/closed.
        if (moved) {
            e.preventDefault();
            moved = false;
            return;
        }
        if (panel.hidden) openPanel();
        else closePanel();
    });
    closeBtn.addEventListener('click', closePanel);

    async function sendMessage() {
        const text = input.value.trim();
        if (!text) return;

        addMessage(text, 'user');
        input.value = '';
        sendBtn.disabled = true;

        const typingEl = addMessage('Ollie is typing...', 'typing');

        try {
            const res = await fetch(CHATBOT_ENDPOINT, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    message: text,
                    userId: null // guest — landing page has no auth session
                })
            });
            const data = await res.json();

            typingEl.remove();

            if (data.status === 'success') {
                addMessage(data.reply, 'bot');
            } else {
                addMessage(data.message || "Sorry, something went wrong.", 'bot');
            }
        } catch (err) {
            typingEl.remove();
            addMessage("Network error — please try again.", 'bot');
        } finally {
            sendBtn.disabled = false;
        }
    }

    sendBtn.addEventListener('click', sendMessage);
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') sendMessage();
    });
})();