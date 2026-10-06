// api/refund-ticket.js
//
// Vercel serverless function — handles ALL refund decisions for a ticket,
// both the student's self-service request and the admin's review of it.
// Kept as one function (instead of a separate admin endpoint) to stay
// under Vercel's function-count limit — the two flows share almost all
// of their logic anyway (same PayMongo call, same "don't trust local
// state" posture), they just differ in who's allowed to trigger them.
//
// Body: { eventId, ticketCode, action }
//   action omitted, or "request"  -> STUDENT flow (unchanged from before).
//                                     Caller must be the ticket's owner.
//   action: "approve"             -> ADMIN flow. Calls PayMongo for real,
//                                     same as "request" does, but usable
//                                     either to approve a pending student
//                                     request or to void+refund a paid
//                                     ticket the admin is actioning
//                                     directly (no prior student request).
//   action: "reject"              -> ADMIN flow. Denies a pending student
//                                     request: clears refundRequestedAt,
//                                     no PayMongo call, ticket stays valid.
//
// HOW TICKET STATE CHANGES: the normal path is that this endpoint only asks
// PayMongo to refund the payment, and the ticket becomes 'void' when
// paymongo-webhook.js's handleRefund() receives PayMongo's confirmation.
// Two safety nets exist so a missed/failed webhook can't strand a ticket:
//   1. If PayMongo's create-refund response already says status
//      "succeeded", the ticket is voided right here.
//   2. If PayMongo says the payment has no refundable balance left
//      (parameter_above_maximum), the payment is fetched and, if a
//      refund really exists on it, the ticket is voided here too.
// Both go through voidTicket(), which is idempotent and only decrements
// the event's registeredCount once.
//
// STUDENT REFUND MODE: by default a student's request refunds immediately
// (original behavior). Set the env var REFUND_REQUIRES_APPROVAL=true in
// Vercel to make a student's request only mark refundRequestedAt, so the
// admin's Approve/Reject buttons on registrations.html are the only thing
// that calls PayMongo.
//
// STUDENT flow ("request"):
//   1. Verify the caller's Firebase ID token
//   2. Look up events/{eventId}/tickets/{ticketCode}
//   3. Verify the ticket belongs to this caller (ticket.uid === uid)
//   4. Verify it's refundable: status === 'issued' (not yet checked in,
//      not already void) and has a paymentId (i.e. it was actually paid
//      for via PayMongo — tickets from get-ticket.js's free/direct path
//      have no paymentId and can't be refunded through this endpoint)
//   5. Transactionally mark refundRequestedAt so a double-click or retry
//      can't fire two refund requests for the same ticket
//   6. Call PayMongo's Refunds API
//   7. Return success — the actual status flip happens asynchronously via
//      the webhook, so the response tells the client to expect a short
//      delay before the ticket shows as refunded/cancelled.
//
// ADMIN flow ("approve" / "reject"):
//   1. Verify the caller's Firebase ID token
//   2. Verify the caller is an admin (users/{uid}.role === "admin" —
//      same check used in set-user-disabled.js; this project keys the
//      users collection by uid as the document id)
//   3. Look up events/{eventId}/tickets/{ticketCode} (no owner check —
//      admins can act on anyone's ticket)
//   4. "approve": same eligibility checks as the student flow, then the
//      same PayMongo call, using admin auth instead of owner auth. This
//      is what actually fixes the old bug where the admin dashboard's
//      "Void & Refund" button called this endpoint with the ADMIN's own
//      token — which always failed the ticket.uid === uid check above,
//      since the admin is never the ticket's owner.
//      "reject": requires status 'issued' with a refundRequestedAt
//      already set (i.e. an actual pending student request to deny);
//      clears it and stamps who rejected it. No PayMongo call.
//
// Env vars required (all already used elsewhere in this project):
//   FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY
//   PAYMONGO_SECRET_KEY

const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');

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
const auth = getAuth();

const PAYMONGO_SECRET_KEY = process.env.PAYMONGO_SECRET_KEY;

// Same cooldown reasoning as send-otp.js's resend window — long enough
// that a webhook round-trip has time to land, short enough that a
// genuinely stuck request doesn't lock the user out for good.
// Only applies to the student "request" flow — an admin acting manually
// isn't rate-limited against themselves the same way.
const REFUND_REQUEST_COOLDOWN_MS = 2 * 60 * 1000; // 2 minutes

