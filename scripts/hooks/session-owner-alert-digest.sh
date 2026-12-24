#!/bin/bash
# session-owner-alert-digest.sh (#9031)
# SessionStart hook: viser de automatiske advarsler, der IKKE pinger ejeren paa
# Discord (ejer-beslutning 3/12: Discord kun naar spillerne rammes). Alarmerne
# samles som kommentarer paa digest-issuet (se backend/lib/ownerAlertRouting.js),
# og de seneste 48 timer vises her, saa intet forsvinder. Stdout lander hos Claude.
# Fail-safe: exit altid 0, og uden gh eller netvaerk skrives intet.

set +e

# #8331: ikke igen, naar samtalen bare forkortes.
# shellcheck source=lib/hook-source.sh
. "$(dirname "$0")/lib/hook-source.sh"
hook_started_by_compact && exit 0

REPO="NicolaiDolmer/CyclingZone"
ISSUE=9056
command -v gh >/dev/null 2>&1 || exit 0

SINCE=$(date -u -d '48 hours ago' +%FT%TZ 2>/dev/null)
[ -n "$SINCE" ] || exit 0

LINES=$(timeout 8 gh api "repos/$REPO/issues/$ISSUE/comments?since=$SINCE&per_page=100" \
  --jq '.[] | select(.body | contains("<!-- owner-alert-digest -->")) | "\(.created_at[5:16] | sub("T"; " ")) UTC " + (.body | split("\n") | map(select(length > 0 and (startswith("<!--") | not))) | .[0:2] | join(" | "))' 2>/dev/null)
[ -n "$LINES" ] || exit 0

COUNT=$(printf '%s\n' "$LINES" | wc -l | tr -d ' ')
echo "EJER-ADVARSLER (#9031): $COUNT automatiske advarsler seneste 48 t, som IKKE pingede ejeren (spillerne var ikke ramt). Tjek dem, og ret det der er reelt (digest: https://github.com/$REPO/issues/$ISSUE):"
printf '%s\n' "$LINES" | tail -8 | sed 's/^/  /'
exit 0
