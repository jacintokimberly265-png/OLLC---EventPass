// debug-ticket.js
// One-off diagnostic script — run locally with Node to see the RAW,
// unfiltered contents of the ticket document, bypassing Firestore
// security rules entirely (Admin SDK always bypasses rules).
//
// Usage:
//   node debug-ticket.js
//
// Requires the same env vars your api/*.js functions use:
//   FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY
//
// Easiest way to supply them locally: create a .env file (or reuse
// .env.local if it already has these) and load it, OR just paste the
// values directly below temporarily (then delete this file after).

require('dotenv').config({ path: '.env.local' });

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

async function main() {
    const ref = db
        .collection('events').doc('test-event-1')
        .collection('tickets').doc('Yqu9OTrsd9sokW4wJDNE');

    const snap = await ref.get();

    if (!snap.exists) {
        console.log('Document does NOT exist at that path.');
        return;
    }

    const data = snap.data();

    console.log('--- RAW TICKET DOCUMENT ---');
    console.log(JSON.stringify(data, null, 2));

    console.log('\n--- uid FIELD SPECIFICALLY ---');
    console.log('Value:', JSON.stringify(data.uid));
    console.log('Type:', typeof data.uid);
    console.log('Length:', data.uid ? data.uid.length : 'N/A (undefined)');

    const expected = 'tqMFRmavuJcwzHUXflFfUoCVqPa2';
    console.log('\n--- COMPARISON ---');
    console.log('Expected UID:', expected, '(length', expected.length + ')');
    console.log('Matches exactly:', data.uid === expected);

    if (data.uid !== expected) {
        // Show char-by-char diff if lengths differ or content differs
        console.log('\n--- CHAR CODES (first 40 chars) ---');
        const a = String(data.uid || '');
        const b = expected;
        const max = Math.max(a.length, b.length, 40);
        for (let i = 0; i < Math.min(max, 40); i++) {
            const ca = a[i] ? a[i].charCodeAt(0) : 'ø';
            const cb = b[i] ? b[i].charCodeAt(0) : 'ø';
            if (a[i] !== b[i]) {
                console.log(`  pos ${i}: doc='${a[i] || ''}'(${ca})  expected='${b[i] || ''}'(${cb})  <-- DIFF`);
            }
        }
    }
}

main().catch((err) => {
    console.error('Script error:', err);
});