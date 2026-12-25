#!/bin/bash
# Stop-hook: close-out-reminder ved session-stop.
#  1) Advarer hvis NOW.md er over budget (token primaer ~1.200, linjer sekundaer <=30)
#  2) Advarer hvis CLAUDE.md eller MEMORY.md over budget
#  3) Advarer hvis main har commits nyere end NOW.md (close-out glemt)
#  4) Reminder hvis seneste main-commit har "Refs #N" men issue ikke har comment fra denne session
#  5) Merge-vagt (#8331): PR'er med ejerens markoer, der staar stille i auto-toget
#
# Refs: GitHub issues #75, #76, #750, #1097, #7587 (udskydelse under et merge-tog).
#
# KUN TIL CLAUDE (ejer 23/12): ejeren ser aldrig beskederne, se hooks/lib/tell-agent.sh.
#
# EN GANG PR. SESSION (ejer 15/10): Stop fyrer efter HVER tur, ikke kun ved
# session-slut. Uden dedupe blev samme paamindelse gentaget efter hvert svar ("spam"). Hver advarsel har derfor en
# stabil noegle; en noegle der allerede er vist i denne session (session_id fra
# hook-input paa stdin) springes over. Ny SHA/nyt issue = ny noegle = vises igen.
# Uden session_id (fx tests med </dev/null) opfoerer hooken sig som foer.

# #8206: alle stier nedenfor (docs/NOW.md, .claude/run, CLAUDE.md) er relative til
# repo-roden; hook-cwd kan vaere en undermappe eller ligge uden for repoet.
# shellcheck source=hooks/lib/hook-cwd.sh
. "$(dirname "$0")/hooks/lib/hook-cwd.sh"
# shellcheck source=hooks/lib/tell-agent.sh
. "$(dirname "$0")/hooks/lib/tell-agent.sh"
HOOK_ROOT=$(hook_repo_root) && cd "$HOOK_ROOT" 2>/dev/null

WARNINGS=()
KEYS=()
STOP_ACTIVE=""

SESSION_ID=""
if [ ! -t 0 ]; then
  HOOK_INPUT=$(cat 2>/dev/null || true)
  # Ejer 4/11: Claude fortsatte allerede pga. en Stop-hook -> ingen ny besked nu (vaern mod loekker).
  if printf '%s' "$HOOK_INPUT" | grep -Eq '"stop_hook_active"[[:space:]]*:[[:space:]]*true'; then STOP_ACTIVE=1; fi
  SESSION_ID=$(printf '%s' "$HOOK_INPUT" | grep -Eo '"session_id"[[:space:]]*:[[:space:]]*"[^"]+"' | head -1 | sed -E 's/.*"([^"]+)"$/\1/' | tr -cd 'A-Za-z0-9_-')
fi
SEEN_FILE=""
if [ -n "$SESSION_ID" ]; then
  mkdir -p .claude/run 2>/dev/null || true
  SEEN_FILE=".claude/run/closeout-reminder-$SESSION_ID.seen"
  # Gamle sessioners noegler (>7 dage) ryddes, saa mappen ikke vokser.
  find .claude/run -maxdepth 1 -name "closeout-reminder-*.seen" -mtime +7 -delete 2>/dev/null || true
  touch "$SEEN_FILE" 2>/dev/null || SEEN_FILE=""
fi
# seen KEY -> 0 hvis noeglen allerede er vist i denne session.
seen() { [ -n "$SEEN_FILE" ] && grep -qxF "$1" "$SEEN_FILE" 2>/dev/null; }
# add KEY TEXT -> tilfoej advarslen hvis noeglen ikke er vist endnu.
add() { if ! seen "$1"; then WARNINGS+=("$2"); KEYS+=("$1"); fi; }

# Koerer en ANDEN session som merge-session? Saa er merge-arbejdet dens. Ukendt = nej.
ELSEWHERE=""
merge_session_elsewhere() {
  if [ -z "$ELSEWHERE" ]; then
    ELSEWHERE=no
    node "$(dirname "$0")/hooks/lib/running-work.mjs" merge-session --session-id "$SESSION_ID" 2>/dev/null && ELSEWHERE=yes
  fi
  [ "$ELSEWHERE" = yes ]
}

