import {
  auth,
  db,
  onAuthStateChanged,
  collection,
  query,
  where,
  orderBy,
  limit,
  onSnapshot
} from './firebase-config.js';

const loadingState = document.getElementById('loadingState');
const timeoutState = document.getElementById('timeoutState');
const ticketState = document.getElementById('ticketState');
const saveTicketBtn = document.getElementById('saveTicketBtn');

const params = new URLSearchParams(window.location.search);
const eventId = params.get('eventId');

// How long to wait for the webhook to write the ticket before telling
// the user it's taking longer than usual. The webhook itself usually
// fires within a second or two of PayMongo confirming the payment.
const TIMEOUT_MS = 20000;

let unsubscribe = null;
let timeoutHandle = null;

// Holds the generated ticket image once built, so the Save button can
// reuse it without redrawing the canvas on every click.
let pendingTicketFile = null;

function showTimeout() {
  loadingState.style.display = 'none';
  timeoutState.style.display = 'flex';
}

function renderTicket(ticket) {
  clearTimeout(timeoutHandle);
  if (unsubscribe) unsubscribe();

  document.getElementById('ticketEventName').textContent = ticket.eventName || 'Event';
  const eventDate = ticket.eventDate?.toDate ? ticket.eventDate.toDate() : null;
  const eventDateLabel = eventDate
    ? eventDate.toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })
    : (ticket.eventDate || 'Date TBA');
  document.getElementById('ticketDate').querySelector('span').textContent = eventDateLabel;
  document.getElementById('ticketVenue').querySelector('span').textContent = ticket.venue || 'Venue TBA';
  document.getElementById('ticketAttendee').querySelector('span').textContent = ticket.attendeeName || 'Guest';

  const amount = Number(ticket.amount || 0);
  document.getElementById('ticketAmount').textContent =
    `₱${amount.toLocaleString('en-PH', { minimumFractionDigits: 2 })}`;

  const paidDate = ticket.createdAt?.toDate ? ticket.createdAt.toDate() : new Date();
  const paidOnLabel = paidDate.toLocaleString('en-PH', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  document.getElementById('ticketPaidOn').textContent = paidOnLabel;

  document.getElementById('ticketIdValue').textContent = ticket.ticketCode || '—';

  loadingState.style.display = 'none';
  timeoutState.style.display = 'none';
  ticketState.style.display = 'flex';

  prepareAndSaveTicket({
    eventName: ticket.eventName || 'Event',
    eventDateLabel,
    venue: ticket.venue || 'Venue TBA',
    attendeeName: ticket.attendeeName || 'Guest',
    ticketCode: ticket.ticketCode || '—',
    amountLabel: document.getElementById('ticketAmount').textContent,
    paidOnLabel,
    qrImageUrl: ticket.qrImageUrl || '',
  });
}

function watchForTicket(uid) {
  if (!eventId) {
    showTimeout();
    return;
  }

  const ticketsRef = collection(db, 'events', eventId, 'tickets');
  const q = query(
    ticketsRef,
    where('uid', '==', uid),
    orderBy('createdAt', 'desc'),
    limit(1)
  );

  timeoutHandle = setTimeout(showTimeout, TIMEOUT_MS);

  unsubscribe = onSnapshot(
    q,
    (snapshot) => {
      if (!snapshot.empty) {
        renderTicket(snapshot.docs[0].data());
      }
    },
    (err) => {
      console.error('Failed to watch ticket:', err);
      showTimeout();
    }
  );
}

onAuthStateChanged(auth, (user) => {
  if (!user) {
    window.location.href = `login.html?next=my-tickets.html`;
    return;
  }
  watchForTicket(user.uid);
});

// ==================== TICKET IMAGE: BUILD, AUTO-DOWNLOAD, SHARE FALLBACK ====================

// iOS/iPadOS Safari doesn't reliably honor the <a download> attribute —
// instead of saving the file, it often just navigates to the blob URL.
// Since prepareAndSaveTicket() runs automatically (no user click), that
// would silently replace this whole payment-success page with a raw PNG
// right after a successful payment. So the automatic download is skipped
// on iOS; the visible "Save Ticket to Device" button below still lets
// the user save it manually via the Share Sheet (navigator.share),
// which iOS handles correctly.
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent);

