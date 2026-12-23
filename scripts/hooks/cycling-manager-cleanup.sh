#!/usr/bin/env bash
# cycling-manager: SessionStart self-heal
# - Pulls main if behind origin (FF-only, never destructive)
# - Removes stale claude/* worktrees that are fully merged to origin/main
# - Removes orphan disk dirs in .claude/worktrees/ (unused ones only, contents archived first)
# - Removes merged local feature branches without worktrees (claude/* feat/* fix/* chore/* docs/* ci/* refactor/*)
# - Skips the current session's own worktree (impossible to remove from inside)
# - Skips dirs a live session works in, and dirs with activity in last 30 min
# - Writes one line to .claude/run/worktree-cleanup.log; never a message in the session
# Always exits 0; never blocks Claude session start.
#
# Cross-PC: REPO root is detected via `git rev-parse --show-toplevel` from CWD,
# so the same script works on any PC regardless of where the repo lives.
# Only runs when CWD is inside a CyclingZone/cycling-manager repo (verified via
# origin remote URL).
#
# Ydelse (#8240): hooken har 10 s timeout og ramte den i 52 af 55 sessioner, saa
# oprydningen blev afbrudt midtvejs. Derfor koeres hvert git-opslag EEN gang for
# hele repoet (worktree-liste, flettede grene, aktuel gren) i stedet for 3-4
# git-processer pr. gren, der hentes kun een gang fra origin, og fjernelse af
# flettede worktrees sker i EEN samlet pwsh-koersel (aldrig pwsh pr. worktree).
# Sikkerheden er uaendret: samme filtre, samme aktivitets-vagt, og worktrees
# fjernes stadig kun via Remove-WorktreeSafely (#6687/#7446/#7837).

set +e

# Kraever bash 4+ (declare -A, printf %(%s)T). Fail-open: et hook maa aldrig blokere paa gammel bash.
[ "${BASH_VERSINFO[0]:-0}" -ge 4 ] || exit 0

# #8331: ikke igen, naar samtalen bare forkortes.
# shellcheck source=lib/hook-source.sh
. "$(dirname "$0")/lib/hook-source.sh"
hook_started_by_compact && exit 0

CWD="$PWD"
# Sikkerhed (Codex/Vercel 16/11): loggen skal have et unikt, sikkert navn pr. kørsel.
# Et fast navn i en delt tmp-mappe kan peges om via et symlink og tømme en anden fil.
# Fejler mktemp, skrives der ingen log (aldrig et forudsigeligt navn).
LOG="$(mktemp -t cm-cleanup.XXXXXX 2>/dev/null)" || LOG=/dev/null
[ -n "$LOG" ] || LOG=/dev/null
# Logfilen slettes igen ved afslutning (ogsaa ved exit midtvejs); /dev/null roeres aldrig.
trap '[ "$LOG" = /dev/null ] || rm -f -- "$LOG"' EXIT
exec 2>"$LOG"

# Detect repo root portably. Skip silently if not in a git repo.
REPO="$(git rev-parse --show-toplevel 2>/dev/null)"
[ -z "$REPO" ] && exit 0

# Only run for CyclingZone/cycling-manager. Other repos must not be touched.
REMOTE_URL="$(git -C "$REPO" config --get remote.origin.url 2>/dev/null)"
case "$REMOTE_URL" in
  *CyclingZone*|*cycling-manager*) ;;
  *) exit 0 ;;
esac

# Counters for end-of-run summary.
REMOVED_WTS=0
REMOVED_DIRS=0
REMOVED_BRANCHES=0

# Current worktree top = REPO (rev-parse ovenfor koerte fra CWD).
CURRENT_WT="$REPO"

cd "$REPO" || exit 0

