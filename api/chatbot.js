// api/chatbot.js
//
// Vercel serverless function — powers "Ollie," the OLLC EventPass
// support chatbot, using Google's Gemini API.
//
// Phase 1: persona only, no live Firestore data yet.
// Later phases will ground responses in real event/ticket data.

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
- Do not make up specific event names, dates, or prices — if you
  don't have real data on hand, say you're not sure and suggest they
  check the Browse Events page.
`.trim();

function setCors(res) {
    res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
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

    const userMessage = String(req.body?.message || '').trim();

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
        const apiKey = process.env.GEMINI_API_KEY;

        const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    system_instruction: {
                        parts: [{ text: OLLIE_SYSTEM_PROMPT }],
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