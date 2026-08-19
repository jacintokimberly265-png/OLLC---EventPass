// support-form.js — for support.html
import { auth, db, collection, addDoc, serverTimestamp } from "./firebase-config.js";

const form = document.getElementById("supportForm");
const statusEl = document.getElementById("supportFormStatus");

form.addEventListener("submit", async (e) => {
  e.preventDefault();

  const name = document.getElementById("supportName").value.trim();
  const email = document.getElementById("supportEmail").value.trim();
  const subject = document.getElementById("supportSubject").value.trim();
  const body = document.getElementById("supportMessage").value.trim();

  if (!name || !email || !subject || !body) {
    statusEl.textContent = "Please fill in every field.";
    statusEl.className = "otp__message otp__message--error";
    statusEl.style.display = "block";
    return;
  }

  try {
    // Create the parent thread
    const threadRef = await addDoc(collection(db, "messages"), {
      name,
      email,
      subject,
      status: "open",
      createdAt: serverTimestamp(),
      lastMessageAt: serverTimestamp(),
      // If they're logged in, tag the thread with their uid so the admin
      // inbox can link back to the account — but the form still works
      // fine for a logged-out visitor.
      userId: auth.currentUser ? auth.currentUser.uid : null,
    });

    // Add the first message into the thread subcollection
    await addDoc(collection(db, "messages", threadRef.id, "thread"), {
      from: "user",
      body,
      timestamp: serverTimestamp(),
    });

    statusEl.textContent = "Message sent! We'll get back to you by email soon.";
    statusEl.className = "otp__message otp__message--success";
    statusEl.style.display = "block";
    form.reset();
  } catch (error) {
    console.error("Failed to send support message:", error);
    statusEl.textContent = "Something went wrong. Please try again.";
    statusEl.className = "otp__message otp__message--error";
    statusEl.style.display = "block";
  }
});