# (1) NOW.md budget-warning (token primaer jf. #1275; linjer sekundaer).
# Auto-archive til docs/archive/NOW-*.md er FJERNET per #750 (ejer-beslutning):
# historik bevares i git-log + issue-traade, og docs/archive/** er #684-deny-
# beskyttet. Hooken muterer ALDRIG NOW.md — den minder kun om direkte trim.
# Token-estimat = bytes/4 (let overestimat ved emoji; fint til en warn-gate).
if [ -f "docs/NOW.md" ]; then
  L=$(wc -l < "docs/NOW.md")
  BYTES=$(wc -c < "docs/NOW.md")
  TOK=$((BYTES / 4))
  if [ "$TOK" -gt 1200 ] || [ "$L" -gt 30 ]; then
    add "now-budget" "NOW.md er ~$TOK tok / $L linjer (budget ~1.200 tok primaer, <=30 linjer sekundaer, jf. CLAUDE.md close-out trin 2) - trim gamle close-out-blokke DIREKTE (historik bevares i git-log + issue-traade). Opret IKKE docs/archive/NOW-*.md (#750)."
  fi
fi

# (1b) CLAUDE.md storrelse (HOT auto-load)
if [ -f "CLAUDE.md" ]; then
  L=$(wc -l < "CLAUDE.md")
  if [ "$L" -gt 80 ]; then
    add "claude-md-size" "CLAUDE.md er $L linjer (maal: <60, fail >80) - flyt reference-indhold til docs/META_DOCS_INDEX.md"
  fi
fi

# (1c) MEMORY.md HOT-tier storrelse
MEM_PATH="$HOME/.claude/projects/C--dev-CyclingZone/memory/MEMORY.md"
if [ -f "$MEM_PATH" ]; then
  L=$(wc -l < "$MEM_PATH")
  if [ "$L" -gt 50 ]; then
    add "memory-md-size" "MEMORY.md HOT er $L linjer (maal: <40, fail >50) - demotér entries til MEMORY_REFERENCE.md per docs/AI_OPS_TOKEN_BUDGET.md"
  fi
fi

