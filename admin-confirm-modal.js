// Shared styled confirm/alert modals for admin pages — replaces
// window.confirm()/window.alert() so admin dialogs match the app's look
// instead of the browser's default popup chrome. Same pattern as the
// student-facing modal in my-tickets.js, split out here since both
// tickets.js and registrations.js need it.

function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str ?? '';
    return div.innerHTML;
}

// Returns Promise<boolean> — true if the admin clicked OK/Confirm,
// false for Cancel, click-outside, or Escape.
export function showConfirmModal(message, options = {}) {
    const confirmLabel = options.confirmLabel || 'Confirm';
    const cancelLabel = options.cancelLabel || 'Cancel';
    const danger = options.danger !== false; // default true — void/refund is a destructive action

    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'admin-confirm-modal__overlay';

        overlay.innerHTML = `
            <div class="admin-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="adminConfirmModalMsg">
                <p class="admin-confirm-modal__message" id="adminConfirmModalMsg">${escapeHtml(message)}</p>
                <div class="admin-confirm-modal__actions">
                    <button type="button" class="admin-confirm-modal__btn admin-confirm-modal__btn--cancel">${escapeHtml(cancelLabel)}</button>
                    <button type="button" class="admin-confirm-modal__btn ${danger ? 'admin-confirm-modal__btn--danger' : 'admin-confirm-modal__btn--ok'}">${escapeHtml(confirmLabel)}</button>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);

        const cleanup = (result) => {
            overlay.remove();
            document.removeEventListener('keydown', onKeydown);
            resolve(result);
        };

        const onKeydown = (e) => {
            if (e.key === 'Escape') cleanup(false);
        };
        document.addEventListener('keydown', onKeydown);

        overlay.querySelector('.admin-confirm-modal__btn--cancel').addEventListener('click', () => cleanup(false));
        overlay.querySelector('.admin-confirm-modal__btn--danger, .admin-confirm-modal__btn--ok').addEventListener('click', () => cleanup(true));
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) cleanup(false);
        });

        overlay.querySelector('.admin-confirm-modal__btn--cancel').focus();
    });
}

// Returns Promise<void> — resolves once the admin dismisses the alert.
export function showAlertModal(message) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'admin-confirm-modal__overlay';

        overlay.innerHTML = `
            <div class="admin-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="adminAlertModalMsg">
                <p class="admin-confirm-modal__message" id="adminAlertModalMsg">${escapeHtml(message)}</p>
                <div class="admin-confirm-modal__actions">
                    <button type="button" class="admin-confirm-modal__btn admin-confirm-modal__btn--ok">OK</button>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);

        const cleanup = () => {
            overlay.remove();
            document.removeEventListener('keydown', onKeydown);
            resolve();
        };

        const onKeydown = (e) => {
            if (e.key === 'Escape' || e.key === 'Enter') cleanup();
        };
        document.addEventListener('keydown', onKeydown);

        overlay.querySelector('.admin-confirm-modal__btn--ok').addEventListener('click', cleanup);
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) cleanup();
        });

        overlay.querySelector('.admin-confirm-modal__btn--ok').focus();
    });
}