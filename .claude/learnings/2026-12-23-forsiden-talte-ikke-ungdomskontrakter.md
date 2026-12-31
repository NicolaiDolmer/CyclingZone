# Postmortem · 2026-12-23 · Forsiden talte ikke ungdomskontrakter med

## Hvad skete der?
Linjen "rytteres kontrakter udløber ved sæsonskiftet" på forsiden talte kun førsteholdet. Hold, hvor kun U23-ryttere eller juniorer udløb, så slet ingen linje. Indbakken, hjælpen og fanen Kontrakter talte alle trupper.

## Root cause
Linjen (#1150) genbrugte forsidens rytterliste, der kun er førsteholdet, fordi den også bruges til loftet over holdets størrelse (#1308). Det passede, så længe skiftet kun frigav førsteholdet. Da #5864 (7/10) lod skiftet frigive ungdomsryttere, blev indbakken og hjælpen rettet (#7274), men ikke forsiden. Prøven af linjen svarede alle ryttere uanset opslagets filter og kunne derfor ikke opdage det.

## Fix
`readCore` i `dashboardData.ts` henter alle trupper. `riders` er stadig kun førsteholdet, og `roster` er alle. Reglen ligger i `ridersExpiringAtTransition` (`contractExpiryNotice.js`). En solgt rytter tæller ikke, for den slippes ikke fri (#9258).

## Forhindret-fremover
`9785-dashboard-contracts.spec.ts` svarer som databasen: et filter i opslaget fjerner rækkerne. Den er rød på den gamle udgave.

## Læring
Når en regel i skiftet får flere ryttere med, så søg efter alle steder, der viser det samme tal. En prøve, der svarer på et opslag, skal følge opslagets filtre.
