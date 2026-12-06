# 2026-12-05 · Træningsafstemning ventede på bevis fra løb, der aldrig kunne starte (#6490 / #9205)

## Symptom
Hver nat pingede #ops ejeren: "Training settlement needs reconciliation". Den 4/12 stod 26 holds
træning (100 juniorer, spildag 27) i `needs_reconciliation`, og Sentry CYCLINGZONE-BT ("No start list")
fyrede hvert minut.

## Rodårsag
Fem junior-OWT-løb (etape 1, spildag 27) havde intet felt efter autofyld og feltgulv
(`filterTeamsBelowMinimumEntries`). Motoren kastede "No start list", og løbet blev stående i
`scheduled`. Scheduleren prøvede igen hvert minut, i det uendelige. Træningsafregningen
(`resolveTrainingDateReadiness`) regnede autopick-kandidaterne som mulige deltagere og ventede på
løbsbevis, der aldrig kom. Kl. 02:00 lukkede fristen datoen som `needs_reconciliation`, som er terminal.

Kort sagt: "et løb uden felt" havde ingen slut-tilstand. Det var hverken afholdt eller aflyst, så både
scheduleren og træningen ventede for evigt.

## Rettelse (ejer-valg A, 5/12)
- Ny slut-tilstand: `races.cancelled_at` + `cancel_reason = 'no_field'` (status `completed`,
  `prize_paid_at` sat, så stall-vagten er tavs). Atomisk, fail-closed RPC
  `cancel_race_without_field`: aflyser kun et løb, der beviseligt aldrig startede.
- Motoren kalder den kun ved en rigtig start (etape 1, persist), når feltet er tomt efter autofyld og gulv.
- Træningen springer aflyste løb over: et aflyst løb er aldrig en aktivitet.
- Spillerne ser det i kalenderen, på løbssiden, i ungdomskalenderen og i indbakken.
- Deploy-vindue (#2642): manglende kolonne eller funktion giver den gamle adfærd, ingen fejl.

## Forebyggelse
- Hver tilstand, en scheduler kan prøve igen, skal have en slut-tilstand. Et "kan aldrig lykkes"-fald,
  der kun kaster, bliver til en uendelig løkke plus en evig ventende afhængighed.
- Når en afregning venter på bevis fra et andet system, skal det system kunne sige "det her sker ikke".
- Genafregningen af 4/12 er et separat, ejer-gated skridt: backup, dry-run, ejeren ser tallene live.
