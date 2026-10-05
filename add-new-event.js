import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import "./sidebar-scroll.js";
import {
  auth,
  db,
  onAuthStateChanged,
  collection,
  query,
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
const descriptionInput = document.getElementById('eventDescription');
const eventTypeInput = document.getElementById('eventType');
const descCharCount = document.getElementById('descCharCount');
const dateInput = document.getElementById('eventDate');
const endTimeInput = document.getElementById('eventEndTime'); // optional — same calendar day as eventDate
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

// --- Description word/char counter -------------------------------------
// The event details card's tightest layout (desktop side panel, 280px
// wide / ~232px usable) clamps to 4 lines around ~120-150 characters,
// which is roughly 20-25 words. The textarea's maxlength="150" enforces
// the hard character cap; this just gives the admin live feedback on
// both word count and character count while they type, so they can aim
// for the 20-25 word sweet spot rather than just hitting the wall.
function countWords(text) {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function updateDescCount() {
  if (!descriptionInput || !descCharCount) return;
  const text = descriptionInput.value;
  const words = countWords(text);
  const chars = text.length;
  const maxChars = descriptionInput.maxLength > 0 ? descriptionInput.maxLength : 150;
  descCharCount.textContent = `${words} word${words === 1 ? '' : 's'} · ${chars} / ${maxChars} characters`;
  // Gentle nudge past the 25-word sweet spot, without blocking typing —
  // the maxlength attribute already enforces the hard character ceiling.
  descCharCount.style.color = words > 25 ? 'var(--danger, #c0392b)' : 'var(--text-muted)';
}

if (descriptionInput) {
  descriptionInput.addEventListener('input', updateDescCount);
  updateDescCount(); // initialize on load
}
// -------------------------------------------------------------------------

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
  descriptionInput.value = ev.description || '';
  if (eventTypeInput) eventTypeInput.value = ev.eventType === 'concert' ? 'concert' : 'standard';
  updateDescCount(); // reflect the loaded description's word/char count immediately
  venueInput.value = ev.venue || '';
  capacityInput.value = ev.capacity ?? '';
  priceInput.value = ev.price ?? '';

  if (ev.eventDate && ev.eventDate.toDate) {
    const d = ev.eventDate.toDate();
    dateInput.value = toDateInputValue(d);
    const hasTime = d.getHours() !== 0 || d.getMinutes() !== 0;
    document.getElementById('eventTime').value = hasTime ? toTimeInputValue(d) : '';
  }

  // End time is stored as a full Timestamp but the form only has a
  // single date field, so we just pull the time-of-day portion back out
  // and assume it lands on the same calendar day as the start.
  if (endTimeInput && ev.eventEndDate && ev.eventEndDate.toDate) {
    endTimeInput.value = toTimeInputValue(ev.eventEndDate.toDate());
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

[titleInput, dateInput, venueInput, capacityInput, priceInput, eventTypeInput].filter(Boolean).forEach(el => {
  el.addEventListener('input', updateSummary);
  el.addEventListener('change', updateSummary);
});
if (endTimeInput) {
  endTimeInput.addEventListener('input', updateSummary);
  endTimeInput.addEventListener('change', updateSummary);
}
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
  existingImageUrl = null;
});

// --- Banner picker popup -----------------------------------------------
const bannerModal = document.getElementById('bannerModal');
const bmZone = document.getElementById('bmZone');
const bmBrowse = document.getElementById('bmBrowse');
const bmFileInput = document.getElementById('bmFileInput');
const bmPreview = document.getElementById('bmPreview');
const bmError = document.getElementById('bmError');
const bmUse = document.getElementById('bmUse');
const bannerDrop = document.querySelector('.banner-drop');

const BM_MAX_BYTES = 5 * 1024 * 1024;
let bmSelectedFile = null;
let bmPreviewUrl = null;

function bmShowError(msg) {
  bmError.textContent = msg;
  bmError.classList.toggle('is-visible', !!msg);
}

function openBannerModal() {
  bmShowError('');
  bannerModal.classList.add('is-open');
}

function closeBannerModal() {
  bannerModal.classList.remove('is-open');
  bmSelectedFile = null;
  bmFileInput.value = '';
  bmUse.disabled = true;
  bmPreview.style.backgroundImage = '';
  bmPreview.classList.remove('is-visible');
  bmShowError('');
  if (bmPreviewUrl) { URL.revokeObjectURL(bmPreviewUrl); bmPreviewUrl = null; }
}

function bmHandleFile(file) {
  bmShowError('');
  bmUse.disabled = true;
  if (!file) return;

  if (!['image/png', 'image/jpeg'].includes(file.type)) {
    bmShowError('Please choose a PNG or JPG image.');
    return;
  }
  if (file.size > BM_MAX_BYTES) {
    bmShowError('That image is over 5MB. Please pick a smaller one.');
    return;
  }

  bmSelectedFile = file;
  if (bmPreviewUrl) URL.revokeObjectURL(bmPreviewUrl);
  bmPreviewUrl = URL.createObjectURL(file);
  bmPreview.style.backgroundImage = `url('${bmPreviewUrl}')`;
  bmPreview.classList.add('is-visible');
  bmUse.disabled = false;
}

// 1) Banner box opens the popup instead of the native file dialog
if (bannerDrop) {
  bannerDrop.addEventListener('click', (e) => {
    e.preventDefault(); // stops the <label for="eventBanner"> from opening the OS picker
    if (bannerInput.disabled) return;
    openBannerModal();
  });
}

// 2) Browse + drag & drop inside the popup
bmBrowse.addEventListener('click', () => bmFileInput.click());
bmFileInput.addEventListener('change', () => bmHandleFile(bmFileInput.files[0]));

['dragenter', 'dragover'].forEach(evt =>
  bmZone.addEventListener(evt, (e) => { e.preventDefault(); bmZone.classList.add('is-dragover'); }));
['dragleave', 'drop'].forEach(evt =>
  bmZone.addEventListener(evt, (e) => { e.preventDefault(); bmZone.classList.remove('is-dragover'); }));
bmZone.addEventListener('drop', (e) => bmHandleFile(e.dataTransfer.files[0]));

// 3) "Use this image" -> put the file into the real input, reuse existing preview/upload logic
bmUse.addEventListener('click', () => {
  if (!bmSelectedFile) return;
  const dt = new DataTransfer();
  dt.items.add(bmSelectedFile);
  bannerInput.files = dt.files;
  bannerInput.dispatchEvent(new Event('change'));
  closeBannerModal();
});

// 4) Close actions
document.getElementById('bmClose').addEventListener('click', closeBannerModal);
document.getElementById('bmCancel').addEventListener('click', closeBannerModal);
bannerModal.addEventListener('click', (e) => { if (e.target === bannerModal) closeBannerModal(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && bannerModal.classList.contains('is-open')) closeBannerModal();
});
// ---------------------------------------------------------------------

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

  const startTimeInput = document.getElementById('eventTime');
  const startTimeVal = document.getElementById('eventTime')?.value;
  if (startTimeInput && !startTimeInput.value) {
    valid = false;
    startTimeInput.closest('.field')?.classList.add('has-error');
  }
  // 12:00 AM is midnight at the end of the event day, so it is valid
  // after a daytime start and is stored on the following calendar day.
  const overnightEnd = endTimeInput?.value === '00:00';
  if (endTimeInput && (!endTimeInput.value || (startTimeVal && endTimeInput.value <= startTimeVal && !overnightEnd))) {
    valid = false;
    endTimeInput.closest('.field')?.classList.add('has-error');
  }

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

  // Midnight is the end of the event day, so store it as the next day's
  // midnight. This lets venue occupancy compare the full time interval.
  const eventEndDateTime = dateInput.value && endTimeInput && endTimeInput.value
    ? new Date(`${dateInput.value}T${endTimeInput.value}:00`)
    : null;
  if (eventEndDateTime && endTimeInput.value === '00:00') {
    eventEndDateTime.setDate(eventEndDateTime.getDate() + 1);
  }

  // Always lowercase — 'draft' | 'upcoming' | 'closed' — to match the
  // enum enforced in firestore.rules and the calendar's status lookup.
  const finalStatus = (status || (checkedStatus ? checkedStatus.value : 'draft')).toLowerCase();

  return {
    name: titleInput.value.trim(),
    description: descriptionInput.value.trim(),
    eventType: eventTypeInput?.value === 'concert' ? 'concert' : 'standard',
    eventDate: eventDateTime,
    eventEndDate: eventEndDateTime,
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

  // Validation failure used to just return silently — the button looked
  // completely dead. Now it tells the user why and jumps to the first
  // invalid field.
  if (!validate()) {
    showStatus('error', 'Please fill in the highlighted fields before saving.');
    const firstError = form.querySelector('.field.has-error');
    if (firstError) firstError.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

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
  handleFormSubmit();
});

updateSummary();