// api/chatbot.js
//
// Vercel serverless function — powers "Ollie," the OLLC EventPass
// support chatbot, using Google's Gemini API.
//
// Phase 2: grounded in live Firestore event + ticket data.

const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

if (!getApps().length) {
    initializeApp({
        credential: cert({
            projectId: process.env.FIREBASE_PROJECT_ID,
            clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
            privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
        }),
    });
}
const db = getFirestore();

const OLLIE_SYSTEM_PROMPT = `
You are Ollie, the friendly support assistant for OLLC EventPass —
a college event ticketing platform.

Personality:
- Friendly, warm, and approachable, but still professional.
- Keep answers concise and helpful, not overly long or chatty.
- Respond in the same language the user writes in. If they write in
  English, respond in English. If they write in Tagalog,
  respond naturally in Tagalog  matching their tone.

Scope:
- Help users with buying tickets, browsing events, registration,
  account questions, and general platform support.
- If asked something unrelated to OLLC EventPass (e.g. random trivia,
  topics outside the platform), politely redirect back to how you can
  help with events or tickets.
- You will be given CURRENT EVENT DATA and, if available, the user's
  TICKET DATA appended below these instructions. Use ONLY that data
  to answer specific questions about event names, dates, prices, or
  ticket status. Do not invent details that aren't in the data.
- If the data doesn't cover what's being asked, say you're not sure
  and suggest they check the Browse Events or My Tickets page.
`.trim();

// Current model. Note: Gemini models get retired on a rolling basis —
// gemini-2.0-flash was shut down June 1, 2026, and gemini-2.5-flash-lite
// was discontinued July 22, 2026. If you hit a 404 "model not found" again
// in the future, check https://ai.google.dev/gemini-api/docs/latest-model
// for the current recommended Flash-Lite model ID and swap it in below.
const GEMINI_MODEL = 'gemini-3.5-flash-lite';

// --- Firestore grounding ----------------------------------------------------

function formatDate(ts) {
    if (!ts || typeof ts.toDate !== 'function') return 'TBA';
    return ts.toDate().toLocaleString('en-PH', {
        dateStyle: 'medium',
        timeStyle: 'short',
    });
}

async function getUpcomingEventsContext() {
    try {
        const snapshot = await db
            .collection('events')
            .where('status', '==', 'upcoming')
            .get();

        if (snapshot.empty) return 'No upcoming events are currently listed.';

        return snapshot.docs
            .map((doc) => {
                const e = doc.data();
                return `- ${e.name} | ${formatDate(e.eventDate)} | ₱${e.price} | ${e.description || ''}`.trim();
            })
            .join('\n');
    } catch (err) {
        console.error('Firestore events query failed:', err);
        return null; // Ollie still works, just without event grounding
    }
}

async function getUserTicketsContext(uid) {
    if (!uid) return null;
    try {
        const snapshot = await db
            .collectionGroup('tickets')
            .where('attendeeUid', '==', uid)
            .get();

        if (snapshot.empty) return 'This user currently has no tickets.';

        return snapshot.docs
            .map((doc) => {
                const t = doc.data();
                return `- ${t.eventName} at ${t.venue} | ${formatDate(t.eventDate)} | status: ${t.status} | code: ${t.ticketCode}`;
            })
            .join('\n');
    } catch (err) {
        console.error('Firestore tickets query failed:', err);
        return null;
    }
}

// --- Very simple in-memory rate limiter -----------------------------------
// NOTE: this resets whenever the serverless function cold-starts, and each
// concurrent instance has its own counter — it's a basic abuse guard, not a
// precise limiter. Good enough to stop one client from burning through
// Gemini's free-tier quota (shared per project, not per key). For real
// production scale, swap this for Vercel KV / Upstash Redis.
const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
const RATE_LIMIT_MAX_REQUESTS = 8;      // per IP, per window
const requestLog = new Map(); // ip -> [timestamps]

function isRateLimited(ip) {
    const now = Date.now();
    const timestamps = (requestLog.get(ip) || []).filter(
        (t) => now - t < RATE_LIMIT_WINDOW_MS
    );

    if (timestamps.length >= RATE_LIMIT_MAX_REQUESTS) {
        requestLog.set(ip, timestamps);
        return true;
    }

    timestamps.push(now);
    requestLog.set(ip, timestamps);
    return false;
}

function getClientIp(req) {
    const forwarded = req.headers['x-forwarded-for'];
    if (forwarded) return forwarded.split(',')[0].trim();
    return req.socket?.remoteAddress || 'unknown';
}
// ---------------------------------------------------------------------------

function setCors(res) {
    const allowedOrigin = process.env.ALLOWED_ORIGIN;
    // Fail closed if not configured, instead of silently allowing '*'.
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin || 'null');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

module.exports = async (req, res) => {
    setCors(res);

    if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
    }

    if (req.method !== 'POST') {
        res.status(405).json({ status: 'error', message: 'Method not allowed' });
        return;
    }

    const clientIp = getClientIp(req);

    if (isRateLimited(clientIp)) {
        res.status(429).json({
            status: 'error',
            message: "Ollie's getting a lot of messages right now — try again in a minute.",
        });
        return;
    }

    const userMessage = String(req.body?.message || '').trim();
    // Optional: pass the logged-in user's Firebase UID from the frontend so
    // Ollie can answer questions about *their* tickets specifically.
    const userId = req.body?.userId ? String(req.body.userId).trim() : null;

    if (!userMessage) {
        res.status(400).json({ status: 'error', message: 'No message provided' });
        return;
    }

    // Basic length guard — keeps costs/abuse in check
    if (userMessage.length > 1000) {
        res.status(400).json({ status: 'error', message: 'Message too long' });
        return;
    }

    try {
        const [eventsContext, ticketsContext] = await Promise.all([
            getUpcomingEventsContext(),
            getUserTicketsContext(userId),
        ]);

        let groundedPrompt = OLLIE_SYSTEM_PROMPT;
        if (eventsContext) {
            groundedPrompt += `\n\nCURRENT EVENT DATA:\n${eventsContext}`;
        }
        if (ticketsContext) {
            groundedPrompt += `\n\nTHIS USER'S TICKET DATA:\n${ticketsContext}`;
        }

        const apiKey = process.env.GEMINI_API_KEY;

        const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-goog-api-key': apiKey, // header instead of query string, keeps key out of logs/URLs
                },
                body: JSON.stringify({
                    system_instruction: {
                        parts: [{ text: groundedPrompt }],
                    },
                    contents: [
                        {
                            role: 'user',
                            parts: [{ text: userMessage }],
                        },
                    ],
                }),
            }
        );

        const data = await response.json();

        if (!response.ok) {
            console.error('Gemini API error:', data);
            res.status(502).json({ status: 'error', message: 'Ollie is having trouble responding right now.' });
            return;
        }

        const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text
            || "Sorry, I couldn't come up with a response. Could you try asking again?";

        res.status(200).json({ status: 'success', reply });
    } catch (err) {
        console.error('chatbot.js failed:', err);
        res.status(500).json({ status: 'error', message: 'Server error, try again' });
    }
};