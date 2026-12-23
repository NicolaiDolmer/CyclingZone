# Postmortem · 2026-12-23 · Den aftalte fordeling af potentiale var bygget, men aldrig koblet til

## Hvad skete der?
Ejeren godkendte 21/11, at nye ungdomsryttere skal have samme fordeling af potentiale som resten af spillet. Koden blev merget samme dag. Sagen blev lukket 30/11. Alligevel blev alle nye ungdomskuld trukket med den gamle fordeling helt til 23/12, hvor ejeren spurgte, om akademierne følger den.

## Root cause
`loadAcademyPotentialP` havde ingen kaldere i spillet, kun prøver. Generatoren kunne tage imod fordelingen, men ingen sendte den med, og tallene var aldrig skrevet i `private_config`. Prøverne var grønne, fordi de prøvede hver del for sig. Listen på sagen sagde "3 Tændt: mangler", og den blev lukket uden det bevis.

Skriveprogrammet `setPrivateConfig.mjs` ville også have afvist tallene, fordi nøglen ikke stod i registret.

## Fix
Kernen for alle nye kuld til managerhold, `seedAcademyCohortForTeam`, henter nu selv fordelingen. Ingen af vejene (ugens hold, nye hold, sæsonskiftet, bestyrelsens gave) kan derfor glemme den. Nøglen står i registret og bliver afvist, hvis akademiets faktor mangler.

## Forhindret-fremover
`backend/lib/academyAgreedDistribution8521.test.ts` går gennem spillets kode og fejler, hvis et sted trækker et ungdomskuld uden at sende fordelingen med. Den prøver også hele vejen fra indstillingen til den gemte rytter.

## Læring
En læser uden kalder er ikke en færdig funktion. Prøv vejen fra indstilling til gemt række, og luk først sagen, når virkningen er set i driften.
