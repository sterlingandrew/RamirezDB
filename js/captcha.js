// Cloudflare Turnstile, which Supabase Auth checks on sign-in, sign-up and
// password reset once CAPTCHA is on (Authentication → Attack Protection).
//
// Each token works once: call reset() after every attempt, failed or not.
// With no site key configured this is a no-op and token() returns undefined,
// which Supabase accepts while CAPTCHA is off.
//
// mountCaptcha() never throws. If the Turnstile script can't load (blocked
// by an extension or network, or Cloudflare is down) or the widget reports an
// error, it shows a message in the widget's place and `problem()` returns that
// message, so the page can still attach its submit handler and explain why it
// won't send anything. Supabase refuses every auth request without a token, so
// there is nothing to gain by sending one anyway.
import { TURNSTILE_SITE_KEY } from './config.js';

const SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const LOAD_TIMEOUT_MS = 15000;

export const CAPTCHA_BLOCKED =
  'The security check couldn’t load, so this form can’t be sent. ' +
  'Check that a browser extension or network filter isn’t blocking ' +
  'challenges.cloudflare.com, then reload the page.';
export const CAPTCHA_ERROR =
  'The security check ran into a problem. Reload the page and try again.';
export const CAPTCHA_PENDING = 'Please complete the check above the button.';

let loading;

function load() {
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SRC;
    s.async = true;
    const timer = setTimeout(() => reject(new Error('Turnstile load timed out')), LOAD_TIMEOUT_MS);
    s.onload = () => {
      clearTimeout(timer);
      window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile missing'));
    };
    s.onerror = () => { clearTimeout(timer); reject(new Error('Turnstile blocked')); };
    document.head.append(s);
  });
  return loading;
}

function showProblem(host, message) {
  const p = document.createElement('p');
  p.className = 'error';
  p.setAttribute('role', 'alert');
  p.textContent = message;
  host.replaceChildren(p);
}

export async function mountCaptcha(host) {
  if (!TURNSTILE_SITE_KEY || !host) {
    return { required: false, token: () => undefined, problem: () => null, reset() {} };
  }

  let turnstile;
  try {
    turnstile = await load();
  } catch {
    // Said in the widget's place on load, then moved to the form's own error
    // line on submit, so it's never shown twice.
    showProblem(host, CAPTCHA_BLOCKED);
    return {
      required: true,
      token: () => undefined,
      problem: () => { host.replaceChildren(); return CAPTCHA_BLOCKED; },
      reset() {},
    };
  }

  let current;
  let failed = false;
  const id = turnstile.render(host, {
    sitekey: TURNSTILE_SITE_KEY,
    callback: (t) => { current = t; failed = false; },
    'expired-callback': () => { current = undefined; },
    'error-callback': () => { current = undefined; failed = true; },
  });
  return {
    required: true,
    token: () => current,
    // Why the form can't be sent yet, or null once there is a token.
    problem: () => current ? null : failed ? CAPTCHA_ERROR : CAPTCHA_PENDING,
    reset() { current = undefined; failed = false; turnstile.reset(id); },
  };
}
