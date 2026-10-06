import { auth, onAuthStateChanged } from './firebase-config.js';

const CHATBOT_ENDPOINT = "https://ollc-eventpass.vercel.app/api/chatbot";

const messagesEl = document.getElementById('ollie-messages');
const input = document.getElementById('ollie-input');
const sendBtn = document.getElementById('ollie-send');

let authReady = false;
let hasGreeted = false;

sendBtn.disabled = true;
input.disabled = true;

// Wait for Firebase to restore the session before allowing personalized chat.
onAuthStateChanged(auth, (user) => {
  if (!user) {
    window.location.href = "login.html";
    return;
  }

  authReady = true;
  input.disabled = false;
  sendBtn.disabled = false;

  if (!hasGreeted) {
    addMessage("Hi! I'm Ollie 👋 Ask me anything about events or tickets on OLLC EventPass!", 'bot');
    hasGreeted = true;
  }
});

function addMessage(text, sender) {
  const div = document.createElement('div');
  div.className = 'ollie-msg ' + sender;
  div.textContent = text;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return div;
}

async function sendMessage() {
  if (!authReady || !auth.currentUser || sendBtn.disabled) return;

  const text = input.value.trim();
  if (!text) return;

  addMessage(text, 'user');
  input.value = '';
  sendBtn.disabled = true;

  const typingEl = addMessage('Ollie is typing...', 'typing');

  try {
    // Send the Firebase ID token so the server can verify who is asking.
    // (The server ignores any userId in the body.)
    const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : null;
    const res = await fetch(CHATBOT_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(idToken ? { 'Authorization': 'Bearer ' + idToken } : {})
      },
      body: JSON.stringify({ message: text })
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