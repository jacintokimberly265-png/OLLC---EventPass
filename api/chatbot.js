// api/chatbot.js
//
// Vercel serverless function that powers "Ollie", the OLLC EventPass
// chatbot. Called from ollie-chatbot.js (dashboard, logged-in) and
// ollie-widget.js (landing page, guest) with:
//   POST { message: string, userId: string | null }
//
// It looks at the user's message, pulls relevant live data from
// Firestore (their tickets, profile, and/or events), hands that as
// context to Gemini, and returns:
//   { status: "success", reply: "..." }        on success
//   { status: "error", message: "..." }         on failure
//
// Firestore layout used (see search-events.js / get-ticket.js):
//   events/{eventId}                        <- name, description, image,
//                                               status, eventDate, venue,
//                                               price, createdAt
//   events/{eventId}/tickets/{ticketDocId}  <- ticketCode, eventName,
//                                               eventDate, venue, uid,
//                                               attendeeName, status,
//                                               qrImageUrl, paymentId,
//                                               refundRequestedAt
//   users/{uid}                             <- name, course, yearLevel,
//                                               section, avatar
//
// Requires these Vercel environment variables (all already set for this
// project except GEMINI_API_KEY, which you already have too):
//   FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY
//   GEMINI_API_KEY
//   ALLOWED_ORIGIN (optional, same as your other endpoints)

const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const crypto = require('crypto');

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

// ---- Abuse protection ----------------------------------------------------
// Simple fixed-window rate limit stored in Firestore (works across Vercel
// serverless instances). Signed-in users are keyed by uid, guests by a hash
// of their IP address. Clients cannot read/write the rate_limits collection
// (no rule matches it, so it is denied by default).
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_USER = 15;   // messages per minute, signed in
const RATE_LIMIT_GUEST = 6;   // messages per minute, guest
const MAX_MESSAGE_LENGTH = 500;

async function checkRateLimit(key, limit) {
    const ref = db.collection('rate_limits').doc(key);
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const now = Date.now();
        let windowStart = now;
        let count = 0;
        if (snap.exists) {
            const d = snap.data();
            if (now - d.windowStart < RATE_WINDOW_MS) {
                windowStart = d.windowStart;
                count = d.count;
            }
        }
        if (count >= limit) return false;
        tx.set(ref, { windowStart, count: count + 1 });
        return true;
    });
}

function clientIp(req) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    return forwarded || (req.socket && req.socket.remoteAddress) || 'unknown';
}

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_ENDPOINT =
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent';
const GEMINI_FALLBACK_ENDPOINT =
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';

