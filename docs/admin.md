# Admin guide

Keeping the site running and managing accounts.

## The site is down

1. **The database is probably paused.** On the free plan, Supabase pauses the
   project after about a week without use: the site shows no data and sign-in
   fails. Open the
   [Supabase project](https://supabase.com/dashboard/project/tusyiykdtblfuakjdrnw),
   click **Restore**, and wait about 5 minutes. Nothing is lost. Expect this
   after breaks.
2. Otherwise, check https://www.githubstatus.com and https://status.supabase.com.

## Access requests

Anyone can request an account from the sign-in page. They confirm their email,
then wait until an admin approves them. **Nobody is emailed when a request
arrives**: a red number appears on the **Admin** link in the header instead, so
check it regularly.

- **Approve:** Admin → Requests → **Approve**. They become personnel right
  away. They aren't emailed, so tell them they can sign in. Approve stays greyed
  out until they've confirmed their email.
- **Reject:** **Reject** → **Yes, delete request**. The account is deleted;
  they can ask again later.
- **Add someone directly:** Supabase dashboard → Authentication → Users →
  **Invite user**. They choose a password from the invite email, then appear
  under Requests for you to approve.

## Roles

| Role | Can |
| --- | --- |
| Pending | Nothing yet: waiting for approval |
| Personnel | See everything, add, edit and import. No deleting |
| Admin | Everything, plus delete, approve requests and change roles |

Change a role on Admin → Members → choose the role → **Save role**. To revoke
someone's access, set them to **pending**. Their past edits keep their name.
Nobody can change their own role.

### Promote someone to Admin

Use the Admin page. If no admin can sign in, the Supabase project owner can run
this in the dashboard's SQL editor:

```sql
update profiles set role = 'admin' where email = 'them@example.edu';
```

## Undoing an import

Every import gets a batch number, shown when it finishes. To remove the samples
a batch added, with their alternate IDs and image records, run this in the
Supabase SQL editor. Replace **451** with the batch number in all three places.

```sql
begin;
delete from alt_id where stssn in
  (select related_stssn from audit_log where change_note = 451 and operation = 'INSERT');
delete from consensus_image where of_stssn in
  (select related_stssn from audit_log where change_note = 451 and operation = 'INSERT');
delete from sample where stssn in
  (select related_stssn from audit_log where change_note = 451 and operation = 'INSERT');
-- check the counts it reports, then:
commit;   -- or: rollback; to cancel
```

- If notes, age readings or extra samples have been added to those samples
  since, the last step is refused. Delete those on the sample pages first.
- Copied image files stay in private storage. They're harmless, and an admin
  can delete them in Supabase → Storage.
- A batch that *updated* existing samples can't be undone this way. The old
  values are in `audit_log.old_value`.

## Images

Images are copied from Dropbox into private storage, and only members see
them. If a copy didn't finish (say the page was closed mid-import), it finishes
the next time a member opens that sample's page. Only admins can delete an
image.

## Backups

The free plan keeps few backups, so take your own, weekly and before any
database change. With the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started),
in a terminal:

```sh
supabase link --project-ref tusyiykdtblfuakjdrnw     # once; asks for the database password
supabase db dump -f ramirezdb-schema-$(date +%F).sql
supabase db dump --data-only --use-copy -f ramirezdb-data-$(date +%F).sql
```

**You need both files.** The first is the structure (tables, rules); the second
is the data. A plain `db dump` alone contains no samples.

- Image files aren't in these dumps. Most are also in the lab's Dropbox; images
  uploaded straight to a sample page exist only in Supabase → Storage →
  `consensus-images`, where an admin can download them.
- Keep copies in more than one place. Once a year, restore one into a spare
  Supabase project to check it works.

## Login settings

Set in Supabase → Authentication, not in the code. Check these first if sign-up
or sign-in breaks.

| Setting | Value |
| --- | --- |
| Allow sign-ups, confirm email | On |
| Minimum password length | 10, matching `MIN_PASSWORD` in `js/config.js` |
| Password requirements | Lowercase, uppercase, digits and symbols, matching `js/password.js` |
| Site URL | `https://sterlingandrew.github.io/RamirezDB/` |
| Redirect URLs | `https://sterlingandrew.github.io/RamirezDB/**` |
| Confirm signup email | Body from `supabase/templates/confirmation.html` |
| CAPTCHA (Attack Protection) | On, Cloudflare Turnstile |

- **If the site's address changes** (for example, the repo moves to a lab
  account), update the Site URL and Redirect URLs the same day, and add the
  new hostname to the Turnstile widget in Cloudflare. Otherwise confirmation
  links break and nobody can sign in.
- **Email:** Supabase's built-in sender only reaches members of the Supabase
  project. For outside collaborators, set up custom SMTP under Emails → SMTP
  Settings.
- **CAPTCHA (Cloudflare Turnstile):** the widget is "RamirezDB" in Cloudflare →
  Turnstile. Its *site key* is in `TURNSTILE_SITE_KEY` in `js/config.js`; its
  *secret key* is only in Supabase → Attack Protection. If nobody can sign in
  and the forms mention the security check, turning CAPTCHA off there
  restores sign-in immediately.
- **If one person's sign-in "won't send":** the forms refuse to send without
  the security check, on purpose. An ad blocker, privacy extension, or school
  or office network filter that blocks `challenges.cloudflare.com` causes this,
  and the page says so where the check should be. Ask them to allow that
  address, or try another browser or network.
- **Moving Turnstile to a lab account:** in the lab's Cloudflare account, add a
  widget for the site's hostname, mode Managed. Put the new site key in
  `js/config.js`, push, and check the widget shows on the sign-in, Request
  access and Forgot pages. **Only then** paste the new secret key into
  Supabase → Attack Protection. Test sign-in, then delete the old widget.
  In the other order, nobody can sign in.
- **If the Turnstile secret key leaks:** rotate it in Cloudflare → Turnstile →
  the widget, and paste the new one into Supabase straight away. The site key
  doesn't change, so nothing needs deploying.

## Keys

The publishable key and Turnstile site key in `js/config.js` are public by
design. The Supabase **secret key** (`sb_secret_…`) must never be in the repo.
If it ever is, rotate it in the dashboard immediately.
