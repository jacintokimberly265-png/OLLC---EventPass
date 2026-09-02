import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import "./sidebar-scroll.js";
import {
  auth,
  db,
  onAuthStateChanged,
  collection,
  query,
  where,
  orderBy,
  getDocs,
  doc,
  getDoc,
  addDoc,
  updateDoc,
  serverTimestamp,
} from "./firebase-config.js";

const form = document.getElementById('addEventForm');

const titleInput = document.getElementById('eventTitle');
const dateInput = document.getElementById('eventDate');
const venueInput = document.getElementById('eventVenue');
const capacityInput = document.getElementById('eventCapacity');
const priceInput = document.getElementById('eventPrice');
const bannerInput = document.getElementById('eventBanner');
const bannerPreview = document.getElementById('bannerPreview');
const bannerDropText = document.getElementById('bannerDropText');

const sumTitle = document.getElementById('sumTitle');
const sumDate = document.getElementById('sumDate');
const sumVenue = document.getElementById('sumVenue');
const sumCapacity = document.getElementById('sumCapacity');
const sumPrice = document.getElementById('sumPrice');
const sumStatus = document.getElementById('sumStatus');

const saveDraftBtn = document.getElementById('saveDraftBtn');
const publishBtn = document.getElementById('publishBtn');
const statusMsg = document.getElementById('formStatusMsg');
const pageHeading = document.getElementById('pageHeading');
const pageSubheading = document.getElementById('pageSubheading');

// --- Edit mode ---------------------------------------------------------
// If ?id=<docId> is present, this page edits that existing /events doc
// instead of creating a new one. Everything below (auth guard, summary,
// validation, banner upload) is shared between the two modes; only
// loadExistingEvent() and the branch inside handleFormSubmit() differ.
const params = new URLSearchParams(window.location.search);
const editId = params.get('id');
let existingImageUrl = null; // banner URL already on the doc, kept unless a new file is chosen

if (editId) {
  pageHeading.textContent = 'Edit Event';
  pageSubheading.textContent = 'Update the details below and save your changes.';
  publishBtn.innerHTML = '<i class="fa-solid fa-check"></i> Save Changes';
  saveDraftBtn.textContent = 'Save as Draft';
}
// ---------------------------------------------------------------------

// --- Auth guard -----------------------------------------------------
// /events writes require isAdmin() per firestore.rules (role == 'admin'
// on the caller's users/{uid} doc). Gate the form on that before
// allowing any save attempt, so users see a clear message instead of a
// raw "permission-denied" from Firestore.
//
// This page has its own onAuthStateChanged flow (rather than
// admin-guard.js's protectAdminPage) because it also enforces a
// same-session OTP check that the shared guard doesn't do. The sidebar
// widgets (season capacity, admin name) don't depend on that OTP step,
// so they're initialized as soon as the role check passes, not gated
// behind it.
let currentUser = null;
setFormEnabled(false);
showStatus('info', 'Checking your admin access...');

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    try {
      sessionStorage.removeItem('adminDisplayName');
    } catch (error) {
      // Storage blocked/unavailable — nothing to clean up.
    }
    showStatus('error', 'You must be signed in as an admin to add events.');
    setTimeout(() => { window.location.href = 'login.html'; }, 1200);
    return;
  }

  try {
    const userSnap = await getDoc(doc(db, 'users', user.uid));
    const userData = userSnap.exists() ? userSnap.data() : null;
    const role = userData ? userData.role : null;

    if (role !== 'admin') {
      try {
        sessionStorage.removeItem('adminDisplayName');
      } catch (error) {
        // Storage blocked/unavailable — nothing to clean up.
      }
      showStatus('error', "Your account doesn't have admin access to add events.");
      setFormEnabled(false);
      return;
    }

    // Same cache key used by admin-guard.js, so the sidebar name painted
    // from sessionStorage stays correct whether the admin lands here
    // first or on a page that uses protectAdminPage().
    try {
      sessionStorage.setItem('adminDisplayName', user.email);
    } catch (error) {
      // Storage blocked/unavailable — sidebar label just won't be
      // pre-cached for the next page load.
    }
    const label = document.getElementById('adminNameLabel');
    if (label) label.textContent = user.email;

    // Sidebar widgets only need "signed in admin", not the OTP check
    // below — start them now so the sidebar doesn't sit on "Loading…"
    // while the rest of this page's stricter checks run.
    initSeasonCapacityWidget();

    // Populate the Venue dropdown from Firestore now too. Awaited so that
    // by the time loadExistingEvent() (edit mode) sets venueInput.value,
    // the real <option> list already exists and the match succeeds.
    await loadVenueOptions();

    const idTokenResult = await user.getIdTokenResult();
    const authTimeMs = idTokenResult.claims.auth_time
      ? idTokenResult.claims.auth_time * 1000
      : null;
    const lastLoginMs = userData.lastLogin ? userData.lastLogin.toMillis() : null;
    const CLOCK_SKEW_BUFFER_MS = 5000;

    const otpVerifiedThisSession =
      authTimeMs != null &&
      lastLoginMs != null &&
      lastLoginMs >= authTimeMs - CLOCK_SKEW_BUFFER_MS;

    if (!otpVerifiedThisSession) {
      showStatus('error', 'Please complete the verification code step before continuing.');
      setTimeout(() => { window.location.href = 'verify-otp.html'; }, 1200);
      return;
    }

    currentUser = user;

    if (editId) {
      await loadExistingEvent(editId);
    }

    statusMsg.style.display = 'none';
    setFormEnabled(true);
  } catch (err) {
    console.error('Failed to verify admin access:', err);
    showStatus('error', "Couldn't verify your admin access. Try refreshing the page.");
  }
});