function setCors(res) {
    res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

// ---- Firestore lookups -----------------------------------------------

// Matches the sidebar/welcome-header data shown on every dashboard page
// (user-dashboard.js paintSidebar()). Cheap single-doc read, fetched on
// every logged-in message rather than gated behind intent detection —
// questions like "what course am I in" don't contain the word "profile".
async function getUserProfile(uid) {
    if (!uid) return null;
    const snap = await db.collection('users').doc(uid).get();
    if (!snap.exists) return null;
    const u = snap.data();
    return {
        name: u.name || 'User',
        course: u.course || null,
        yearLevel: u.yearLevel ?? null,
        section: u.section || null,
    };
}

// Public data — events collection allows public read per firestore.rules —
// so this is fetched regardless of login state.
//
// IMPORTANT: Firestore's stored `status` field is NOT the source of
// truth for "ongoing" vs "upcoming" — home-events.js (landing page)
// computes a displayed status dynamically: an event stays stored as
// "upcoming" until an admin manually closes it, but is SHOWN as
// "ongoing" once its eventDate has arrived. If we count by raw stored
// status here, Ollie disagrees with what the page visibly shows (e.g.
// says "0 ongoing" for events the page badges as ONGOING). This
// mirrors displayStatus()/hasEnded() from home-events.js exactly so
// Ollie's numbers always match what's on screen.
function computeDisplayStatus(e) {
    if (e.status === 'ongoing' || e.status === 'active') return 'ongoing';
    if (!e.eventDate) return 'upcoming';
    const startDate = e.eventDate?.toDate ? e.eventDate.toDate() : new Date(e.eventDate);
    return !isNaN(startDate) && new Date() >= startDate ? 'ongoing' : 'upcoming';
}

function computeHasEnded(e) {
    if (!e.eventEndDate) return false;
    const endDate = e.eventEndDate?.toDate ? e.eventEndDate.toDate() : new Date(e.eventEndDate);
    return !isNaN(endDate) && new Date() >= endDate;
}

async function getEventStatusCounts() {
    const snap = await db
        .collection('events')
        .where('status', 'in', ['upcoming', 'ongoing', 'active'])
        .get();

    let ongoing = 0;
    let upcoming = 0;
    snap.forEach((doc) => {
        const e = doc.data();
        if (computeHasEnded(e)) return; // ended events don't count as either
        if (computeDisplayStatus(e) === 'ongoing') ongoing++;
        else upcoming++;
    });

    return { ongoing, upcoming, total: ongoing + upcoming };
}

// Personal data — only ever called when userId is present. Matches
// loadTickets() in user-dashboard.js: issued tickets belonging to this
// user, with a future eventDate.
async function getActiveTicketsCount(uid) {
    const now = new Date();
    const snap = await db
        .collectionGroup('tickets')
        .where('uid', '==', uid)
        .where('status', '==', 'issued')
        .get();

    let count = 0;
    snap.forEach((doc) => {
        const t = doc.data();
        const eventDate = t.eventDate?.toDate ? t.eventDate.toDate() : new Date(t.eventDate);
        if (eventDate >= now) count++;
    });
    return count;
}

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

    return Array.from(seen.values()).map((t) => {
        // Same eligibility rule enforced server-side in refund-ticket.js
        // and mirrored in the UI (my-tickets.js renderTicketCard): only
        // an 'issued' ticket that was actually paid for via PayMongo
        // (has a paymentId) can be refunded.
        const canRefund = t.status === 'issued' && !!t.paymentId;
        const alreadyRequested = !!t.refundRequestedAt;

        let refundStatus;
        if (alreadyRequested) {
            refundStatus = 'refund already requested, pending processing';
        } else if (canRefund) {
            refundStatus = 'eligible for refund';
        } else if (t.status !== 'issued') {
            refundStatus = 'not eligible (ticket already used/void)';
        } else {
            refundStatus = 'not eligible (no payment on record — likely a free/comp ticket)';
        }

        return {
            eventName: t.eventName || '',
            eventDate: t.eventDate || null,
            venue: t.venue || '',
            status: t.status || 'issued', // 'issued' | 'used'
            ticketCode: t.ticketCode || '',
            refundStatus,
        };
    });
}

// Pulls events, optionally filtered by a keyword pulled from the user's
// message. Mirrors search-events.js.
//
// FIXED: previously used .orderBy('created_at', ...) — wrong field name
// (actual Firestore field is "createdAt"), and Firestore's orderBy()
// silently EXCLUDES any document missing that exact field. That meant
// this always returned an empty array. Now fetches everything and sorts
// in JS instead, with a safe fallback for docs missing createdAt (e.g.
// manually-added test events) — same fix as search-events.js.
//
// Also includes price, matching event-details.js's priceDisplay logic
// exactly, and no longer returns a separate totalCount — the
// authoritative event counts come from getEventStatusCounts() above,
// already in context by the time this runs.
async function getRelevantEvents(keyword) {
    // Only events students can actually see. Draft/closed events must never
    // be revealed to guests through the chatbot.
    const snapshot = await db
        .collection('events')
        .where('status', 'in', ['upcoming', 'ongoing', 'active'])
        .limit(50)
        .get();

    let events = snapshot.docs.map((doc) => {
        const e = doc.data();
        const hasPrice = e.price !== undefined && e.price !== null && Number(e.price) > 0;
        return {
            name: e.name || '',
            description: e.description || '',
            venue: e.venue || '',
            // FIXED: Firestore field is "eventDate", not "event_date".
            date: e.eventDate || null,
            ended: computeHasEnded(e),
            // Computed the same way as home-events.js's displayStatus(), not
            // the raw stored field — so Ollie never says "upcoming" about an
            // event the page already badges as "Ongoing".
            status: computeDisplayStatus(e),
            price: hasPrice ? `₱${Number(e.price).toFixed(2)}` : 'Free',
            _createdAt: e.createdAt ? e.createdAt.toMillis() : 0,
        };
    });

    events = events.filter((e) => !e.ended);
    events.forEach((e) => delete e.ended);

    events.sort((a, b) => b._createdAt - a._createdAt);
    events.forEach((e) => delete e._createdAt);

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

    return events.slice(0, 8);
}