# (2) Close-out-detektion: er origin/main blevet opdateret nyere end NOW.md?
# Ejer 23/12: koeens egne commits (patch-notes-number.mjs) er ingens close-out, saa (2) og (3)
# ser paa den seneste rigtige aendring. Mens merge-sessionen koerer, faar kun den linjerne.
if [ -d ".git" ]; then
  MAIN_SHA=$(git log origin/main -1 --basic-regexp --invert-grep --grep='^chore(patch-notes): nummerer [0-9]* ventende patch note' --format=%H 2>/dev/null)
  LAST_MAIN_TS=$(git log "$MAIN_SHA" -1 --format=%ct 2>/dev/null || echo 0)
  LAST_NOW_TS=$(git log -1 --format=%ct -- docs/NOW.md 2>/dev/null || echo 0)
  # Klokken kan injiceres (AGENTS.md regel 16); markoer-laeseren nedenfor arver den.
  NOW_TS=${CHECK_NOW_MD_NOW_EPOCH:-$(date +%s)}

  if [ "$LAST_MAIN_TS" -gt 0 ] && [ "$LAST_NOW_TS" -gt 0 ]; then
    MAIN_AGE=$((NOW_TS - LAST_MAIN_TS))
    GAP=$((LAST_MAIN_TS - LAST_NOW_TS))
    # #7587 (ejer 4/11): koerer et merge-tog (levende markoer fra merge-queue.ps1) og
    # hoerer seneste main-commit til toget, udskydes (2) og (3): close-out kan foerst
    # ske, naar toget er verificeret, og koeen skriver selv SHA-kommentaren straks.
    # Udskudt = ingen noegle gemt, saa paamindelsen kommer, hvis den stadig gaelder
    # efter toget. Uden (eller med stale) markoer: uaendret adfaerd.
    TRAIN_ACTIVE=""
    MARKER_JS="$(dirname "$0")/merge-queue-active-marker.mjs"
    if [ "$MAIN_AGE" -lt 1800 ] && [ -f "$MARKER_JS" ] && command -v node >/dev/null 2>&1; then
      if node "$MARKER_JS" covers --sha "$MAIN_SHA" --subject "$(git log "$MAIN_SHA" -1 --format=%s 2>/dev/null)" >/dev/null 2>&1; then
        TRAIN_ACTIVE=1
      fi
    fi
    # Udskydes som under et tog: ingen noegle gemt, saa linjen kommer, hvis merge-sessionen stopper.
    if [ -z "$TRAIN_ACTIVE" ] && [ "$MAIN_AGE" -lt 1800 ] && merge_session_elsewhere; then TRAIN_ACTIVE=1; fi
    if [ -z "$TRAIN_ACTIVE" ] && [ "$MAIN_AGE" -lt 1800 ] && [ "$GAP" -gt 300 ]; then
      LATEST_MAIN_MSG=$(git log "$MAIN_SHA" -1 --format=%s 2>/dev/null | head -c 80)
      LATEST_MAIN_SHA=$(git log "$MAIN_SHA" -1 --format=%h 2>/dev/null)
      add "main-closeout:$LATEST_MAIN_SHA" "main blev opdateret \"$LATEST_MAIN_MSG\" - har du koert close-out? (NOW.md entry, FEATURE_STATUS.md hvis kontrakt-aendring, learnings hvis bugfix, issue-kommentar m. commit-SHA)"
    fi

    # (3) Refs #N reminder: seneste commit på main har Refs #N men issue mangler en
    # session-comment med matching SHA (heuristik for "AI lukkede ikke loopen").
    if [ -z "$TRAIN_ACTIVE" ] && [ "$MAIN_AGE" -lt 1800 ] && command -v gh >/dev/null 2>&1; then
      LATEST_MSG=$(git log "$MAIN_SHA" -1 --format=%B 2>/dev/null | head -c 2000)
      REFS=$(printf '%s' "$LATEST_MSG" | grep -Eoi 'Refs #[0-9]+' | grep -Eo '[0-9]+' | sort -u)
      LATEST_SHA=${MAIN_SHA:0:7}
      for N in $REFS; do
        # Allerede vist for denne SHA i sessionen: spring ogsaa gh-kaldet over.
        if seen "refs:$N:$LATEST_SHA"; then continue; fi
        COMMENT_HIT=$(gh issue view "$N" --json comments --jq ".comments[].body" 2>/dev/null | grep -c "$LATEST_SHA" || true)
        if [ "${COMMENT_HIT:-0}" -eq 0 ]; then
          add "refs:$N:$LATEST_SHA" "Seneste main-commit refererer #$N men issuet har ingen kommentar med SHA $LATEST_SHA - husk close-out: gh issue comment $N --body \"...$LATEST_SHA...\""
        fi
      done
    fi
  fi
fi