async function prepareAndSaveTicket(data) {
  try {
    const canvas = await buildTicketCanvas(data);
    const blob = await canvasToBlob(canvas);
    const filename = `OLLC-Ticket-${data.ticketCode}.png`;

    pendingTicketFile = { blob, filename };

    if (!isIOS) {
      triggerAnchorDownload(blob, filename);
    }

    if (saveTicketBtn) {
      saveTicketBtn.style.display = 'inline-flex';
    }
  } catch (err) {
    console.error('Failed to prepare ticket image:', err);
  }
}

if (saveTicketBtn) {
  saveTicketBtn.addEventListener('click', async () => {
    if (!pendingTicketFile) return;
    const { blob, filename } = pendingTicketFile;

    if (navigator.canShare && navigator.share) {
      const file = new File([blob], filename, { type: 'image/png' });
      if (navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({
            files: [file],
            title: 'OLLC EventPass Ticket',
            text: 'Your event ticket — save this to your device.',
          });
          return;
        } catch (err) {
          if (err.name === 'AbortError') return;
          console.error('Share failed, falling back to direct download:', err);
        }
      }
    }

    triggerAnchorDownload(blob, filename);
  });
}

function buildTicketCanvas(data) {
  return new Promise(async (resolve, reject) => {
    try {
      if (document.fonts && document.fonts.ready) {
        await document.fonts.ready;
      }

      const width = 640;
      const height = 920;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);

      ctx.fillStyle = '#0c1374';
      ctx.fillRect(0, 0, width, 84);
      ctx.fillStyle = '#ffffff';
      ctx.font = '600 14px Inter, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('OLLC EVENTPASS · TICKET', 28, 34);
      ctx.font = '700 15px Inter, sans-serif';
      ctx.fillText('PAYMENT RECEIVED', 28, 58);

      ctx.fillStyle = '#0c1d3a';
      ctx.font = '700 30px "Space Grotesk", Inter, sans-serif';
      const nameBottomY = wrapText(ctx, data.eventName, 28, 140, width - 56, 36);

      ctx.font = '500 16px Inter, sans-serif';
      ctx.fillStyle = '#475569';
      let y = nameBottomY + 30;
      const metaLines = [
        `Date: ${data.eventDateLabel}`,
        `Venue: ${data.venue}`,
        `Attendee: ${data.attendeeName}`,
        `Payment method: GCash`,
        `Paid on: ${data.paidOnLabel}`,
        `Amount paid: ${data.amountLabel}`,
      ];
      metaLines.forEach((line) => {
        ctx.fillText(line, 28, y);
        y += 26;
      });

      y += 12;
      ctx.fillStyle = '#f1f5fb';
      ctx.fillRect(28, y, width - 56, 56);
      ctx.fillStyle = '#0f3bcb';
      ctx.font = '700 12px Inter, sans-serif';
      ctx.fillText('TICKET CODE', 44, y + 22);
      ctx.font = '600 18px "IBM Plex Mono", monospace';
      ctx.fillStyle = '#0c1d3a';
      ctx.fillText(data.ticketCode, 44, y + 44);
      y += 56 + 28;

      if (data.qrImageUrl) {
        try {
          const qrImg = await loadImage(data.qrImageUrl);
          const qrSize = 300;
          const qrX = (width - qrSize) / 2;
          ctx.drawImage(qrImg, qrX, y, qrSize, qrSize);
          y += qrSize + 24;
        } catch (qrErr) {
          console.error('Could not draw QR onto canvas (likely CORS):', qrErr);
          ctx.font = '500 14px Inter, sans-serif';
          ctx.fillStyle = '#94a3b8';
          ctx.fillText('QR code unavailable offline — open My Tickets when back online.', 28, y);
          y += 30;
        }
      }

      ctx.textAlign = 'center';
      ctx.fillStyle = '#64748b';
      ctx.font = '700 13px Inter, sans-serif';
      ctx.fillText('SCAN AT ENTRY', width / 2, y);

      resolve(canvas);
    } catch (err) {
      reject(err);
    }
  });
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('canvas.toBlob returned null'));
    }, 'image/png');
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function triggerAnchorDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
  const words = String(text).split(' ');
  let line = '';
  for (let n = 0; n < words.length; n++) {
    const testLine = line + words[n] + ' ';
    if (ctx.measureText(testLine).width > maxWidth && n > 0) {
      ctx.fillText(line, x, y);
      line = words[n] + ' ';
      y += lineHeight;
    } else {
      line = testLine;
    }
  }
  ctx.fillText(line, x, y);
  return y + lineHeight;
}