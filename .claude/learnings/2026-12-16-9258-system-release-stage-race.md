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

Reviewet fandt to huller i første version, rettet i samme PR: akademiets to frigivelser spurgte ikke om
løbet, og en ventende frigivelse stod i vejen for en rytter, der allerede var solgt eller byttet. I et
bytte var den anden rytter flyttet med det samme, så den anden manager ville have mistet begge dele.

Næste review fandt to mere. Pensionen blev sprunget over, når manageren selv havde bestilt frigivelsen,
så rytteren endte som aktiv fri rytter. Og "indsæt, læs, fortryd" i tre kald kunne efterlade både en
handel og en frigivelse, hvis et kald fejlede, eller handlen endnu ikke var committet. Nu afgør databasen
det i én transaktion med låst rytterrække.

## Forebyggelse
- "Skriv, tjek, fortryd" over flere kald er ikke en lås. Skal to ting udelukke hinanden, så afgør det i
  én databasefunktion, der låser rækken, og bevis det med to forbindelser mod PostgreSQL 17
  (`systemRelease9258.pg17.test.js`). PGlite har kun én forbindelse og kan ikke vise fejlen.
- En kontakt, der styrer, om noget kan bestilles, må ikke også styre, om resten af koden ser det bestilte.
- En kommentar, der begrunder et manglende tjek med "han er alligevel allerede ude", peger på fejlen
  i leddet før. Ret det led, ikke kun det, man læser i.
- "Udskudt" skal have en, der udfører det bagefter. En gren, der kun springer over, er ikke en udskydelse.
- En ny spærre på en rytter skal prøves mod alt, der allerede er aftalt om ham (`pending_team_id`),
  også når kun den ene halvdel af et bytte er leveret.
- Nye systemveje, der flytter eller frigiver ryttere, skal bruge `getActiveStageRaceByRider` og
  `deferSystemReleaseUntilRaceEnds` (se `docs/GAME_INVARIANTS.md`).
- Rører du sæsonskiftet, så kør også `scripts/seasonTransitionRank9302.pg.test.mjs` mod PostgreSQL 17.
  Den ligger uden for `npm test`: hele suiten var grøn, mens CI var rød, fordi prøvens egen
  `pending_rider_releases` manglede de kolonner, skiftet nu læser.
