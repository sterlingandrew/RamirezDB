# Security

An honest account of how the lab's data is protected, what has been tested,
and where the weak points are. Last checked 2026-12-07.

## In short

Stranding records, locations and images are visible only to approved lab
members. Someone without an approved account gets nothing from the database
except the public statistics. This has been tested from outside, as each role,
and is enforced by the database itself, not just by the website.

The real risks are about **availability and account control**, not data leaks:
the free plan pauses and keeps few backups, there is one admin account, and the
hosting accounts are personal.

## How the data is protected

- **The database decides, not the website.** Every table has row-level
  security policies. The website's key is public by design (anyone can read it
  from the page), so it has no power of its own. A person who bypasses the site
  and calls the database directly gets exactly what their account is allowed,
  and no more.
- **New accounts start with no access.** Anyone can request an account, but it
  sees nothing until an admin approves it.
- **Bots are kept out of the forms.** Signing in, requesting access and
  resetting a password all need a Cloudflare Turnstile check, and Supabase
  refuses the request without one.
- **Images are private.** They are copied into a private storage bucket and
  shown only to signed-in members. The site never creates public or shareable
  image links.
- **Nothing is silently changed.** Every change to samples, readings, extra
  samples, notes, alternate IDs, images and roles goes into an audit log with
  who made it. No account can edit or delete the log.
- **Roles are guarded.** Only an admin can change a role, never their own, and
  the last admin can't be removed.

## Who can see and do what

| | Guest (not signed in) | Pending (awaiting approval) | Personnel | Admin |
| --- | --- | --- | --- | --- |
| Public statistics | ✓ | ✓ | ✓ | ✓ |
| See samples, locations, images | | | ✓ | ✓ |
| Add, edit, import | | | ✓ | ✓ |
| Delete | | | | ✓ |
| Approve requests, change roles | | | | ✓ |
| Read the audit log | | | | ✓ |

The public statistics show only the total count and size distribution per
species, with any count under 5 hidden. They show no places, dates, people or
IDs.

## What was tested

- **As an outsider** (the public key only, `supabase/tests/api-probe.sh`): every
  read, write and function call on every table refused, storage refused, public
  statistics answered. Re-run and passed on 2026-12-07.
- **CAPTCHA** (2026-12-07): sign-in, sign-up and password reset sent to the
  API without a Turnstile token, or with a forged one, are refused. With a real
  token they work. With `challenges.cloudflare.com` blocked, or the page's own
  code failing to load, the forms send nothing, say why, and never put a
  password in the address bar (`tests/blocked_captcha.py`).
- **As each role** (`supabase/tests/policies.sql`): pending accounts see and
  change nothing; personnel can't delete or change roles; nobody can change
  their own role, remove the last admin, or edit the audit log. Imports are
  refused for non-members and are all-or-nothing.
- **Supabase's security advisor**: no unexpected warnings. It lists the public
  statistics function as callable by anyone (intended), the admin and
  role-check functions as callable when signed in (each one checks the caller's
  role itself), and leaked-password protection as off (below).

## Weak points

Roughly in order of importance.

1. **The free plan pauses and has limited backups.** After about a week without
   use the project pauses and the site stops working until someone clicks
   Restore (see [admin.md](admin.md#the-site-is-down)). Backups are taken by
   hand. Data loss is possible if nobody does. The Pro plan fixes both.
2. **The accounts that control everything are personal.** The website is
   published from a personal GitHub account, the Turnstile check runs from a
   personal Cloudflare account, and whoever owns the Supabase project can read
   and change all data, bypassing every rule above. All three should be moved
   to accounts the lab controls ([admin.md](admin.md#login-settings) covers
   Turnstile).
3. **There is one admin account.** If it's lost, the Supabase project owner can
   restore admin access from the SQL editor
   ([admin.md](admin.md#promote-someone-to-admin)). A second admin removes the
   risk.
4. **Leaked-password protection is off.** It needs the Pro plan. Passwords must
   be at least 10 characters with mixed case, digits and symbols. There is no
   two-factor sign-in.
5. **Email only reaches project members.** Supabase's built-in sender delivers
   to members of the Supabase project only, a few an hour. Outside
   collaborators won't receive confirmation or reset emails until custom SMTP
   is set up.
6. **Original Dropbox links still work.** The site never shows them, but the
   share links stored with each image open for anyone who has them. If the
   images are sensitive, turn off link sharing in Dropbox; the copies in the
   bucket are unaffected.
7. **Every push to `main` goes live.** Anyone with write access to the GitHub
   repo can change the website. They still can't get past the database rules.
8. **The old MySQL password** is in the history of the old `turtlesite` repo.
   Change it if that server still runs.

## Re-checking

After any change to the database, re-run both scripts in `supabase/tests/`
(instructions at the top of each) and look at Supabase → Advisors → Security.
Anything beyond the warnings listed above is a problem.