// When true, the student "request" flow only records the request; an admin
// must approve it (action: "approve") before PayMongo is called.
const STUDENT_REFUNDS_NEED_APPROVAL = process.env.REFUND_REQUIRES_APPROVAL === 'true';

function setCors(res) {
    res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function paymongoAuthHeader() {
    const encoded = Buffer.from(`${PAYMONGO_SECRET_KEY}:`).toString('base64');
    return `Basic ${encoded}`;
}

// Turns PayMongo's raw refund error codes/details into a message that
// makes sense to whoever is looking at it (admin or student), instead of
// surfacing PayMongo's internal wording directly. See PayMongo's Refund
// errors reference for the full code list this maps from.
function friendlyRefundErrorMessage(refundData) {
    const err = refundData?.errors?.[0];
    const code = err?.code;
    const detail = err?.detail || '';

    // "parameter_above_maximum" covers a few distinct PayMongo messages,
    // including "Amount is greater than the remaining refundable value" —
    // which almost always means this payment was already refunded (in
    // full or in part) on PayMongo's side, but that never made it back
    // into Firestore (e.g. the confirming webhook failed or was
    // misconfigured). Firestore then still shows the ticket as pending,
    // so approving it again re-attempts a refund that's no longer valid.
    if (code === 'parameter_above_maximum' || /remaining refundable value/i.test(detail)) {
        return 'PayMongo says this payment has no refundable balance left, so it was probably already refunded. Check the Payments tab in the PayMongo dashboard, in the same test/live mode as your API key. If a refund exists there, this ticket needs to be marked Void manually.';
    }
    if (code === 'resource_not_found') {
        return 'The original payment record could not be found on PayMongo. It may have been made with a different mode (test vs live) than the one currently configured.';
    }
    if (code === 'livemode_mismatched') {
        return 'This payment was made in a different mode (test vs live) than the one PayMongo is currently using. Switch to the matching mode and try again.';
    }
    if (code === 'resource_pending_state' || code === 'resource_processing_state') {
        return 'A refund for this payment is already being processed by PayMongo. Please wait a few minutes and check again before retrying.';
    }
    if (code === 'resource_failed_state') {
        return 'This payment was never confirmed as paid on PayMongo, so it can\u2019t be refunded.';
    }
    if (code === 'resource_disputed_state') {
        return 'This payment has an active dispute on PayMongo and can\u2019t be refunded here \u2014 check PayMongo\u2019s dashboard directly.';
    }
    if (code === 'allowed_date_exceeded') {
        return 'Too much time has passed since this payment \u2014 it\u2019s outside PayMongo\u2019s refund window for this payment method.';
    }
    if (code === 'available_balance_insufficient') {
        return 'Your PayMongo balance is too low to cover this refund right now. It should still go through once your balance is replenished.';
    }

    // Fall back to PayMongo's own detail text if we don't recognize the
    // code, rather than a generic message that hides useful information.
    return detail || 'Could not process the refund. Please try again.';
}

async function callPaymongoRefund(paymentId, amountPesos) {
    const amountInCentavos = Math.round(amountPesos * 100);
    const refundRes = await fetch('https://api.paymongo.com/v1/refunds', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': paymongoAuthHeader(),
        },
        body: JSON.stringify({
            data: {
                attributes: {
                    amount: amountInCentavos,
                    payment_id: paymentId,
                    reason: 'requested_by_customer',
                },
            },
        }),
    });
    const refundData = await refundRes.json();
    return { ok: refundRes.ok, data: refundData };
}

// Marks a ticket void and releases its seat. Idempotent: if the ticket is
// already void (e.g. the webhook got there first) nothing changes, so
// registeredCount is only ever decremented once per ticket.
async function voidTicket(ticketRef, refundId) {
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ticketRef);
        if (!snap.exists) return false;
        if (snap.data().status === 'void') return false;

        tx.update(ticketRef, {
            status: 'void',
            refundedAt: FieldValue.serverTimestamp(),
            refundId: refundId || null,
        });
        tx.update(ticketRef.parent.parent, { registeredCount: FieldValue.increment(-1) });
        return true;
    });
}