# Helper: fjern flere mapper i EEN pwsh (#8240). $1 = PowerShell-kaldet, hvor $p er stien;
# resten er stierne. Skriver "REMOVED <indeks>" for hver fjernet mappe: indekset, ikke
# stien, saa konsol-kodning aldrig kan forvanske svaret. Stierne gives som PowerShell-
# strenge med fordoblede apostroffer, og stdin lukkes, saa pwsh aldrig laeser hookens input.
ps_q() { local s="${1//\'/\'\'}"; printf "'%s'" "$s"; }
remove_batch() {
  local call="$1" list="" p
  shift
  for p in "$@"; do list="${list:+$list,}$(ps_q "$p")"; done
  pwsh -NoProfile -NonInteractive -Command ". $(ps_q "$REPO/scripts/lib/archive-worktree-unversioned.ps1"); \$l = @($list); for (\$i = 0; \$i -lt \$l.Count; \$i++) { \$p = \$l[\$i]; if (($call).Ok) { [Console]::Out.WriteLine('REMOVED ' + \$i) } }" </dev/null 2>>"$LOG"
}

# Helper: convert C:/foo/bar -> /c/foo/bar for MSYS stat/rm compatibility.
to_unix_path() {
  cygpath -u "$1" 2>/dev/null || echo "$1"
}

# Helper: dir mtime in seconds since epoch (portable across MSYS variants).
# Always normalize via cygpath since git porcelain emits C:/ paths.
dir_mtime() {
  local p="$(to_unix_path "$1")"
  stat -c %Y "$p" 2>/dev/null || stat -f %m "$p" 2>/dev/null || echo 0
}

# Referencetid: systemuret. Tests giver et fast tidspunkt via CZ_CLEANUP_NOW_EPOCH
# (AGENTS.md regel 16: ingen test maa laese det rigtige ur). Kun et rent heltal bruges.
if [[ "${CZ_CLEANUP_NOW_EPOCH:-}" =~ ^[0-9]+$ ]]; then
  NOW_EPOCH="$CZ_CLEANUP_NOW_EPOCH"
else
  printf -v NOW_EPOCH '%(%s)T' -1
fi
ACTIVITY_GUARD_SEC=1800  # 30 minutes

# 0. Laas mapper, som en levende session arbejder i, og frigiv dem bagefter (#8331). Staar
# FOER hentningen fra origin: hooken afbrydes efter 10 s, og laasen maa ikke vaere det, der ryger.
# pwsh startes kun, naar en session staar i .claude/worktrees, eller en af vores laase findes.
SESSIONS_DIR="${CZ_CLAUDE_SESSIONS_DIR:-$HOME/.claude/sessions}"
if grep -qsE '"cwd"[^,]*\.claude[\\/]+worktrees' "$SESSIONS_DIR"/*.json || grep -qs '^cz-session' "$(git rev-parse --git-common-dir)"/worktrees/*/locked; then
  pwsh -NoProfile -NonInteractive -Command ". $(ps_q "$REPO/scripts/lib/archive-worktree-unversioned.ps1"); Sync-SessionLocks -RepoRoot $(ps_q "$REPO")" </dev/null >/dev/null 2>>"$LOG"
fi

# 1. Sync with origin: ONE fetch, then the same FF-only merge `git pull --ff-only
#    origin main` did (merger ind i den udtjekkede gren, hvilken som helst; kun en
#    fast-forward flytter den, ellers sker intet). Tidligere hentede pull'en en gang til.
#    Sikkerhed (Vercel 16/11): hent KUN main med eksplicit refspec og brug det fuldt
#    kvalificerede navn. Et tag ved navn "origin/main" ville ellers vinde over
#    remote-branchen og kunne fast-forwarde til ugennemgaaet kode, som hooks derefter koerer.
MAIN_REF="refs/remotes/origin/main"
if git fetch --quiet --no-tags origin "+refs/heads/main:$MAIN_REF"; then
  git merge --ff-only --quiet "$MAIN_REF" >/dev/null
fi

