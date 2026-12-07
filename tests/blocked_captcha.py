"""Headless check: what each auth form does when challenges.cloudflare.com is blocked.

Usage, from the repo root: python3 tests/blocked_captcha.py . 8000
(needs: pip install playwright && playwright install chromium)
Every row should show password_in_url=False. The "fake" rows should show one
auth call carrying fake-token; the "blocked" rows, none and a message.
Serves the site, stubs supabase-js (esm.sh) so nothing reaches the real project,
and either blocks Turnstile or stubs it with a fake widget.
"""
import functools, http.server, json, sys, threading
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright

site, port = sys.argv[1], int(sys.argv[2])
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
handler = functools.partial(Quiet, directory=site)
http.server.ThreadingHTTPServer.allow_reuse_address = True
srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{port}"

# Records every auth call the page makes, with the captcha token it passed.
SUPABASE_STUB = """
const calls = (window.__authCalls = []);
const ok = { data: {}, error: null };
export function createClient() {
  return {
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      getUser: async () => ({ data: { user: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signInWithPassword: async (a) => { calls.push(['signIn', a.options?.captchaToken ?? null]); return { data: {}, error: { message: 'stub' } }; },
      signUp: async (a) => { calls.push(['signUp', a.options?.captchaToken ?? null]); return ok; },
      resetPasswordForEmail: async (e, o) => { calls.push(['reset', o?.captchaToken ?? null]); return ok; },
      updateUser: async () => ok,
      signOut: async () => ok,
    },
    rpc: async () => ({ data: { total: 1 }, error: null }),
    from: () => ({ select() { return this; }, eq() { return this; }, maybeSingle: async () => ({ data: null, error: null }), single: async () => ({ data: null, error: null }) }),
  };
}
"""
FAKE_TURNSTILE = """
window.turnstile = {
  render(host, o) { host.textContent = '[fake widget]'; setTimeout(() => o.callback('fake-token'), 50); return 'w1'; },
  reset() {},
};
"""

FORMS = {
    "index.html": {"fill": {"#email": "a@example.com", "#password": "Sup3r-secret!"}},
    "request-access.html": {"fill": {"#full_name": "T", "#email": "a@example.com", "#password": "Sup3r-secret!",
                                     "#affiliation": "Lab", "#reason": "test"}},
    "forgot.html": {"fill": {"#email": "a@example.com"}},
}


def run(page_name, turnstile, supabase_ok=True):
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context()
        ctx.route("**/*", lambda r: r.abort() if not r.request.url.startswith(BASE) and
                  "esm.sh" not in r.request.url and "challenges.cloudflare.com" not in r.request.url
                  else r.fallback())
        if supabase_ok:
            ctx.route("https://esm.sh/**", lambda r: r.fulfill(status=200, content_type="application/javascript", body=SUPABASE_STUB))
        else:
            ctx.route("https://esm.sh/**", lambda r: r.abort("blockedbyclient"))
        if turnstile == "blocked":
            ctx.route("https://challenges.cloudflare.com/**", lambda r: r.abort("blockedbyclient"))
        else:
            ctx.route("https://challenges.cloudflare.com/**", lambda r: r.fulfill(status=200, content_type="application/javascript", body=FAKE_TURNSTILE))
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e).splitlines()[0]))
        page.goto(f"{BASE}/{page_name}")
        page.wait_for_timeout(1500)
        for sel, val in FORMS[page_name]["fill"].items():
            page.fill(sel, val)
        before = page.url
        page.click("button[type=submit]")
        page.wait_for_timeout(1500)
        after = page.url
        q = parse_qs(urlparse(after).query)
        shown = [t.strip() for t in page.locator(".error:not([hidden])").all_inner_texts() if t.strip()]
        calls = page.evaluate("window.__authCalls ?? null")
        b.close()
        return {
            "page": page_name, "turnstile": turnstile, "supabase_js": "ok" if supabase_ok else "blocked",
            "url_changed": after != before, "password_in_url": "password" in q, "query_keys": sorted(q),
            "auth_calls": calls, "messages": shown, "page_errors": errors,
        }


results = []
for name in FORMS:
    results.append(run(name, "blocked"))
for name in FORMS:
    results.append(run(name, "blocked", supabase_ok=False))
for name in FORMS:
    results.append(run(name, "fake"))
print(json.dumps(results, indent=1))
srv.shutdown()
