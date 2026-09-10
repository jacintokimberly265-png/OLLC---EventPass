// Floating Ollie widget for the public landing page (index.html).
// Deliberately guest-only: no Firebase import, no auth check — this
// page has no session gate, so every message here sends userId: null.
// Signed-in users still get the richer, personalized Ollie via the
// existing bubble link on the dashboard (ollie-chatbot.html), which is
// unchanged by this file.

(function () {
    const CHATBOT_ENDPOINT = "https://ollc-eventpass.vercel.app/api/chatbot";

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

    bubble.addEventListener('click', () => {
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