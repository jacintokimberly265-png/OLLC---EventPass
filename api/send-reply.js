// api/send-reply.js
// Vercel serverless function. Called from admin-inbox.js after a reply is
// saved to Firestore. Verifies the caller is a signed-in admin before
// sending, then emails via Gmail SMTP using your existing App Password:
//   GMAIL_USER = ollceventpass@gmail.com
//   GMAIL_APP_PASSWORD = your16charapppassword

const nodemailer = require("nodemailer");
const admin = require("./_lib/firebaseAdmin");

const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: process.env.GMAIL_USER,
    pass: process.env.GMAIL_APP_PASSWORD,
  },
});

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  // --- 1. Verify the caller is signed in ---
  const authHeader = req.headers.authorization || "";
  const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;

  if (!idToken) {
    return res.status(401).json({ error: "Missing auth token" });
  }

  let decodedToken;
  try {
    decodedToken = await admin.auth().verifyIdToken(idToken);
  } catch (error) {
    console.error("Invalid ID token:", error);
    return res.status(401).json({ error: "Invalid auth token" });
  }

  // --- 2. Verify the caller is actually an admin ---
  const userDoc = await admin.firestore().collection("users").doc(decodedToken.uid).get();
  if (!userDoc.exists || userDoc.data().role !== "admin") {
    return res.status(403).json({ error: "Admin access required" });
  }

  // --- 3. Send the email ---
  const { to, subject, body } = req.body || {};

  if (!to || !subject || !body) {
    return res.status(400).json({ error: "Missing to, subject, or body" });
  }

  try {
    await transporter.sendMail({
      from: `OLLC EventPass Support <${process.env.GMAIL_USER}>`,
      to,
      subject: `Re: ${subject}`,
      text: body,
      html: `<p>${body.replace(/\n/g, "<br>")}</p>
             <hr>
             <p style="color:#888;font-size:12px;">
               This is a reply to your OLLC EventPass support request.
               Please visit the Support page on our site to continue the conversation
               rather than replying directly to this email.
             </p>`,
    });

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error("Failed to send reply email:", error);
    return res.status(500).json({ error: "Failed to send email" });
  }
};