// Show/hide password toggle.
// Any element with class "login__toggle-password" and a data-target="<input id>"
// will flip that input between type="password" and type="text".
document.querySelectorAll('.login__toggle-password').forEach((icon) => {
  const input = document.getElementById(icon.dataset.target);
  if (!input) return;

  function toggle() {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    icon.classList.toggle('fa-eye', !show);
    icon.classList.toggle('fa-eye-slash', show);
    icon.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  }

  icon.addEventListener('click', toggle);
  icon.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle();
    }
  });
});