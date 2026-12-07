# 2026-12-05 · #6061-kompensationen stoppede på løbshistorik fra en tidligere sæson (#6490)

## Symptom
Første prøvekørsel af genafregningen af 4/12 (spildag 27, 100 juniorer) stoppede med
"Canonical load/schedule mismatch", før noget var regnet.

## Rodårsag
`buildHistoricalRaceEvidence` (calculate6061Compensation.mjs) fik rytterens `training_race_loads` fra
alle sæsoner, men `races`/`race_stage_schedule` kun fra den beregnede sæson. En belastning fra sidste
sæson fandt derfor intet løb og blev læst som et misforhold. 42 af de 100 ryttere havde 449 belastninger
fra S6. #8606 (sene ryttere 20/11-23/11) ramte det aldrig: de ryttere var nye og havde ingen tidligere sæson.

## Rettelse
Belastninger uden for de beregnede sæsoner er ikke bevis (et slot-nøgle bærer sæsonen, så de kan aldrig
fylde et slot her). Et misforhold i den beregnede sæson stopper stadig. Test i calculate6061Compensation.test.mjs.

## Forebyggelse
- Når en læsning er afgrænset (her: sæson), skal alle input til samme sammenligning have samme afgrænsning.
  Testfixtures med kun én sæson skjuler fejlen; testen her har bevidst en belastning fra en anden sæson.
- Kør altid et read-only preview mod prod-data, før en reparation præsenteres for ejeren. Fixtures alene
  havde ikke fundet den.
