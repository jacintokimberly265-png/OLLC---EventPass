import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import { initTopbarNotifications } from "./topbar-notifications.js";
import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import {
  auth,
  db,
  collection,
  doc,
  addDoc,
  updateDoc,
  onSnapshot,
  query,
  orderBy,
  serverTimestamp,
} from "./firebase-config.js";

protectAdminPage(() => {
  initSeasonCapacityWidget();
  initInbox();
  initTopbarNotifications();
});

let activeThreadId = null;
let unsubscribeThread = null;

function initInbox() {
  const threadList = document.getElementById("threadList");
  const conversationPanel = document.getElementById("conversationPanel");

  const threadsQuery = query(collection(db, "messages"), orderBy("lastMessageAt", "desc"));

  onSnapshot(threadsQuery, (snapshot) => {
    const threads = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderThreadList(threads, threadList);
  });
}

function renderThreadList(threads, container) {
  if (threads.length === 0) {
    container.innerHTML = `<p class="empty-row">No messages yet.</p>`;
    return;
  }

  container.innerHTML = threads.map((t) => `
    <div class="inbox-row ${t.id === activeThreadId ? "inbox-row--active" : ""}" data-id="${t.id}">
      <div class="inbox-row__top">
        <span class="inbox-row__name">${escapeHtml(t.name)}</span>
        <span class="badge ${t.status === "open" ? "voided" : t.status === "replied" ? "valid" : "used"}">
          <span class="dot"></span>${t.status}
        </span>
      </div>
      <div class="inbox-row__subject">${escapeHtml(t.subject)}</div>
      <div class="inbox-row__email">${escapeHtml(t.email)}</div>
    </div>
  `).join("");

  container.querySelectorAll(".inbox-row").forEach((row) => {
    row.addEventListener("click", () => openThread(row.dataset.id, threads));
  });
}

function openThread(threadId, threads) {
  activeThreadId = threadId;
  const thread = threads.find((t) => t.id === threadId);
  if (!thread) return;

  // Re-render list so the active row highlights
  document.querySelectorAll(".inbox-row").forEach((r) => {
    r.classList.toggle("inbox-row--active", r.dataset.id === threadId);
  });

  const panel = document.getElementById("conversationPanel");
  panel.innerHTML = `
    <div class="conversation__header">
      <h3>${escapeHtml(thread.subject)}</h3>
      <p>${escapeHtml(thread.name)} &lt;${escapeHtml(thread.email)}&gt;</p>
    </div>
    <div class="conversation__messages" id="conversationMessages"></div>
    <form class="conversation__reply" id="replyForm">
      <textarea id="replyBody" placeholder="Type your reply — this will be emailed to ${escapeHtml(thread.email)}" required></textarea>
      <button type="submit" class="primary-btn">Send Reply</button>
    </form>
  `;

  if (unsubscribeThread) unsubscribeThread();

  const messagesQuery = query(
    collection(db, "messages", threadId, "thread"),
    orderBy("timestamp", "asc")
  );

  unsubscribeThread = onSnapshot(messagesQuery, (snapshot) => {
    const messagesEl = document.getElementById("conversationMessages");
    if (!messagesEl) return;
    messagesEl.innerHTML = snapshot.docs.map((d) => {
      const m = d.data();
      return `
        <div class="conversation__bubble conversation__bubble--${m.from}">
          <p>${escapeHtml(m.body).replace(/\n/g, "<br>")}</p>
        </div>`;
    }).join("");
    messagesEl.scrollTop = messagesEl.scrollHeight;
  });

  document.getElementById("replyForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const bodyEl = document.getElementById("replyBody");
    const submitBtn = e.target.querySelector("button[type=submit]");
    const body = bodyEl.value.trim();
    if (!body) return;

    submitBtn.disabled = true;
    submitBtn.textContent = "Sending...";

    try {
      // 1. Save the reply so it shows up in the conversation immediately
      await addDoc(collection(db, "messages", threadId, "thread"), {
        from: "admin",
        body,
        timestamp: serverTimestamp(),
      });

      // 2. Actually send the email via the Vercel function + your Gmail App Password
      const idToken = await auth.currentUser.getIdToken();
      const response = await fetch("/api/send-reply", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          to: thread.email,
          subject: thread.subject,
          body,
        }),
      });

      if (!response.ok) {
        throw new Error("Email send failed");
      }

      // 3. Mark the thread as replied
      await updateDoc(doc(db, "messages", threadId), {
        status: "replied",
        lastMessageAt: serverTimestamp(),
      });

      bodyEl.value = "";
    } catch (error) {
      console.error("Failed to send reply:", error);
      alert("Reply was saved, but the email failed to send. Check your Vercel function logs.");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Send Reply";
    }
  });
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str || "";
  return div.innerHTML;
}