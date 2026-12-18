#!/bin/bash
# Waits for the next event on PRs into feature/* and prints one line, then exits:
#   NEW PR <n>            an open PR into feature/* that is not in <stateDir>/seen-prs.txt
#   PR <n> ci: OPEN <c>   a PR listed in <stateDir>/pending-prs.txt whose `ci` check completed (SUCCESS, FAILURE, CANCELLED)
#   PR <n> MERGED|CLOSED  a pending PR that was merged or closed by someone else
#   TIMEOUT               nothing happened within <seconds>
# Usage: watch-prs.sh <stateDir> [seconds=580] [pollSeconds=60]
# Run it in the foreground with a Bash timeout above <seconds>, then run it again.
set -u
STATE_DIR="${1:?state dir}"
SEEN="$STATE_DIR/seen-prs.txt"
PENDING="$STATE_DIR/pending-prs.txt"
mkdir -p "$STATE_DIR"
touch "$SEEN" "$PENDING"
end=$(( $(date +%s) + ${2:-580} ))
while [ "$(date +%s)" -lt "$end" ]; do
  for n in $(gh pr list --state open --json number,baseRefName -q '.[] | select(.baseRefName | startswith("feature/")) | .number' 2>/dev/null); do
    grep -qx "$n" "$SEEN" || { echo "NEW PR $n"; exit 0; }
  done
  for n in $(cat "$PENDING"); do
    st=$(gh pr view "$n" --json state,statusCheckRollup -q '.state + " " + ([.statusCheckRollup[] | select(.name=="ci") | .conclusion] | join(","))' 2>/dev/null)
    case "$st" in
      MERGED*|CLOSED*) echo "PR $n $st"; exit 0 ;;
      "OPEN SUCCESS"|"OPEN FAILURE"|"OPEN CANCELLED") echo "PR $n ci: $st"; exit 0 ;;
    esac
  done
  sleep "${3:-60}"
done
echo "TIMEOUT"
