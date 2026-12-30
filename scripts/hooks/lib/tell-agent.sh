# Faelles vej for hook-beskeder, som agenten skal handle paa (#8331). Sources, koeres ikke selv.
#
# Hvorfor: Claude Code viser systemMessage til ejeren, og decision:block giver ejeren linjen
# "stop hook problem". Kun hookSpecificOutput.additionalContext gaar til Claude alene
# (afproevet 23/12 i rigtige sessioner). Ved Stop fortsaetter Claude og kan rette punktet;
# naeste Stop har stop_hook_active=true. Skriv derfor aldrig systemMessage i et hook-script.
#
# Brug:
#   . "$(dirname "$0")/hooks/lib/tell-agent.sh"
#   printf '%s' "$TEKST" | tell_agent Stop

# Afslutningen paa enhver besked, der beder agenten rette noget.
AGENT_HANDLES='Ejeren ser ikke denne besked og skal ikke have den genfortalt: naevn hverken beskeden eller punkterne i dit svar. Ret selv det, der hoerer til dit arbejde, og goer intet ved resten. Er der intet at rette, saa afslut med et enkelt punktum. Er noget gaaet i stykker for spillerne eller paa main, saa sig det til ejeren med dine egne ord. Spoerg kun ejeren, naar noget er ejerens beslutning, og altid med AskUserQuestion.'

# tell_agent EVENT < tekst. Codex' dokumentation naevner ikke additionalContext ved Stop, saa
# der beholdes decision:block (CZ_HOOK_RUNTIME saettes af run-codex-hook.ps1).
tell_agent() {
  node -e '
    const text = require("fs").readFileSync(0, "utf8");
    const event = process.argv[1];
    if (!text.trim()) process.exit(0);
    const out = event === "Stop" && process.env.CZ_HOOK_RUNTIME === "codex"
      ? { decision: "block", reason: text }
      : { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
    console.log(JSON.stringify(out));
  ' "$1"
}