// Self-heal for "PayMongo says already refunded but Firestore never heard":
// fetch the payment, and if it really carries a refund, void the ticket.
async function voidTicketIfRefunded(ticketRef, paymentId) {
    const r = await fetch(`https://api.paymongo.com/v1/payments/${encodeURIComponent(paymentId)}`, {
        headers: { 'Authorization': paymongoAuthHeader() },
    });
    if (!r.ok) return false;

    const payment = await r.json();
    const refunds = payment?.data?.attributes?.refunds || [];
    // Logged once so the exact shape PayMongo returns is visible in Vercel logs.
    console.log('refund-ticket: refunds on payment', paymentId, JSON.stringify(refunds));

    // Item shape may be {id, attributes:{status}} or flat {id, status}.
    const refund = refunds.find((x) =>
        ['succeeded', 'pending'].includes(x?.attributes?.status ?? x?.status)
    );
    if (!refund) return false;

    await voidTicket(ticketRef, refund.id || null);
    return true;
}

// Sends the refund to PayMongo and works out what to tell the caller.
// Returns { kind: 'refunded' | 'already_refunded' | 'submitted' | 'error', ... }
// Only 'error' means the caller should roll back its claim fields.
async function processRefund(ticketRef, claim) {
    let result;
    try {
        result = await callPaymongoRefund(claim.paymentId, claim.amountPesos);
    } catch (err) {
        console.error('PayMongo refund request threw:', err);
        return { kind: 'error', httpStatus: 502, message: 'Could not reach PayMongo. Please try again.' };
    }

    const { ok, data } = result;

    if (ok) {
        const refund = data?.data;
        const refundId = refund?.id || null;

        // PayMongo already finished the refund — no need to wait for the webhook.
        if (refund?.attributes?.status === 'succeeded') {
            try {
                await voidTicket(ticketRef, refundId);
                return { kind: 'refunded', refundId };
            } catch (err) {
                // The webhook will still void it; don't fail a refund that worked.
                console.error('refund-ticket: could not void after succeeded refund:', err);
            }
        }
        return { kind: 'submitted', refundId };
    }

    console.error('PayMongo refund error:', data);

    const err = data?.errors?.[0];
    if (err?.code === 'parameter_above_maximum' || /remaining refundable value/i.test(err?.detail || '')) {
        try {
            if (await voidTicketIfRefunded(ticketRef, claim.paymentId)) {
                return { kind: 'already_refunded' };
            }
        } catch (healErr) {
            console.error('refund-ticket: self-heal check failed:', healErr);
        }
    }

    return { kind: 'error', httpStatus: 502, message: friendlyRefundErrorMessage(data) };
}