// Populates the Venue <select> from the "venues" collection (managed on
// the Venues page — Add Venue there, not here). Replaces the "Loading
// venues…" placeholder option with a real disabled placeholder plus one
// <option> per venue, alphabetical by name (matches venues.js ordering).
async function loadVenueOptions() {
  const previousValue = venueInput.value;
  try {
    const venuesRef = collection(db, 'venues');
    const q = query(venuesRef, orderBy('name', 'asc'));
    const snapshot = await getDocs(q);

    venueInput.innerHTML = '';

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.disabled = true;
    placeholder.textContent = snapshot.empty ? 'No venues yet — add one on the Venues page' : 'Select a venue';
    placeholder.selected = true;
    venueInput.appendChild(placeholder);

    snapshot.forEach((docSnap) => {
      const v = docSnap.data();
      const name = v.name || 'Untitled Venue';
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      venueInput.appendChild(opt);
    });

    // Restore whatever was selected (e.g. from loadExistingEvent, or if
    // this ever gets called again) if that venue is still in the list.
    if (previousValue && [...venueInput.options].some(o => o.value === previousValue)) {
      venueInput.value = previousValue;
    }
  } catch (err) {
    console.error('Failed to load venues:', err);
    venueInput.innerHTML = '<option value="" disabled selected>Couldn\'t load venues — refresh the page</option>';
  }
}

function setFormEnabled(enabled) {
  form.querySelectorAll('input, textarea, select, button').forEach(el => {
    el.disabled = !enabled;
  });
}
// ---------------------------------------------------------------------

