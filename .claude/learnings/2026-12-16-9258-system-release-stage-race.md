# 2026-12-16 · Systemet fjernede ryttere midt i et etapeløb ved sæsonskiftet (#9258)

## Symptom
Ryttere forsvandt fra et etapeløb, der var i gang, fra næste etape (Sentry CYCLINGZONE-55, 28/11).

## Rodårsag
Pensionen blev skrevet i to led, og ingen af dem spurgte, om rytteren kørte. Første led (`is_retired`)
var nok til at tage ham ud, fordi løbsindlæsningen udelukker pensionerede. Andet led (`team_id = null`)
havde en kommentar om, at et løbstjek var overflødigt, netop fordi første led allerede havde gjort skaden.
Kontraktudløb tjekkede løbet, men sprang ham kun over: intet frigav ham, når løbet var slut.
Hvilken kalder der ramte de to ryttere 28/11, er ikke bevist.

## Rettelse
Begge veje bruger #8153's `pending_rider_releases`. Pensionen står i udviklingsloggen, og `is_retired`
sættes først, når løbet er slut. Tvangssalg ved gæld springer ryttere i løb over.

## Forebyggelse
- En kommentar, der begrunder et manglende tjek med "han er alligevel allerede ude", peger på fejlen
  i leddet før. Ret det led, ikke kun det, man læser i.
- "Udskudt" skal have en, der udfører det bagefter. En gren, der kun springer over, er ikke en udskydelse.
- Nye systemveje, der flytter eller frigiver ryttere, skal bruge `getActiveStageRaceByRider` og
  `deferSystemReleaseUntilRaceEnds` (se `docs/GAME_INVARIANTS.md`).