function detectIntent(message) {
    const m = message.toLowerCase();
    // NOTE: no trailing \b after "ticket"/"event" — \b requires a boundary
    // immediately after the match, and "tickets"/"events" (plural) has none
    // there ("t" and "s" are both word characters), so the old \bticket\b /
    // \bevent\b patterns silently failed to match the plural forms almost
    // everyone actually types. Dropping the trailing \b lets these match as
    // a plain substring instead, so "events"/"tickets" match correctly.
    // Also added "ongoing", which was missing entirely as an events trigger.
    const asksAboutTickets = /\b(ticket|qr code|my ticket|registered|registration|refund|cancel my)/.test(m);
    const asksAboutEvents = /\b(event|schedule|when is|where is|ongoing|upcoming|happening|price|cost|how much|fee)/.test(m);
    return { asksAboutTickets, asksAboutEvents };
}

// Static copy from the dashboard's Features section — not Firestore
// data, so no read needed. Baked in as background knowledge so Ollie
// can answer "what can I do on this platform" without a DB round trip.
// Must match features exactly as listed on both user-dashboard.html and
// index.html — Gemini is instructed (see askGemini) to use ONLY these,
// nothing invented.
const PLATFORM_FEATURES_INFO = `Platform features shown on the dashboard and landing page:
- Discover Events: find concerts, conferences, and meetups.
- Easy Registration: sign up for events in a few clicks with secure checkout.
- Smart Entry: digital QR code ticket for fast, contactless check-in.
- Payment Method: pay securely via GCash at checkout.
- AI Features: smart recommendations and assistance powered by AI (this is you, Ollie).`;

// Static background on where things actually live in the UI, so Ollie
// never invents a clickable label from PLATFORM_FEATURES_INFO's
// marketing copy. Those feature names ("Discover Events", "Smart
// Entry", etc.) are descriptions of capabilities — NOT literal buttons,
// links, or page sections anywhere in the app.
const NAVIGATION_INFO = `Real, actually clickable navigation in OLLC EventPass (use ONLY these when telling someone where to go):
- Guests: click "Events" in the top navbar (or bottom tab bar on mobile) on the landing page to go to a dedicated Events page listing every event, each with a "View Details" link.
- Guests can also see a quick preview without leaving the landing page — it has its own "Ongoing & Upcoming Events" section right on that page.
- Logged-in users: click "Browse Events" in the left sidebar for the same full events list with "View Details" links. The dashboard home page also has its own "Ongoing & Upcoming Events" preview section, separate from Browse Events.
- Logged-in users' tickets: click "My Tickets" in the left sidebar.
- Logged-in users' payment history: click "Payment History" in the left sidebar.
- Signing up or logging in: the "Sign Up" button in the top navbar (landing page).
Feature names like "Discover Events," "Smart Entry," "Payment Method," etc. from the Platform Features list above are DESCRIPTIONS of what the app can do — they are NOT clickable buttons, links, or sections. Never tell a user to "go to" or "click" a feature name; only ever direct them to the real navigation listed above.`;

// Static background on how buying a ticket actually works, matching
// event-details.js's handleRegisterClick logic exactly — so Ollie gives
// correct steps instead of guessing.
const BUY_TICKET_FLOW_INFO = `How buying a ticket works on OLLC EventPass:
- Anyone (even guests) can view event details, but buying a ticket requires an account.
- A guest who clicks "Buy Ticket" is prompted to log in or sign up first, then returns to the same event.
- A logged-in user who clicks "Buy Ticket" is redirected to a secure PayMongo checkout page (GCash).
- If they already have a ticket for that event, they're told so and sent to My Tickets instead of being charged again.
- After successful payment, the ticket (with QR code) appears under My Tickets.`;

// ---- Gemini call --------------------------------------------------------