function toDateInputValue(d) {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}
function toTimeInputValue(d) {
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${min}`;
}

async function loadExistingEvent(id) {
  showStatus('info', 'Loading event...');
  const snap = await getDoc(doc(db, 'events', id));
  if (!snap.exists()) {
    showStatus('error', "This event couldn't be found. It may have been deleted.");
    setFormEnabled(false);
    return;
  }
  const ev = snap.data();

  titleInput.value = ev.name || '';
  document.getElementById('eventDescription').value = ev.description || '';
  venueInput.value = ev.venue || '';
  capacityInput.value = ev.capacity ?? '';
  priceInput.value = ev.price ?? '';

  if (ev.eventDate && ev.eventDate.toDate) {
    const d = ev.eventDate.toDate();
    dateInput.value = toDateInputValue(d);
    const hasTime = d.getHours() !== 0 || d.getMinutes() !== 0;
    document.getElementById('eventTime').value = hasTime ? toTimeInputValue(d) : '';
  }

  // Case-insensitive match against whatever's actually stored (handles
  // legacy docs saved before status was normalized to lowercase). This
  // form only has draft/upcoming toggles — a 'closed' doc has no matching
  // radio and will just keep whatever the default (draft) is, since
  // there's nowhere else for it to go here.
  const storedStatus = (ev.status || '').toLowerCase();
  const statusRadio = form.querySelector(`input[name="eventStatus"][value="${storedStatus === 'upcoming' ? 'upcoming' : 'draft'}"]`);
  if (statusRadio) statusRadio.checked = true;

  if (ev.image) {
    existingImageUrl = ev.image;
    bannerPreview.style.backgroundImage = `url('${ev.image}')`;
    bannerPreview.style.display = 'block';
    bannerDropText.textContent = 'Click to replace the banner image';
  }

  updateSummary();
}

function formatDate(value) {
  if (!value) return '—';
  const d = new Date(value + 'T00:00:00');
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function updateSummary() {
  sumTitle.textContent = titleInput.value.trim() || '—';
  sumDate.textContent = formatDate(dateInput.value);
  sumVenue.textContent = venueInput.value || '—';
  sumCapacity.textContent = capacityInput.value ? `${capacityInput.value} seats` : '—';
  sumPrice.textContent = priceInput.value !== '' ? `₱${Number(priceInput.value).toFixed(2)}` : '—';
  const checkedStatus = form.querySelector('input[name="eventStatus"]:checked');
  const statusLabel = checkedStatus ? checkedStatus.closest('.status-toggle').querySelector(`label[for="${checkedStatus.id}"]`).textContent : 'Draft';
  sumStatus.textContent = statusLabel;
}

[titleInput, dateInput, venueInput, capacityInput, priceInput].forEach(el => {
  el.addEventListener('input', updateSummary);
  el.addEventListener('change', updateSummary);
});
form.querySelectorAll('input[name="eventStatus"]').forEach(el => {
  el.addEventListener('change', updateSummary);
});

bannerInput.addEventListener('change', () => {
  const file = bannerInput.files && bannerInput.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  bannerPreview.style.backgroundImage = `url('${url}')`;
  bannerPreview.style.display = 'block';
  bannerDropText.textContent = 'Click to replace the banner image';
  // A freshly-picked file always wins over anything chosen from the
  // Media Library — clear that source so uploadBannerIfPresent() uses
  // this new file, not a stale library selection.
  existingImageUrl = null;
});

// ---------------------------------------------------------------------
// MEDIA LIBRARY PICKER
// Reuses the same Firestore "media" collection the Media page manages —
// picking an image here just points the event at that image's existing
// Cloudinary URL, no new upload. Selecting from here sets
// existingImageUrl directly, which uploadBannerIfPresent() already
// falls back to whenever no new file was chosen via the upload input.
// ---------------------------------------------------------------------
const chooseFromMediaBtn = document.getElementById('chooseFromMediaBtn');
const mediaPickerOverlay = document.getElementById('mediaPickerOverlay');
const mediaPickerGrid = document.getElementById('mediaPickerGrid');
const closeMediaPicker = document.getElementById('closeMediaPicker');

let mediaLibraryLoaded = false;

async function openMediaPicker() {
  mediaPickerOverlay.classList.add('show');
  if (mediaLibraryLoaded) return; // already fetched — no need to refetch every open

  try {
    const mediaRef = collection(db, 'media');
    const q = query(mediaRef, where('type', '==', 'image'), orderBy('date', 'desc'));
    const snapshot = await getDocs(q);

    if (snapshot.empty) {
      mediaPickerGrid.innerHTML = `<p class="empty-row">No images in your Media Library yet — upload one on the Media page first.</p>`;
      return;
    }

    mediaPickerGrid.innerHTML = snapshot.docs
      .map((docSnap) => {
        const f = docSnap.data();
        return `
          <div class="media-card" data-url="${f.secureUrl}" data-name="${f.name || ''}" style="cursor:pointer;">
            <div class="media-thumb" style="background-image:url('${f.secureUrl}'); background-size:cover; background-position:center;"></div>
            <div class="media-info">
              <div class="media-name">${f.name || 'Untitled'}</div>
            </div>
          </div>`;
      })
      .join('');

    mediaPickerGrid.querySelectorAll('.media-card').forEach((card) => {
      card.addEventListener('click', () => {
        const url = card.dataset.url;
        existingImageUrl = url;
        bannerInput.value = ''; // clear any picked file — library selection takes priority
        bannerPreview.style.backgroundImage = `url('${url}')`;
        bannerPreview.style.display = 'block';
        bannerDropText.textContent = 'Click to replace the banner image';
        mediaPickerOverlay.classList.remove('show');
      });
    });

    mediaLibraryLoaded = true;
  } catch (err) {
    console.error('Failed to load media library:', err);
    mediaPickerGrid.innerHTML = `<p class="empty-row">Couldn't load your Media Library. Please try again.</p>`;
  }
}

chooseFromMediaBtn.addEventListener('click', openMediaPicker);
closeMediaPicker.addEventListener('click', () => mediaPickerOverlay.classList.remove('show'));
mediaPickerOverlay.addEventListener('click', (e) => {
  if (e.target === mediaPickerOverlay) mediaPickerOverlay.classList.remove('show');
});

function clearErrors() {
  form.querySelectorAll('.field.has-error').forEach(f => f.classList.remove('has-error'));
}

