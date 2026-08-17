// venues.js
// Handles search + status filtering for the Venues grid, and wires up
// the same account/log-out chrome used on admin-dashboard.js.

document.addEventListener('DOMContentLoaded', () => {
  const searchInput = document.getElementById('venueSearch');
  const tagChips = document.querySelectorAll('.tag-filter .tag-chip');
  const venueCards = document.querySelectorAll('.venue-card');
  const venueGrid = document.querySelector('.venue-grid');

  let activeStatus = 'all';
  let searchTerm = '';

  function applyFilters() {
    let visibleCount = 0;

    venueCards.forEach((card) => {
      const name = (card.dataset.name || '').toLowerCase();
      const status = card.dataset.status || '';

      const matchesSearch = name.includes(searchTerm);
      const matchesStatus = activeStatus === 'all' || status === activeStatus;
      const visible = matchesSearch && matchesStatus;

      card.style.display = visible ? '' : 'none';
      if (visible) visibleCount += 1;
    });

    let emptyState = venueGrid?.querySelector('.venue-empty');
    if (visibleCount === 0) {
      if (!emptyState) {
        emptyState = document.createElement('div');
        emptyState.className = 'venue-empty';
        emptyState.textContent = 'No venues match your search or filter.';
        venueGrid?.appendChild(emptyState);
      }
    } else if (emptyState) {
      emptyState.remove();
    }
  }

  searchInput?.addEventListener('input', (e) => {
    searchTerm = e.target.value.trim().toLowerCase();
    applyFilters();
  });

  tagChips.forEach((chip) => {
    chip.addEventListener('click', () => {
      tagChips.forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      activeStatus = chip.dataset.filter || 'all';
      applyFilters();
    });
  });

  // Row-level actions (placeholder wiring — connect to real handlers as needed)
  document.querySelectorAll('.venue-actions [data-action="edit"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const card = btn.closest('.venue-card');
      alert(`Edit venue: ${card?.dataset.name || ''}`);
    });
  });

  document.querySelectorAll('.venue-actions [data-action="view"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const card = btn.closest('.venue-card');
      alert(`View venue: ${card?.dataset.name || ''}`);
    });
  });

  document.getElementById('addVenueBtn')?.addEventListener('click', () => {
    alert('Open the Add Venue form/modal here.');
  });

  document.getElementById('exportVenuesBtn')?.addEventListener('click', () => {
    alert('Export venues to CSV.');
  });

  // Shared sidebar footer behavior (matches admin-dashboard.js pattern)
  document.getElementById('logoutBtn')?.addEventListener('click', () => {
    alert('Log out.');
  });
});