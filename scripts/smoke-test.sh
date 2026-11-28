#!/usr/bin/env bash
# Usage: ./scripts/smoke-test.sh <project-ref> <live-token>
# Exercises check-token, signup, join and rename against your deployed functions.
set -uo pipefail
REF="${1:?project ref}"; TOKEN="${2:?token}"
BASE="https://$REF.supabase.co/functions/v1"

post() { curl -s -w '   [HTTP %{http_code}]\n' -X POST "$BASE/$1" -H 'Content-Type: application/json' -d "$2"; }

echo "--- check-token (expect valid:true)"
RESP=$(curl -s "$BASE/check-token?t=$TOKEN"); echo "$RESP" | cut -c1-80
T=$(printf '%s' "$RESP" | sed -n 's/.*"ticket":"\([^"]*\)".*/\1/p')
[ -n "$T" ] || { echo "No ticket returned. Is the token live? (select public.mint_daily_token();)"; exit 1; }
echo "(waiting 4s: the server rejects forms submitted faster than a human could)"; sleep 4

base_body() { printf '{"token":"%s","ticket":"%s","email":"%s","team_name":"%s","contact_ok":%s,"website":""}' "$TOKEN" "$T" "$1" "$2" "$3"; }

echo "--- signup smoke1 (expect created)"
post signup "$(base_body smoke1@example.com 'Smoke Test Team' true)"
echo "--- signup smoke1 again (expect exists)"
post signup "$(base_body smoke1@example.com 'Another Name' true)"
echo "--- signup smoke3 with lookalike name 'SMOKE TEST TEAM!' (expect 409 name_taken)"
post signup "$(base_body smoke3@example.com 'SMOKE TEST TEAM!' false)"
echo "--- join smoke2 to 'smoke test team' (expect joined)"
post join "$(base_body smoke2@example.com 'smoke test team' false)"
echo "--- join unknown team (expect 404 team_not_found)"
post join "$(base_body smoke4@example.com 'No Such Team' false)"
echo "--- rename by non-captain smoke2 (expect 403 not_captain)"
post rename '{"email":"smoke2@example.com","new_name":"Nope"}'
echo "--- rename by captain smoke1 (expect rename_closed 409 unless you inserted a test event)"
post rename '{"email":"smoke1@example.com","new_name":"Smoke Renamed"}'
echo "--- bot honeypot (expect fake success, nothing saved)"
post signup '{"website":"http://spam.example"}'
echo "Done."
