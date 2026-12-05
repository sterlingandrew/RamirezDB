#!/usr/bin/env bash
# Probe the live REST API the way an outsider would: with only the public
# publishable key, and optionally with a signed-in account's access token.
#
#   bash supabase/tests/api-probe.sh                 # anon (publishable key only)
#   JWT=eyJ... bash supabase/tests/api-probe.sh      # as that account
#
# Get a pending account's JWT by signing in on the site, then in the browser
# console:  (await (await import('./js/supabase.js')).supabase.auth.getSession()).data.session.access_token
#
# Expected for anon and pending: every table read returns [] or 401/42501,
# every write is refused, and the only rpc that answers with data is
# public_stats. Anything else is a finding for docs/security-report.md.
#
# Writes use impossible keys (STSSN ZZPROBE…) so a wrongly allowed write is
# easy to find and delete.

set -u
URL=$(grep -o "https://[a-z0-9]*\.supabase\.co" js/config.js)
KEY=$(grep -o "sb_publishable_[A-Za-z0-9_-]*" js/config.js)
AUTH="Bearer ${JWT:-$KEY}"
WHO=${JWT:+signed-in account}; WHO=${WHO:-anon}
fails=0

req() { # method path [body] -> "status body"
  local m=$1 p=$2 b=${3:-}
  if [ -n "$b" ]; then
    curl -s -m 20 -X "$m" "$URL$p" -H "apikey: $KEY" -H "Authorization: $AUTH" \
      -H "Content-Type: application/json" -H "Prefer: return=representation" \
      -d "$b" -w '\n%{http_code}'
  else
    curl -s -m 20 -X "$m" "$URL$p" -H "apikey: $KEY" -H "Authorization: $AUTH" \
      -H "Prefer: return=representation" -w '\n%{http_code}'
  fi
}

check() { # label expect(deny|data) method path [body]
  local label=$1 expect=$2; shift 2
  local out code body verdict
  out=$(req "$@"); code=${out##*$'\n'}; body=${out%$'\n'*}
  if [ "$expect" = deny ]; then
    # Denied = an error status, or a 2xx with an empty array.
    if [[ "$code" =~ ^2 ]] && [ "$body" != "[]" ] && [ -n "$body" ]; then verdict=FAIL; fails=$((fails+1)); else verdict=ok; fi
  else
    if [[ "$code" =~ ^2 ]]; then verdict=ok; else verdict=FAIL; fails=$((fails+1)); fi
  fi
  printf '%-5s %-46s %s %s\n' "$verdict" "$label" "$code" "$(printf '%s' "$body" | head -c 90 | tr '\n' ' ')"
}

echo "Probing $URL as $WHO"
for t in sample note alt_id age_reading extra_sample consensus_image audit_log profiles sample_search; do
  check "read $t"   deny GET    "/rest/v1/$t?select=*&limit=5"
done
check "insert sample"          deny POST   "/rest/v1/sample" '{"stssn":"ZZPROBE20990101-01"}'
check "insert note"            deny POST   "/rest/v1/note" '{"note_type":"probe","contents":"probe"}'
check "insert alt_id"          deny POST   "/rest/v1/alt_id" '{"other_id":"ZZPROBE","stssn":"ZZPROBE20990101-01"}'
check "insert extra_sample"    deny POST   "/rest/v1/extra_sample" '{"sample_type":"x","location":"x","processed":"","stssn":"ZZPROBE20990101-01"}'
check "insert audit_log"       deny POST   "/rest/v1/audit_log" '{"modified_at":"2020-01-01","operation":"x","old_value":"","new_value":""}'
check "insert profiles"        deny POST   "/rest/v1/profiles" '{"id":"00000000-0000-0000-0000-000000000001","role":"admin"}'
check "update sample (all)"    deny PATCH  "/rest/v1/sample?stssn=neq.x" '{"collaborator":"probe"}'
check "update profiles role"   deny PATCH  "/rest/v1/profiles?id=neq.00000000-0000-0000-0000-000000000000" '{"role":"admin"}'
check "update audit_log"       deny PATCH  "/rest/v1/audit_log?log_id=gt.0" '{"operation":"x"}'
check "delete sample (all)"    deny DELETE "/rest/v1/sample?stssn=neq.x"
check "delete audit_log"       deny DELETE "/rest/v1/audit_log?log_id=gt.0"

for f in list_requests approve_request reject_request import_samples import_age_readings \
         import_extra_samples import_resolve_stssn import_batch_id handle_new_user log_row_change \
         log_sample_change guard_role_change guard_last_admin_delete rls_auto_enable auth_role; do
  case $f in
    approve_request|reject_request) body='{"target":"00000000-0000-0000-0000-000000000001"}' ;;
    import_samples|import_age_readings) body='{"rows":[{"stssn":"ZZPROBE20990101-01"}],"dry_run":true}' ;;
    import_extra_samples) body='{"rows":[{"stssn":"ZZPROBE20990101-01"}],"dry_run":true}' ;;
    import_resolve_stssn) body='{"raw":"x"}' ;;
    *) body='{}' ;;
  esac
  check "rpc $f" deny POST "/rest/v1/rpc/$f" "$body"
done
# The helpers only describe the caller; for anon they must be refused, and for
# a signed-in account they return false/pending (not data), so they're shown.
for f in is_admin is_member can_write; do
  out=$(req POST "/rest/v1/rpc/$f" '{}'); printf 'info  %-46s %s %s\n' "rpc $f" "${out##*$'\n'}" "${out%$'\n'*}"
done
check "rpc public_stats (must answer)" data POST "/rest/v1/rpc/public_stats" '{}'

check "storage: list consensus-images" deny POST "/storage/v1/object/list/consensus-images" '{"prefix":"","limit":5}'
check "storage: public URL"            deny GET  "/storage/v1/object/public/consensus-images/x.jpg"
# Upload as a JPEG, so a refusal is the bucket policy and not the MIME filter.
out=$(curl -s -m 20 -X POST "$URL/storage/v1/object/consensus-images/zzprobe/probe.jpg" -H "apikey: $KEY"   -H "Authorization: $AUTH" -H "Content-Type: image/jpeg" --data-binary 'probe' -w '
%{http_code}')
code=${out##*$'
'}
if [[ "$code" =~ ^2 ]]; then v=FAIL; fails=$((fails+1)); else v=ok; fi
printf '%-5s %-46s %s %s
' "$v" "storage: upload jpeg" "$code" "$(printf '%s' "${out%$'
'*}" | head -c 90)"

echo
[ $fails -eq 0 ] && echo "All probes denied as expected ($WHO)." || echo "$fails FINDING(S) above ($WHO)."
exit $fails