# Alle opslag koeres een gang for hele repoet (#8240).
WT_PORCELAIN="$(git worktree list --porcelain)"
CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null)"
declare -A MERGED=()      # lokale grene der er fuldt flettet til origin/main
declare -A CHECKED_OUT=() # grene der er tjekket ud i et worktree
declare -A TRACKED=()     # worktree-stier git kender
declare -A LOCKED=()      # laaste worktrees, som skal staa
while IFS= read -r br; do
  [ -n "$br" ] && MERGED["$br"]=1
done < <(git for-each-ref --merged "$MAIN_REF" --format='%(refname:short)' refs/heads/ 2>/dev/null)

WT_LIST=()   # "sti<TAB>gren" for claude/*-worktrees
wt=""
while IFS= read -r line; do
  case "$line" in
    "worktree "*) wt="${line#worktree }"; TRACKED["$wt"]=1 ;;
    "locked"|"locked "*) LOCKED["$wt"]=1 ;;
    "branch refs/heads/"*)
      br="${line#branch refs/heads/}"
      CHECKED_OUT["$br"]=1
      [ -n "$wt" ] && WT_LIST+=("$wt"$'\t'"$br")
      ;;
  esac
done <<<"$WT_PORCELAIN"

# 2. Sweep merged claude/* worktrees under .claude/worktrees/.
REMOVE_PATHS=()
declare -A REMOVE_BRANCH=()
for entry in "${WT_LIST[@]}"; do
  wt="${entry%%$'\t'*}"
  branch="${entry#*$'\t'}"
  case "$branch" in claude/*) ;; *) continue ;; esac
  case "$wt" in *.claude/worktrees/*) ;; *) continue ;; esac

  # Skip current session's own worktree.
  [ "$wt" = "$CURRENT_WT" ] && continue

  # Laast: en session eller et andet program bruger mappen.
  [ -n "${LOCKED[$wt]:-}" ] && continue

  # Only delete if fully merged to origin/main.
  [ -n "${MERGED[$branch]:-}" ] || continue

  # Skip worktrees with recent activity (likely concurrent session).
  WT_MTIME="$(dir_mtime "$wt")"
  if [ "$WT_MTIME" -gt 0 ] && [ $((NOW_EPOCH - WT_MTIME)) -lt "$ACTIVITY_GUARD_SEC" ]; then
    continue
  fi

  REMOVE_PATHS+=("$wt")
  REMOVE_BRANCH["$wt"]="$branch"
done

if [ "${#REMOVE_PATHS[@]}" -gt 0 ]; then
  # #6687/#7446: links ud foerst, ellers foelger '--force' en junction og toemmer maalet.
  # #7837: links ud + arkiv af alt ikke-versioneret (ogsaa ignorerede filer) foer fjernelse.
  # #8331: funktionen naegter selv, hvis en levende session arbejder i mappen.
  while IFS= read -r line; do
    line="${line%$'\r'}"
    case "$line" in
      "REMOVED "*)
        idx="${line#REMOVED }"
        case "$idx" in ''|*[!0-9]*) continue ;; esac
        wt="${REMOVE_PATHS[$idx]:-}"
        branch="${REMOVE_BRANCH[$wt]:-}"
        [ -n "$branch" ] || continue
        REMOVED_WTS=$((REMOVED_WTS + 1))
        unset -v 'CHECKED_OUT[$branch]'
        if git branch -D "$branch" >/dev/null; then
          REMOVED_BRANCHES=$((REMOVED_BRANCHES + 1))
          unset -v 'MERGED[$branch]'
        fi
        ;;
    esac
  done < <(remove_batch "Remove-WorktreeSafely -WorktreePath \$p -RepoRoot $(ps_q "$REPO")" "${REMOVE_PATHS[@]}")

  # 2b skal se worktree-listen EFTER fjernelserne (som foer).
  TRACKED=()
  while IFS= read -r line; do
    case "$line" in "worktree "*) TRACKED["${line#worktree }"]=1 ;; esac
  done < <(git worktree list --porcelain)
fi

# 2b. Sweep orphan disk dirs in .claude/worktrees/ — dirs without valid .git link.
# #8331: en mappe uden .git KAN vaere i brug (22/12 arbejdede en session i en, der var
# toemt under den). Remove-OrphanDirSafely fjerner derfor kun en mappe, som ingen session
# eller andet program bruger, og som har ligget stille; indhold arkiveres og kontrolleres
# foerst (regel 38). Resten bliver liggende og vises af close-out-cleanup.ps1.
ORPHANS=()
for d in "$REPO"/.claude/worktrees/*/; do
  [ -d "$d" ] || continue
  d_clean="${d%/}"
  d_norm="$(cygpath -m "$d_clean" 2>/dev/null || echo "$d_clean")"

  # Skip current session's worktree (rm would fail anyway).
  [ "$d_norm" = "$CURRENT_WT" ] && continue
  case "$CWD" in "$d_clean"|"$d_clean"/*) continue ;; esac

  # Skip if git tracks this path — already handled by step 2.
  [ -n "${TRACKED[$d_norm]:-}" ] && continue

  # Real worktree dirs have a .git file pointing to .git/worktrees/<name>.
  # If .git file is present AND its admin record exists, leave it alone —
  # something is using it (even if `git worktree list` doesn't show it).
  if [ -f "$d_clean/.git" ]; then
    admin_path="$(sed -n 's/^gitdir: //p' "$d_clean/.git" 2>/dev/null)"
    if [ -n "$admin_path" ] && [ -d "$admin_path" ]; then
      continue
    fi
  fi

  ORPHANS+=("$d_norm")
done
if [ "${#ORPHANS[@]}" -gt 0 ]; then
  while IFS= read -r line; do
    case "$line" in "REMOVED "*) REMOVED_DIRS=$((REMOVED_DIRS + 1)) ;; esac
  done < <(remove_batch "Remove-OrphanDirSafely -Path \$p -NowUtc ([DateTimeOffset]::FromUnixTimeSeconds($NOW_EPOCH).UtcDateTime) -QuietMinutes $((ACTIVITY_GUARD_SEC / 60))" "${ORPHANS[@]}")
fi

# 2c. Sweep merged local feature branches with no worktree attached.
# Common prefixes for branches that ship via PR and become orphans.
# Samme filtre som foer, men fra de allerede hentede maengder i stedet for 3-4
# git-processer pr. gren, og EEN `git branch -D` for dem alle (#8240).
DELETE_BRANCHES=()
for br in "${!MERGED[@]}"; do
  case "$br" in claude/*|feat/*|fix/*|chore/*|docs/*|ci/*|refactor/*) ;; *) continue ;; esac
  # Skip if any worktree currently uses this branch.
  [ -n "${CHECKED_OUT[$br]:-}" ] && continue
  # Skip current branch.
  [ "$br" = "$CURRENT_BRANCH" ] && continue
  DELETE_BRANCHES+=("$br")
done
if [ "${#DELETE_BRANCHES[@]}" -gt 0 ]; then
  while IFS= read -r line; do
    case "$line" in "Deleted branch "*) REMOVED_BRANCHES=$((REMOVED_BRANCHES + 1)) ;; esac
  done < <(LC_ALL=C LANGUAGE=C git branch -D -- "${DELETE_BRANCHES[@]}" 2>>"$LOG")
fi

# 3. Clean admin records for already-deleted worktree directories.
git worktree prune

# 4. Spor i en lokal logfil, ingen besked i samtalen (#8331): der er intet, ejeren skal goere.
if [ $((REMOVED_WTS + REMOVED_DIRS + REMOVED_BRANCHES)) -gt 0 ] && mkdir -p "$REPO/.claude/run"; then
  printf '%(%F %T)T ryddet: %d worktree(s), %d mappe(r), %d gren(e)\n' "$NOW_EPOCH" "$REMOVED_WTS" "$REMOVED_DIRS" "$REMOVED_BRANCHES" >>"$REPO/.claude/run/worktree-cleanup.log"
fi

exit 0
