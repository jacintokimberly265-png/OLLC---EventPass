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
//                                               status, eventDate, venue,
//                                               createdAt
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
const GEMINI_ENDPOINT =
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent';

function setCors(res) {
    res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

// ---- Firestore lookups -----------------------------------------------

async function getUserTickets(uid) {
    if (!uid) return [];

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

// Pulls events, optionally filtered by a keyword pulled from the user's
// message. Mirrors search-events.js.
//
// FIXED: previously used .orderBy('created_at', ...) — wrong field name
// (actual Firestore field is "createdAt"), and Firestore's orderBy()
// silently EXCLUDES any document missing that exact field. That meant
// this always returned an empty array, so Ollie could never actually
// see any events. Now fetches everything and sorts in JS instead, with
// a safe fallback for docs missing createdAt (e.g. manually-added test
// events) — same fix as search-events.js.
//
// Also now returns { events, totalCount } instead of just an array, so
// the caller can tell Gemini the real total instead of just the
// (capped) sample of up to 8 events actually shown in context.
async function getRelevantEvents(keyword) {
    const snapshot = await db
        .collection('events')
        .limit(50)
        .get();

    let events = snapshot.docs.map((doc) => {
        const e = doc.data();
        return {
            name: e.name || '',
            description: e.description || '',
            venue: e.venue || '',
            // FIXED: Firestore field is "eventDate", not "event_date".
            date: e.eventDate || null,
            status: e.status || '',
            _createdAt: e.createdAt ? e.createdAt.toMillis() : 0,
        };
    });

    events.sort((a, b) => b._createdAt - a._createdAt);
    events.forEach((e) => delete e._createdAt);

    const totalCount = events.length;

    if (keyword) {
        const k = keyword.toLowerCase();
        const filtered = events.filter(
            (e) =>
                e.name.toLowerCase().includes(k) ||
                e.description.toLowerCase().includes(k) ||
                e.venue.toLowerCase().includes(k)
        );
        if (filtered.length) events = filtered;
    }

    return { events: events.slice(0, 8), totalCount };
}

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
            const { events, totalCount } = await getRelevantEvents(
                message.replace(/[^\w\s]/g, ' ').trim()
            );
            if (events.length) {
                contextParts.push(
                    // NEW: total count included so Ollie can answer "how many
                    // events are there" accurately, even though only up to 8
                    // are listed individually below.
                    `There are ${totalCount} event(s) in total in the system. ` +
                        `Here are up to 8 of them, most recent first:\n` +
                        events
                            .map((e) => `- ${e.name} at ${e.venue}, ${e.date || 'date TBA'} (${e.status})`)
                            .join('\n')
                );
            } else {
                contextParts.push('There are currently no events in the system.');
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