# (4) #8230: et issue-nummer fjernet fra MASTERPLAN skal staa et andet sted (seneste MASTERPLAN-commit, <30 min; ogsaa i worktrees).
PLAN_LINE=$(git log -1 --format='%h %ct' -- docs/MASTERPLAN.md 2>/dev/null)
PLAN_SHA=${PLAN_LINE%% *}; PLAN_TS=${PLAN_LINE##* }
if [ -n "$PLAN_SHA" ] && [ $((${CHECK_NOW_MD_NOW_EPOCH:-$(date +%s)} - ${PLAN_TS:-0})) -lt 1800 ] && ! seen "plan-gap:$PLAN_SHA" && command -v node >/dev/null 2>&1; then
  PLAN_GAP=$(node "$(dirname "$0")/plan-gap-audit.mjs" --check-commit "$PLAN_SHA" 2>/dev/null)
  [ -n "$PLAN_GAP" ] && add "plan-gap:$PLAN_SHA" "$PLAN_GAP"
fi

# (5) #8331: merge-vagten (scripts/merge-guard.mjs, skrevet af auto-toget) melder PR'er med
# ejerens markoer, der har staaet stille to koersler i traek, og PR'er paa hold, der kan
# fortsaette. Vagten skriver "Spoerg ejeren nu"; det fjernes her, for agenten haandterer selv
# punktet (AGENT_HANDLES). Een linje pr. alert; noeglen bevarer "een gang pr. session" og STOP_ACTIVE.
# Kun merge-sessionen og sessionen paa PR'ens egen gren faar linjen. Grenen laeses i
# hook-inputtets cwd (#8206). Tom tekst = PR'en er merget, lukket eller af hold i mellemtiden:
# husk kun noeglen, saa opslaget ikke gentages efter hver tur.
GUARD_JS="$(dirname "$0")/merge-guard.mjs"
if [ -f "$GUARD_JS" ] && command -v node >/dev/null 2>&1; then
  GUARD_BRANCH=$(hook_enter_cwd "${HOOK_INPUT:-}"; git branch --show-current 2>/dev/null)
  # En alert skrevet af et aeldre tog kan stadig have "label hold" som aarsag. Mens merge-sessionen
  # koerer, faar andre sessioner ikke linjen. Den huskes ikke som vist, saa den kommer, hvis den stopper.
  HOLD_RE='\(anden aarsag: label hold; [^()]* koersler i traek\)\. Forslag: [^()]*$'
  while IFS=$'\t' read -r GUARD_KEY GUARD_TEXT; do
    [ -n "$GUARD_KEY" ] || continue
    if [ -z "$GUARD_TEXT" ]; then
      if [ -n "$SEEN_FILE" ] && ! seen "$GUARD_KEY"; then printf '%s\n' "$GUARD_KEY" >> "$SEEN_FILE" 2>/dev/null || true; fi
      continue
    fi
    ON_HOLD=""
    if [[ "$GUARD_TEXT" =~ $HOLD_RE ]]; then ON_HOLD=1; merge_session_elsewhere && continue; fi
    GUARD_TEXT=${GUARD_TEXT% Spoerg ejeren nu.}
    [[ "$GUARD_TEXT" == *'" har staaet paa hold siden '* ]] && ON_HOLD=1  # hold: bed aldrig om at spoerge ejeren
    [ -n "$ON_HOLD" ] || merge_session_elsewhere || GUARD_TEXT="$GUARD_TEXT Ingen anden merge-session koerer: foelg selv op, og spoerg ejeren med AskUserQuestion, hvis der mangler et ejer-valg."
    add "$GUARD_KEY" "$GUARD_TEXT"
  done < <(node "$GUARD_JS" hook-lines --now-epoch "${CHECK_NOW_MD_NOW_EPOCH:-$(date +%s)}" --session-id "$SESSION_ID" --branch "$GUARD_BRANCH" --seen-file "$SEEN_FILE" 2>/dev/null)
fi

# Output samlet warning. Fortsatte Claude allerede pga. en Stop-hook, siges intet, og noeglerne
# gemmes ikke, saa et nyt punkt kommer efter naeste tur i stedet for at gaa tabt. Det samme
# gaelder, hvis beskeden ikke kunne sendes (node eller tell-agent.sh mangler).
if [ "${#WARNINGS[@]}" -gt 0 ] && [ -z "$STOP_ACTIVE" ]; then
  OUT=$({ echo "CLOSE-OUT REMINDER:"; printf -- '- %s\n' "${WARNINGS[@]}"; printf '%s' "$AGENT_HANDLES"; } | tell_agent Stop 2>/dev/null)
  if [ -n "$OUT" ]; then
    if [ -n "$SEEN_FILE" ]; then printf '%s\n' "${KEYS[@]}" >> "$SEEN_FILE" 2>/dev/null || true; fi
    printf '%s\n' "$OUT"
  fi
fi
# En anden kode end 0 viser ejeren "stop hook problem".
exit 0