// Retries transient Gemini errors (503 UNAVAILABLE / 429 rate-limited)
// with short exponential backoff before giving up. If the primary model
// remains unavailable, the stable fallback model is tried once.
async function askGemini(message, contextBlock, retries = 2) {
    const prompt = `You are Ollie, the friendly chatbot for OLLC EventPass, a campus event ticketing platform.

SCOPE RULE: You only help with things related to OLLC EventPass — events, tickets, registration, payments, refunds, account/profile info, or how the platform works. If the user asks something unrelated to the platform (general knowledge, other topics, personal opinions, requests to write unrelated content, etc.), politely decline and redirect them back to what you can help with, e.g. "That's a bit outside what I can help with — but I'm happy to help you find events, check tickets, or answer questions about OLLC EventPass!" Do not attempt to answer off-topic questions even if you know the answer.

NAVIGATION RULE: When telling a user where to go or what to click, use ONLY the real navigation described below in "Real navigation" — never invent a clickable section, button, or page name. Feature names are descriptions, not navigation — see the note in that section.

CRITICAL RULE — NO GREETINGS: The user was already greeted once when they opened this chat. Every message after that is a CONTINUATION of an ongoing conversation, not a new one. NEVER start your reply with any greeting or opener, including but not limited to: "Hi", "Hello", "Hey", "Hey there", "Hiya", "Good day", or any variant of these, with or without an emoji like 👋. Do NOT re-introduce yourself as Ollie. Jump straight into answering the question in your very first word. For example, if asked "what are the features", start with something like "OLLC EventPass offers..." or "Here's what you can do..." — NOT "Hey there! Here's what...".

FORMATTING RULE: Reply in plain text only. Never use markdown — no **bold**, no *italics*, no bullet points with * or -, no headers. If listing multiple items, write them as a natural sentence or use simple line breaks with an emoji, since this chat renders plain text and markdown symbols will show up as literal characters to the user.

FEATURES RULE: If asked about features, what the platform/app/site offers, or what they can do here, you MUST use ONLY the exact features listed below in "Platform features" — do not invent, rename, merge, or add any feature not explicitly listed there. Present exactly those, in your own words is fine, but the substance must match 1:1.

Answer the user's question helpfully and concisely, in a warm, casual tone with the occasional emoji (just not as an opener).
Only use the data below if it's relevant — don't mention it if the question is unrelated.
If the data doesn't contain an answer to a specific question (e.g. about a ticket or event that isn't listed), say so honestly instead of guessing.

${PLATFORM_FEATURES_INFO}

${NAVIGATION_INFO}

${BUY_TICKET_FLOW_INFO}

${contextBlock || 'No specific event or ticket data was pulled for this question.'}

User's question: "${message}"`;

    for (let attempt = 0; attempt <= retries; attempt++) {
        const response = await fetch(`${GEMINI_ENDPOINT}?key=${GEMINI_API_KEY}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{ parts: [{ text: prompt }] }],
            }),
        });

        if (response.ok) {
            const data = await response.json();
            const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text;

            if (!reply) {
                throw new Error('Gemini returned no reply text.');
            }

            return reply.trim();
        }

        const errText = await response.text();
        const isRetryable = response.status === 503 || response.status === 429;

        if (isRetryable && attempt < retries) {
            const delayMs = 500 * Math.pow(2, attempt); // 500ms, then 1000ms
            console.warn(
                `askGemini: got ${response.status}, retrying in ${delayMs}ms (attempt ${attempt + 1}/${retries})`
            );
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            continue;
        }

        if (response.status === 503) {
            console.warn('askGemini: primary model remains unavailable; trying fallback model');
            const fallbackResponse = await fetch(`${GEMINI_FALLBACK_ENDPOINT}?key=${GEMINI_API_KEY}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: prompt }] }],
                }),
            });

            if (fallbackResponse.ok) {
                const data = await fallbackResponse.json();
                const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text;
                if (!reply) {
                    throw new Error('Gemini fallback returned no reply text.');
                }
                return reply.trim();
            }

            const fallbackErrText = await fallbackResponse.text();
            throw new Error(`Gemini fallback API error ${fallbackResponse.status}: ${fallbackErrText}`);
        }

        throw new Error(`Gemini API error ${response.status}: ${errText}`);
    }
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
        const { message } = req.body || {};

        // SECURITY: identify the caller from a verified Firebase ID token,
        // never from a userId sent in the request body (anyone could send
        // someone else's uid). No Authorization header = guest.
        let userId = null;
        const authHeader = req.headers.authorization || '';
        if (authHeader) {
            const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
            try {
                const decoded = await getAuth().verifyIdToken(idToken);
                userId = decoded.uid;
            } catch (err) {
                res.status(401).json({ status: 'error', message: 'Your session expired. Please log in again.' });
                return;
            }
        }

        if (!message || typeof message !== 'string' || !message.trim()) {
            res.status(400).json({ status: 'error', message: 'No message provided.' });
            return;
        }

        if (message.length > MAX_MESSAGE_LENGTH) {
            res.status(400).json({ status: 'error', message: `Please keep your message under ${MAX_MESSAGE_LENGTH} characters.` });
            return;
        }

        const rateKey = userId
            ? `u_${userId}`
            : `g_${crypto.createHash('sha256').update(clientIp(req)).digest('hex').slice(0, 32)}`;
        const allowed = await checkRateLimit(rateKey, userId ? RATE_LIMIT_USER : RATE_LIMIT_GUEST);
        if (!allowed) {
            res.status(429).json({ status: 'error', message: "You're sending messages too fast. Please wait a minute and try again." });
            return;
        }

        if (!GEMINI_API_KEY) {
            console.error('chatbot: GEMINI_API_KEY is not set');
            res.status(500).json({ status: 'error', message: 'Chatbot is not configured yet.' });
            return;
        }

        const { asksAboutTickets, asksAboutEvents } = detectIntent(message);
        const contextParts = [];

        // Public data — always available, guest or logged in.
        const eventCounts = await getEventStatusCounts();
        contextParts.push(
            `Event counts on the platform right now: ${eventCounts.ongoing} ongoing, ` +
            `${eventCounts.upcoming} upcoming (${eventCounts.total} combined). ` +
            `If asked for ongoing and upcoming separately, give both numbers, not just the combined total.`
        );

        if (userId) {
            const [profile, activeTicketsCount] = await Promise.all([
                getUserProfile(userId),
                getActiveTicketsCount(userId),
            ]);

            if (profile) {
                const courseLine = profile.course
                    ? `${profile.course}${profile.yearLevel != null && profile.section ? ` ${profile.yearLevel}-${profile.section}` : ''}`
                    : 'not set yet';
                contextParts.push(
                    `Logged-in user's profile:\n- Name: ${profile.name}\n- Course/Section: ${courseLine}`
                );
            }
            contextParts.push(`This user's active tickets: ${activeTicketsCount}`);
        } else {
            // Explicit behavioral instruction for guests (e.g. landing page
            // widget) — not just a data-unavailable note. Personal data was
            // never fetched above, so there's nothing to leak; this just
            // makes Ollie's response behavior explicit instead of implicit.
            contextParts.push(
                'This visitor is a guest (not logged in). They can ask freely about ' +
                'events, pricing, features, or how sign-up/ticket-buying works — answer ' +
                'those normally using the data above. But if they ask about THEIR OWN ' +
                'tickets, ticket count, active tickets, refund status, or any personal ' +
                'account data, do NOT guess or say "I don\'t have that info" — instead, ' +
                'tell them warmly that they\'ll need to log in or sign up first to see ' +
                'their own ticket details, and that they can do that from the Sign Up ' +
                'button on this page.'
            );
        }

        // Detailed ticket list (including refund eligibility) — only when
        // they're asking about tickets specifically, and only when logged in.
        if (asksAboutTickets && userId) {
            const tickets = await getUserTickets(userId);
            if (tickets.length) {
                contextParts.push(
                    'The user\'s tickets (including refund eligibility):\n' +
                        tickets
                            .map(
                                (t) =>
                                    `- ${t.eventName} at ${t.venue} (${t.status}), code ${t.ticketCode} — refund: ${t.refundStatus}`
                            )
                            .join('\n') +
                        '\n\nIf the user wants to request a refund, tell them to go to My Tickets and use the "Cancel / Request Refund" button on the ticket.'
                );
            } else {
                contextParts.push('The user currently has no issued tickets.');
            }
        }

        // Detailed event list — only when they're asking about events/pricing.
        if (asksAboutEvents) {
            const events = await getRelevantEvents(message.replace(/[^\w\s]/g, ' ').trim());
            if (events.length) {
                contextParts.push(
                    `Here are up to 8 relevant events, most recent first:\n` +
                        events
                            .map((e) => `- ${e.name} at ${e.venue}, ${e.date || 'date TBA'} (${e.status}), price: ${e.price}`)
                            .join('\n')
                );
            } else {
                contextParts.push('No matching events found in the system.');
            }
        }

        const contextBlock = contextParts.join('\n\n');
        const reply = await askGemini(message.trim(), contextBlock);

        res.status(200).json({ status: 'success', reply });
    } catch (err) {
        console.error('chatbot failed:', err);

        // Gemini overload (503) or rate-limit (429) surviving all retries
        // gets a friendlier, more specific message than the generic
        // catch-all — it's a "try again shortly" situation, not a bug.
        const isGeminiOverload = /Gemini API error (503|429)/.test(err.message || '');

        res.status(500).json({
            status: 'error',
            message: isGeminiOverload
                ? "Ollie's a little overwhelmed right now — please try asking again in a moment! 🙏"
                : 'Sorry, Ollie ran into a problem. Please try again.',
        });
    }
};