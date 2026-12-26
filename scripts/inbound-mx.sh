#!/usr/bin/env bash
# Who receives mail for in.opendesk.sh: moves its MX records between Cloudflare
# Email Routing and SES (deploy/README.md, "Inbound mail").
#
#   scripts/inbound-mx.sh show             the MX records now
#   scripts/inbound-mx.sh ses              replace them with SES's, saving the old ones
#   scripts/inbound-mx.sh restore <file>   put saved records back
#
# The records change in one Cloudflare batch, which applies whole or not at all, so the
# hostname always has an MX. Email Routing stays on, and its catch-all rule keeps taking
# mail from senders that still have the old records cached.
#
# Needs curl and jq, and CLOUDFLARE_API_TOKEN with Zone Read, DNS Edit and Email Routing
# edit on the zone.
set -euo pipefail

ZONE=${ZONE:-opendesk.sh}
HOST=${HOST:-in.opendesk.sh}
SES_MX=${SES_MX:-inbound-smtp.us-east-1.amazonaws.com}
API=${CLOUDFLARE_API:-https://api.cloudflare.com/client/v4}

usage() {
  echo "usage: $0 show | ses | restore <file>" >&2
  exit 2
}

# call METHOD PATH [JSON]: the response's result, or the API's own error and a failure.
# The token goes in on stdin, never in the process list.
call() {
  local method=$1 path=$2 body=${3:-} args=() res
  [ -z "$body" ] || args=(-H "Content-Type: application/json" --data "$body")
  res=$(printf 'header = "Authorization: Bearer %s"\n' "$CLOUDFLARE_API_TOKEN" |
    curl -sS -K - -X "$method" ${args[@]+"${args[@]}"} "$API$path")
  if ! jq -e '.success' >/dev/null 2>&1 <<<"$res"; then
    echo "$method $path failed:" >&2
    jq -r '.errors[]? | "  \(.code) \(.message)"' <<<"$res" >&2 || echo "  $res" >&2
    return 1
  fi
  jq -c '.result' <<<"$res"
}

records() { call GET "/zones/$zone/dns_records?type=MX&name=$HOST&per_page=100"; }

table() { jq -r 'sort_by(.priority)[] | "  \(.priority)\t\(.content)"'; }

# swap OLD NEW: replaces the records OLD (JSON, with ids) with NEW.
swap() {
  local batch
  batch=$(jq -cn --argjson old "$1" --argjson new "$2" '{
    deletes: [$old[] | {id}],
    posts: [$new[] | {type: "MX", name, content, priority, ttl, proxied: false}]
  }')
  call POST "/zones/$zone/dns_records/batch" "$batch" >/dev/null
}

[ $# -ge 1 ] || usage
: "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN}"
zone=$(call GET "/zones?name=$ZONE" | jq -r '.[0].id // empty')
[ -n "$zone" ] || { echo "no zone $ZONE for this token" >&2; exit 1; }
now=$(records)

case "$1" in
  show)
    echo "$HOST MX:"
    table <<<"$now"
    exit 0
    ;;
  ses)
    if jq -e --arg mx "$SES_MX" 'length == 1 and .[0].content == $mx' >/dev/null <<<"$now"; then
      echo "$HOST already points at SES"
      exit 0
    fi
    new=$(jq -cn --arg name "$HOST" --arg mx "$SES_MX" '[{name: $name, content: $mx, priority: 10, ttl: 300}]')
    saved=$(mktemp "${TMPDIR:-/tmp}/inbound-mx.XXXXXX")
    jq '[.[] | {name, content, priority, ttl}]' <<<"$now" >"$saved"
    echo "Saved the current records: $saved"
    # Email Routing locks its records; they cannot be changed until it lets go of them.
    call PATCH "/zones/$zone/email/routing/dns" "$(jq -cn --arg name "$HOST" '{name: $name}')" >/dev/null
    ;;
  restore)
    [ $# -eq 2 ] || usage
    new=$(jq -c . "$2")
    jq -e --arg name "$HOST" 'length > 0 and all(.[]; .name == $name)' >/dev/null <<<"$new" ||
      { echo "$2 has no records for $HOST" >&2; exit 1; }
    ;;
  *) usage ;;
esac

swap "$now" "$new"
echo "$HOST MX now:"
records | table
