# Postmortem · 2026-12-23 · PowerShells opstartsfil væltede ops-script-tests

## Hvad skete der?
`ops-script-tests` blev rød tre gange på to døgn, uden at koden fejlede. To af gangene var det på main, og så låste merge-toget sig. Fra den første fejl kunne ingen `pwsh` starte i resten af trinnet.

## Root cause
PowerShell gemmer en opstartsfil (`StartupProfileData-NonInteractive`) i sin cachemappe og læser den ved næste start. Mange prøver starter `pwsh` samtidig, og de deler filen. Er den først ødelagt, dør hver ny proces med `The given assembly name was invalid`.

Målt på GitHubs egen maskine: en ødelagt fil gav præcis den fejl i 99 af 100 opstarter. Uden rettelsen gav 2.025 samtidige opstarter ét nedbrud. Hvem der ødelægger filen, er ikke set direkte.

## Fix
`ops-script-tests` sætter `DOTNET_MultiCoreJitMinNumCpus` i `.github/workflows/ci.yml`. Så bliver filen hverken læst eller skrevet: 0 fejl i 100 opstarter med en ødelagt fil og 0 i 1.300 samtidige.

## Forhindret-fremover
`scripts/pwsh-startup-cache.test.mjs` ødelægger en fil med vilje og kræver, at `pwsh` falder uden indstillingen og starter med den.

## Læring
Kør ikke bare om, når en prøve fejler tilfældigt. Fejler alt efter det første fald, så led efter en fil, som processerne deler.
