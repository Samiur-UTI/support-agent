#!/usr/bin/env bash
# Is the live app usable? Three questions, each tried 4 times over about a minute, so one slow moment is no alarm.
#   scripts/uptime.sh https://the-app
set -u
url="${1:?Give the address of the app}"
failed=0
ask() { # what it proves, path, text that must be in the answer
  answer=$(curl -sS --fail --retry 3 --retry-delay 15 --retry-all-errors --max-time 20 "$url$2" 2>&1) && [[ "$answer" == *"$3"* ]] \
    && { echo "ok      $1"; return; }
  echo "FAILED  $1: ${answer:0:200}"
  failed=1
}
ask 'the app answers' /health '"ok":true'
ask 'the app reaches its database' /health/database '"reachable":true'
ask 'the app reaches the payment provider, which still has its records' /health/payments '"probe_refunds":1'
exit $failed
