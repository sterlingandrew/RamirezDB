# RamirezDB

The Ramirez Lab's sea turtle sample database.

**Site:** https://ramirezlabuncw.github.io/RamirezDB/

Anyone can see the public statistics page. Lab members request an account on the
site, and an admin approves it. Once approved, members can search, add, edit and
import samples, age readings, extra samples, notes and consensus images.

## Documentation

| Guide | For |
| --- | --- |
| [Importing](docs/import.md) | Bringing spreadsheets in, and editing in bulk |
| [Admin guide](docs/admin.md) | Outages, account requests, roles, backups, login settings |
| [Security](docs/security.md) | How the data is protected, what was tested, and the weak points |

## How it works

- **Website:** plain HTML and JavaScript published by GitHub Pages from the root
  of the `main` branch. No build step, no server of our own.
- **Database, logins, image storage:** a Supabase project (Postgres).
- **Access control** lives in the database, as row-level security policies in
  `supabase/migrations/`. The website only displays what the database allows.

With no server, nothing runs in the background: there are no email alerts, and
image copies run in the browser of whoever is using the page.

## Running it locally

Serve the repo root over HTTP. Opening `index.html` directly as a file breaks
the JavaScript modules.

```sh
python3 -m http.server 8000     # then open http://localhost:8000
```

The local copy talks to the live database.

## Configuration

`js/config.js` holds the Supabase project URL, its **publishable key**, the
Turnstile site key and the minimum password length.

The publishable key is **public by design**. It ships to every visitor, and the
database policies decide what it can reach. The **secret key** (`sb_secret_…`)
bypasses every policy. Never put it in this repo, not even in a comment.

## Changing the database

```sh
supabase link --project-ref tusyiykdtblfuakjdrnw
supabase db push        # applies new files in supabase/migrations/, in order
```

- Migrations are append-only. Never edit one that has been applied. Add the next
  number (`0014_…`).
- Policies are written as SQL here, never clicked into the dashboard.
- Take a backup first ([Admin guide → Backups](docs/admin.md#backups)).
- Re-run the checks in `supabase/tests/` afterwards: `policies.sql` (SQL editor)
  and `api-probe.sh` (curl, as an outsider).

The lab's data is not in this repo, because the repo is public.

## Layout

| Path | What it is |
| --- | --- |
| `*.html` | One page per screen |
| `js/pages/*.js` | The code for each page |
| `js/config.js` | Project URL and public keys |
| `js/auth.js`, `js/shell.js` | Sign-in, roles, page guard, header and nav |
| `js/captcha.js`, `js/form-guard.js` | The Turnstile check, and a guard that stops a form sending anything if the page's code didn't load |
| `js/import-rules.js`, `js/child-import-rules.js` | CSV column names and cell checks |
| `assets/styles.css` | The one stylesheet |
| `assets/import-*.xlsx`, `assets/import-*.csv` | Import templates: Excel with tips and dropdowns, and headers-only CSV |
| `scripts/make-import-templates.py` | Rebuilds the Excel templates |
| `supabase/migrations/` | Schema, roles, policies, triggers |
| `supabase/templates/` | Auth email templates, pasted into the dashboard |
| `supabase/tests/` | Security checks: per role (SQL) and as an outsider (curl) |
| `tests/blocked_captcha.py` | Checks the sign-in forms when the Turnstile check is blocked (needs Playwright) |

`.nojekyll` must stay. Without it, GitHub Pages drops any path that starts with
an underscore.

## Deploying

Every push to `main` goes live within a few minutes. There is no staging site,
so work on a branch, open a pull request, and merge when it's right.
