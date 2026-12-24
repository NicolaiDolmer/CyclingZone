# Postmortem · 2026-12-23 · PowerShells opstartsfil væltede ops-script-tests

## Hvad skete der?
`ops-script-tests` blev rød mindst fire gange 19-23/12, uden at koden fejlede. Tre af gangene var det på main, og 22/12 og 23/12 låste merge-toget sig. Fra den første fejl kunne ingen `pwsh` starte i resten af trinnet.

## Root cause
PowerShell gemmer en opstartsfil (`StartupProfileData-NonInteractive`) i sin cachemappe og læser den ved næste start. Alle prøver i et job deler filen. Er den først ødelagt, dør hver ny proces med `The given assembly name was invalid`.

Målt på GitHubs egen maskine: en ødelagt fil gav præcis den fejl i 99 af 100 opstarter. Hvad der ødelægger filen, er ikke vist. Mange samtidige opstarter genskabte ikke fejlen i 81 runder à 25; én runde faldt, men med en anden fejl.

## Fix
`.github/workflows/ci.yml` sætter `DOTNET_MultiCoreJitMinNumCpus` for alle jobs, for `static-guards` starter også mange `pwsh`. Så bliver filen hverken læst eller skrevet: 0 fejl i 100 opstarter med en ødelagt fil.

## Forhindret-fremover
`scripts/pwsh-startup-cache.test.mjs` ødelægger en fil med vilje og kræver, at `pwsh` starter med indstillingen. Tåler en ny PowerShell filen, siger prøven, at indstillingen måske kan fjernes.

## Læring
Kør ikke bare om, når en prøve fejler tilfældigt. Fejler alt efter det første fald, så led efter en fil, som processerne deler.
