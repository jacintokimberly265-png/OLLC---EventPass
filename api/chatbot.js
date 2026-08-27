// api/chatbot.js
//
// Vercel serverless function that powers "Ollie", the OLLC EventPass
// chatbot. Called from ollie-chatbot.js with:
//   POST { message: string, userId: string | null }
//
// It looks at the user's message, pulls relevant live data from
// Firestore (their tickets and/or upcoming events), hands that as
// context to Gemini, and returns:
//   { status: "success", reply: "..." }        on success
//   { status: "error", message: "..." }         on failure
//
// Firestore layout used (see search-events.js / get-ticket.js):
//   events/{eventId}                        <- name, description, image,
//                                               status, event_date, venue,
//                                               created_at
//   events/{eventId}/tickets/{ticketDocId}  <- ticketCode, eventName,
//                                               eventDate, venue, uid,
//                                               attendeeName, status,
//                                               qrImageUrl
//
// Requires these Vercel environment variables (all already set for this
// project except GEMINI_API_KEY, which you already have too):
//   FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY
//   GEMINI_API_KEY
//   ALLOWED_ORIGIN (optional, same as your other endpoints)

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

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
// gemini-1.5-flash was fully shut down; gemini-2.5-flash has also started
// throwing early 404s ahead of its official Oct 2026 retirement. Using
// gemini-3.6-flash — the current stable, generally-available flash-tier
// model — instead.
const GEMINI_ENDPOINT =
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent';

function setCors(res) {
    res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

// ---- Firestore lookups -----------------------------------------------

// Pulls the user's issued tickets across all events. Tickets live in a
// subcollection per event, so we use a collectionGroup query filtered
// by uid (same field get-ticket.js writes on every ticket doc).
async function getUserTickets(uid) {
    if (!uid) return [];

    // Some tickets are written with `uid`, others with `attendeeUid`
    // (see firestore.indexes.json — both fields have composite indexes).
    // Firestore can't OR across two different field names in one query,
    // so we run both and merge, de-duping by doc id in case a ticket
    // somehow has both fields set to the same uid.
    const [byUid, byAttendeeUid] = await Promise.all([
        db.collectionGroup('tickets').where('uid', '==', uid).limit(10).get(),
        db.collectionGroup('tickets').where('attendeeUid', '==', uid).limit(10).get(),
    ]);

    const seen = new Map();
    for (const doc of [...byUid.docs, ...byAttendeeUid.docs]) {
        if (!seen.has(doc.id)) seen.set(doc.id, doc.data());
    }

    return Array.from(seen.values()).map((t) => ({
        eventName: t.eventName || '',
        eventDate: t.eventDate || null,
        venue: t.venue || '',
        status: t.status || 'issued', // 'issued' | 'used'
        ticketCode: t.ticketCode || '',
    }));
}

// Pulls a handful of upcoming/recent events, optionally filtered by a
// keyword pulled from the user's message. Mirrors search-events.js.
async function getRelevantEvents(keyword) {
    const snapshot = await db
        .collection('events')
        .orderBy('created_at', 'desc')
        .limit(30)
        .get();

    let events = snapshot.docs.map((doc) => {
        const e = doc.data();
        return {
            name: e.name || '',
            description: e.description || '',
            venue: e.venue || '',
            date: e.event_date || null,
            status: e.status || '',
        };
    });

    if (keyword) {
        const k = keyword.toLowerCase();
        const filtered = events.filter(
            (e) =>
                e.name.toLowerCase().includes(k) ||
                e.description.toLowerCase().includes(k) ||
                e.venue.toLowerCase().includes(k)
        );
        // Fall back to the unfiltered list if the keyword matched nothing,
        // so Ollie can still say "I couldn't find X, but here's what's on".
        if (filtered.length) events = filtered;
    }

    return events.slice(0, 8);
}

// Very small heuristic — good enough to decide which Firestore data (if
// any) is worth fetching before calling Gemini. Gemini itself still does
// all the actual language understanding; this just controls what
// context we hand it.
function detectIntent(message) {
    const m = message.toLowerCase();
    const asksAboutTickets = /\bticket|qr code|my ticket|registered|registration\b/.test(m);
    const asksAboutEvents = /\bevent|schedule|when is|where is|upcoming|happening\b/.test(m);
    return { asksAboutTickets, asksAboutEvents };
}

// ---- Gemini call --------------------------------------------------------

async function askGemini(message, contextBlock) {
    const prompt = `You are Ollie, the friendly chatbot for OLLC EventPass, a campus event ticketing platform.
Answer the user's question helpfully and concisely, in a warm, casual tone with the occasional emoji.
Only use the data below if it's relevant — don't mention it if the question is unrelated.
If the data doesn't contain an answer to a specific question (e.g. about a ticket or event that isn't listed), say so honestly instead of guessing.

${contextBlock || 'No specific event or ticket data was pulled for this question.'}

User's question: "${message}"`;

    const response = await fetch(`${GEMINI_ENDPOINT}?key=${GEMINI_API_KEY}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
        }),
    });

    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Gemini API error ${response.status}: ${errText}`);
    }

    const data = await response.json();
    const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!reply) {
        throw new Error('Gemini returned no reply text.');
    }

    return reply.trim();
}

// ---- Handler -------------------------------------------------------------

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

    try {
        const { message, userId } = req.body || {};

        if (!message || typeof message !== 'string' || !message.trim()) {
            res.status(400).json({ status: 'error', message: 'No message provided.' });
            return;
        }

        if (!GEMINI_API_KEY) {
            console.error('chatbot: GEMINI_API_KEY is not set');
            res.status(500).json({ status: 'error', message: 'Chatbot is not configured yet.' });
            return;
        }

        const { asksAboutTickets, asksAboutEvents } = detectIntent(message);

        const contextParts = [];

        if (asksAboutTickets && userId) {
            const tickets = await getUserTickets(userId);
            if (tickets.length) {
                contextParts.push(
                    'The user\'s tickets:\n' +
                        tickets
                            .map(
                                (t) =>
                                    `- ${t.eventName} at ${t.venue} (${t.status}), code ${t.ticketCode}`
                            )
                            .join('\n')
                );
            } else {
                contextParts.push('The user currently has no issued tickets.');
            }
        } else if (asksAboutTickets && !userId) {
            contextParts.push('The user is not logged in, so their ticket data is unavailable.');
        }

        if (asksAboutEvents) {
            const events = await getRelevantEvents(message.replace(/[^\w\s]/g, ' ').trim());
            if (events.length) {
                contextParts.push(
                    'Relevant events:\n' +
                        events
                            .map((e) => `- ${e.name} at ${e.venue}, ${e.date || 'date TBA'} (${e.status})`)
                            .join('\n')
                );
            } else {
                contextParts.push('No matching events were found.');
            }
        }

        const contextBlock = contextParts.join('\n\n');
        const reply = await askGemini(message.trim(), contextBlock);

        res.status(200).json({ status: 'success', reply });
    } catch (err) {
        console.error('chatbot failed:', err);
        res.status(500).json({ status: 'error', message: 'Sorry, Ollie ran into a problem. Please try again.' });
    }
};