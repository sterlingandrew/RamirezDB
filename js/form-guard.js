// Classic (non-module) script, loaded before each page's module on every page
// with a password or auth form. Keep it that way: it must run even when a
// module fails to load (Turnstile blocked by an ad blocker or a network,
// esm.sh down, a syntax error in a bundle).
//
// Without it, a form whose module never attached a submit handler falls back
// to the browser's native submit, which for these forms means reloading the
// page with the email and password in the URL: browser history, server logs,
// the Referer header. `method="post"` on the forms is the second layer.
//
// Each page module sets `form.dataset.ready = 'true'` once its own submit
// handler is attached. Until then this guard blocks the submit and says why.
(function () {
  var MESSAGE = 'This page didn’t finish loading, so nothing was sent. ' +
    'Reload the page and try again. If it keeps happening, check that a browser ' +
    'extension or network filter isn’t blocking challenges.cloudflare.com or esm.sh.';

  document.addEventListener('submit', function (event) {
    var form = event.target;
    if (!form || !form.matches || !form.matches('form[data-guard]')) return;
    if (form.dataset.ready === 'true') return; // the page's own handler takes it from here
    event.preventDefault();
    event.stopImmediatePropagation();
    var errorEl = form.querySelector('.error');
    if (errorEl) {
      errorEl.textContent = MESSAGE;
      errorEl.hidden = false;
    }
  }, true); // capture: runs before any handler a late-loading module adds
})();
