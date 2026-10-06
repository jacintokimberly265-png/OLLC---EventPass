// api/search-events.js
//
// Vercel serverless function — replaces search-events.php.
// Searches the Firestore "events" collection by name/description/venue.
// Firestore has no native LIKE/contains query, so we fetch and filter
// in memory (fine at this scale — same LIMIT 50 cap as the old query).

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

function setCors(res) {
    res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

module.exports = async (req, res) => {
    setCors(res);

    if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
    }

    if (req.method !== 'GET') {
        res.status(405).json({ status: 'error', message: 'Method not allowed' });
        return;
    }

    try {
        const rawSearch = String(req.query.q || req.query.search || '');
        const search = rawSearch.trim().toLowerCase();

        // FIXED: Firestore field is "createdAt" (camelCase), not
        // "created_at" — orderBy() silently drops any document missing
        // the exact field it's given, so the old snake_case name was
        // excluding every event from the result set.
        const snapshot = await db
            .collection('events')
            .orderBy('createdAt', 'desc')
            .limit(50)
            .get();

        let events = snapshot.docs.map((doc) => {
            const data = doc.data();
            return {
                id: doc.id,
                name: data.name,
                description: data.description,
                image: data.image,
                status: data.status,
                // FIXED: Firestore field is "eventDate", not "event_date".
                date: data.eventDate,
                venue: data.venue,
            };
        });

        // Only events students can actually book: published (not draft/closed)
        // and not past their end time. Stored status alone isn't enough — it
        // stays "upcoming" until an admin opens View All Events.
        const nowMs = Date.now();
        const openStatuses = ['upcoming', 'ongoing', 'active'];
        const endedById = new Map(snapshot.docs.map((d) => {
            const end = d.data().eventEndDate;
            const endMs = end && end.toDate ? end.toDate().getTime() : NaN;
            return [d.id, !isNaN(endMs) && endMs <= nowMs];
        }));
        events = events.filter((event) => openStatuses.includes(event.status) && !endedById.get(event.id));

        if (search) {
            events = events.filter((event) =>
                (event.name || '').toLowerCase().includes(search) ||
                (event.description || '').toLowerCase().includes(search) ||
                (event.venue || '').toLowerCase().includes(search)
            );
        }

        // Build detailsUrl (points to the Firebase-based events page now)
        events = events.map((event) => ({
            ...event,
            detailsUrl: `event-details.html?id=${encodeURIComponent(event.id)}`,
        }));

        res.status(200).json(events);
    } catch (err) {
        console.error('search-events failed:', err);
        res.status(500).json({ status: 'error', message: 'Could not fetch events' });
    }
};