function outcomeMessage(outcome, submittedMessage) {
    if (outcome.kind === 'refunded') return 'Refund completed. The ticket is now voided.';
    if (outcome.kind === 'already_refunded') return 'This payment was already refunded on PayMongo. The ticket is now marked Void.';
    return submittedMessage;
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

    // ---- Authenticate the caller (shared by every action) ----
    const authHeader = req.headers.authorization || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;

    if (!idToken) {
        res.status(401).json({ status: 'error', message: 'Not authorized' });
        return;
    }

    let decodedToken;
    try {
        decodedToken = await auth.verifyIdToken(idToken);
    } catch (err) {
        res.status(401).json({ status: 'error', message: 'Not authorized' });
        return;
    }

    const uid = decodedToken.uid;
    const eventId = String(req.body?.eventId || '').trim();
    const ticketCode = String(req.body?.ticketCode || '').trim();
    const action = String(req.body?.action || 'request').trim();

    if (!eventId || !ticketCode) {
        res.status(400).json({ status: 'error', message: 'eventId and ticketCode are required' });
        return;
    }

    if (!['request', 'approve', 'reject'].includes(action)) {
        res.status(400).json({ status: 'error', message: 'Invalid action' });
        return;
    }

    const ticketRef = db.collection('events').doc(eventId).collection('tickets').doc(ticketCode);

    // =========================================================
    // ADMIN FLOW — "approve" / "reject"
    // =========================================================
    if (action === 'approve' || action === 'reject') {
        // The 6-digit code must have been completed for THIS sign-in session.
        if (decodedToken.otpAuthTime == null || decodedToken.otpAuthTime !== decodedToken.auth_time) {
            res.status(403).json({ status: 'error', message: 'Please complete the verification code step first.' });
            return;
        }

        let callerSnap;
        try {
            callerSnap = await db.collection('users').doc(uid).get();
        } catch (err) {
            console.error('refund-ticket: failed to look up caller role:', err);
            res.status(500).json({ status: 'error', message: 'Server error, try again' });
            return;
        }

        if (!callerSnap.exists || callerSnap.data().role !== 'admin') {
            res.status(403).json({ status: 'error', message: 'Only admins can do this' });
            return;
        }

        try {
            if (action === 'reject') {
                const claim = await db.runTransaction(async (tx) => {
                    const snap = await tx.get(ticketRef);
                    if (!snap.exists) {
                        return { ok: false, httpStatus: 404, message: 'Ticket not found' };
                    }
                    const ticket = snap.data();

                    if (ticket.status !== 'issued') {
                        return { ok: false, httpStatus: 409, message: 'This ticket is not pending a refund.' };
                    }
                    if (!ticket.refundRequestedAt) {
                        return { ok: false, httpStatus: 409, message: 'This ticket has no pending refund request.' };
                    }

                    tx.update(ticketRef, {
                        refundRequestedAt: FieldValue.delete(),
                        refundRejectedAt: FieldValue.serverTimestamp(),
                        refundRejectedBy: uid,
                    });

                    return { ok: true };
                });

                if (!claim.ok) {
                    res.status(claim.httpStatus).json({ status: 'error', message: claim.message });
                    return;
                }

                res.status(200).json({ status: 'success', message: 'Refund request rejected. The ticket stays valid.' });
                return;
            }

            // action === 'approve'
            const claim = await db.runTransaction(async (tx) => {
                const snap = await tx.get(ticketRef);
                if (!snap.exists) {
                    return { ok: false, httpStatus: 404, message: 'Ticket not found' };
                }
                const ticket = snap.data();

                if (ticket.status === 'void') {
                    return { ok: false, httpStatus: 409, message: 'This ticket has already been refunded.' };
                }
                if (ticket.status === 'used') {
                    return { ok: false, httpStatus: 409, message: "This ticket has already been checked in and can't be refunded." };
                }
                if (ticket.status !== 'issued') {
                    return { ok: false, httpStatus: 409, message: 'This ticket is not eligible for a refund.' };
                }
                if (!ticket.paymentId) {
                    return { ok: false, httpStatus: 400, message: 'This ticket has no associated payment to refund.' };
                }
                if (!(Number(ticket.amount) > 0)) {
                    return { ok: false, httpStatus: 400, message: 'This ticket has no recorded payment amount to refund.' };
                }

                // Remember whether a student request already existed, so a
                // failed PayMongo call only undoes what THIS click added
                // (otherwise a direct admin refund that fails would leave a
                // fake "Refund Requested" behind).
                const hadPriorRequest = !!ticket.refundRequestedAt;

                tx.update(ticketRef, {
                    refundRequestedAt: ticket.refundRequestedAt || FieldValue.serverTimestamp(),
                    refundApprovedAt: FieldValue.serverTimestamp(),
                    refundApprovedBy: uid,
                });

                return {
                    ok: true,
                    paymentId: ticket.paymentId,
                    amountPesos: Number(ticket.amount),
                    hadPriorRequest,
                };
            });

            if (!claim.ok) {
                res.status(claim.httpStatus).json({ status: 'error', message: claim.message });
                return;
            }

            const outcome = await processRefund(ticketRef, claim);

            if (outcome.kind === 'error') {
                const rollback = {
                    refundApprovedAt: FieldValue.delete(),
                    refundApprovedBy: FieldValue.delete(),
                };
                if (!claim.hadPriorRequest) rollback.refundRequestedAt = FieldValue.delete();
                await ticketRef.update(rollback);

                res.status(outcome.httpStatus).json({ status: 'error', message: outcome.message });
                return;
            }

            res.status(200).json({
                status: 'success',
                message: outcomeMessage(
                    outcome,
                    'Refund approved and sent to PayMongo. The ticket will show as Voided once confirmed.'
                ),
                refundId: outcome.refundId || null,
            });
        } catch (err) {
            console.error('refund-ticket (admin action) failed:', err);
            res.status(500).json({ status: 'error', message: 'Server error, try again' });
        }
        return;
    }

    // =========================================================
    // STUDENT FLOW — "request"
    // =========================================================
    if (decodedToken.otpAuthTime == null || decodedToken.otpAuthTime !== decodedToken.auth_time) {
        res.status(403).json({ status: 'error', message: 'Please complete the verification code step first.' });
        return;
    }

    try {
        // Look up + validate + claim the ticket inside one transaction so a
        // double-click can't slip two refund requests through.
        const claim = await db.runTransaction(async (tx) => {
            const snap = await tx.get(ticketRef);

            if (!snap.exists) {
                return { ok: false, httpStatus: 404, message: 'Ticket not found' };
            }

            const ticket = snap.data();

            if (ticket.uid !== uid) {
                // Same "don't leak existence" posture as other owner checks
                // in this codebase — a mismatched owner just looks like
                // "not found" here.
                return { ok: false, httpStatus: 404, message: 'Ticket not found' };
            }

            if (ticket.status === 'void') {
                return { ok: false, httpStatus: 409, message: 'This ticket has already been refunded.' };
            }

            if (ticket.status === 'used') {
                return { ok: false, httpStatus: 409, message: "This ticket has already been checked in and can't be refunded." };
            }

            if (ticket.status !== 'issued') {
                return { ok: false, httpStatus: 409, message: 'This ticket is not eligible for a refund.' };
            }

            if (!ticket.paymentId) {
                // No PayMongo payment on record — e.g. a free ticket issued
                // via get-ticket.js's direct path. Nothing to refund.
                return { ok: false, httpStatus: 400, message: 'This ticket has no associated payment to refund.' };
            }

            if (!(Number(ticket.amount) > 0)) {
                return { ok: false, httpStatus: 400, message: 'This ticket has no recorded payment amount to refund.' };
            }

            // Approval mode: just record the request. A second request while
            // one is already waiting is refused, since nothing is in flight.
            if (STUDENT_REFUNDS_NEED_APPROVAL) {
                if (ticket.refundRequestedAt) {
                    return { ok: false, httpStatus: 409, message: 'Your refund request is already waiting for admin review.' };
                }
                tx.update(ticketRef, { refundRequestedAt: FieldValue.serverTimestamp() });
                return { ok: true, pendingOnly: true };
            }

            const lastRequestedMs = ticket.refundRequestedAt?.toMillis ? ticket.refundRequestedAt.toMillis() : 0;
            if (lastRequestedMs && Date.now() - lastRequestedMs < REFUND_REQUEST_COOLDOWN_MS) {
                return {
                    ok: false,
                    httpStatus: 409,
                    message: 'A refund for this ticket is already being processed. Please wait a few minutes.',
                };
            }

            tx.update(ticketRef, { refundRequestedAt: FieldValue.serverTimestamp() });

            return { ok: true, paymentId: ticket.paymentId, amountPesos: Number(ticket.amount) };
        });

        if (!claim.ok) {
            res.status(claim.httpStatus).json({ status: 'error', message: claim.message });
            return;
        }

        if (claim.pendingOnly) {
            res.status(200).json({
                status: 'success',
                message: 'Refund request submitted. An admin will review it shortly.',
            });
            return;
        }

        const outcome = await processRefund(ticketRef, claim);

        if (outcome.kind === 'error') {
            // Roll back the cooldown claim so the user isn't locked out for
            // 2 minutes over a refund that never actually started.
            await ticketRef.update({ refundRequestedAt: FieldValue.delete() });

            res.status(outcome.httpStatus).json({ status: 'error', message: outcome.message });
            return;
        }

        res.status(200).json({
            status: 'success',
            message: outcomeMessage(
                outcome,
                'Refund requested. Your ticket will update automatically once the refund is confirmed.'
            ),
            refundId: outcome.refundId || null,
        });
    } catch (err) {
        console.error('refund-ticket failed:', err);
        res.status(500).json({ status: 'error', message: 'Server error, try again' });
    }
};