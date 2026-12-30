# Faelles "hvorfor startede sessionen"-opslag for SessionStart-hooks (#8331).
# Sources, koeres ikke selv.
#
# Hvorfor: SessionStart fyrer ogsaa, naar en samtale forkortes (source=compact).
# Maalt 23/12: samme 22 KB startbeskeder kom igen midt i opgaven, og oprydning,
# GitHub-opslag og fetch koerte en ekstra gang. Startbeskeder hoerer til start,
# genoptag og ryd. Vagten om andre sessioner (set-active-sessions.sh) bruger IKKE
# denne fil: den skal netop ogsaa vises efter en forkortelse.
#
# Brug (foerst i scriptet, foer noget andet laeser stdin):
#   . "$(dirname "$0")/lib/hook-source.sh"
#   hook_started_by_compact && exit 0

# Exit 0 kun naar hook-inputtet siger source=compact. Intet input, en terminal eller
# ukendt indhold = 1, saa hooken koerer som foer (en besked for meget er bedre end en
# tabt). Laesningen har en tidsgraense, saa en aaben stdin aldrig holder starten.
hook_started_by_compact() {
  [ -t 0 ] && return 1
  local input
  input=$(timeout 2 cat 2>/dev/null)
  printf '%s' "$input" | tr -d '\r\n' | grep -Eq '"source"[[:space:]]*:[[:space:]]*"compact"'
}