function validate() {
  clearErrors();
  let valid = true;
  const required = [
    [titleInput, titleInput.value.trim() !== ''],
    [dateInput, dateInput.value !== ''],
    [venueInput, venueInput.value !== ''],
    [capacityInput, capacityInput.value !== '' && Number(capacityInput.value) > 0],
    [priceInput, priceInput.value !== '' && Number(priceInput.value) >= 0],
  ];
  required.forEach(([el, ok]) => {
    if (!ok) {
      valid = false;
      el.closest('.field').classList.add('has-error');
    }
  });
  return valid;
}

function showStatus(kind, text) {
  statusMsg.style.display = 'block';
  statusMsg.textContent = text;
  if (kind === 'error') {
    statusMsg.style.background = '#fdecea';
    statusMsg.style.color = '#c0392b';
  } else if (kind === 'success') {
    statusMsg.style.background = '#eafaf1';
    statusMsg.style.color = '#1e8449';
  } else {
    statusMsg.style.background = '#f1eefe';
    statusMsg.style.color = '#5a45e6';
  }
}

function setSaving(isSaving) {
  saveDraftBtn.disabled = isSaving;
  publishBtn.disabled = isSaving;
  saveDraftBtn.style.opacity = isSaving ? '0.6' : '1';
  publishBtn.style.opacity = isSaving ? '0.6' : '1';
  const label = editId ? 'Save Changes' : 'Publish Event';
  publishBtn.innerHTML = isSaving
    ? '<i class="fa-solid fa-spinner fa-spin"></i> Saving...'
    : `<i class="fa-solid fa-check"></i> ${label}`;
}

// Reads a File into a base64 data URI, e.g. "data:image/png;base64,..."
function fileToDataUri(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read the selected file'));
    reader.readAsDataURL(file);
  });
}

// Uploads the banner (if a new file was picked) via api/upload-image.js,
// which uploads to Cloudinary server-side using CLOUDINARY_API_SECRET —
// that secret can't touch the browser, so the client only ever talks to
// our own endpoint, authenticated with the same Firebase ID token used
// for Firestore. If no new file was picked, keep whatever image URL was
// already on the doc (relevant in edit mode).
async function uploadBannerIfPresent() {
  const file = bannerInput.files && bannerInput.files[0];
  if (!file) return existingImageUrl;

  const dataUri = await fileToDataUri(file);
  const idToken = await currentUser.getIdToken();

  const res = await fetch('/api/upload-image', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ image: dataUri, filename: file.name }),
  });

  const result = await res.json();

  if (!res.ok || result.status !== 'success') {
    throw new Error(result.message || 'Image upload failed');
  }

  return result.url; // Cloudinary secure_url
}

function collectEventData(status, imagePath) {
  const checkedStatus = form.querySelector('input[name="eventStatus"]:checked');

  // Combine the date + time inputs into a single JS Date. The Firestore
  // SDK converts a Date automatically into a Timestamp on write.
  const eventDateTime = dateInput.value
    ? new Date(`${dateInput.value}T${document.getElementById('eventTime').value || '00:00'}:00`)
    : null;

  // Always lowercase — 'draft' | 'upcoming' | 'closed' — to match the
  // enum enforced in firestore.rules and the calendar's status lookup.
  const finalStatus = (status || (checkedStatus ? checkedStatus.value : 'draft')).toLowerCase();

  return {
    name: titleInput.value.trim(),
    description: document.getElementById('eventDescription').value.trim(),
    eventDate: eventDateTime,
    venue: venueInput.value,
    price: Number(priceInput.value) || 0,
    status: finalStatus,
    image: imagePath,
    capacity: Number(capacityInput.value) || 0,
  };
}

async function handleFormSubmit(status) {
  if (!currentUser) {
    showStatus('error', 'You must be signed in as an admin to add events.');
    return;
  }
  if (!validate()) return;

  setSaving(true);
  showStatus('info', 'Saving event...');

  try {
    const imagePath = await uploadBannerIfPresent();
    const eventData = collectEventData(status, imagePath);

    if (editId) {
      eventData.updatedAt = serverTimestamp();
      await updateDoc(doc(db, 'events', editId), eventData);
    } else {
      eventData.createdAt = serverTimestamp();
      await addDoc(collection(db, 'events'), eventData);
    }

    showStatus('success', 'Event saved. Redirecting...');
    setTimeout(() => {
      window.location.href = 'view-all-events.html';
    }, 600);
  } catch (err) {
    console.error('Failed to save event:', err);
    showStatus('error', `Couldn't save the event: ${err.message || 'Unknown error'}`);
    setSaving(false);
  }
}

saveDraftBtn.addEventListener('click', () => {
  handleFormSubmit('draft');
});

form.addEventListener('submit', (e) => {
  e.preventDefault();
  handleFormSubmit('upcoming');
});

updateSummary();