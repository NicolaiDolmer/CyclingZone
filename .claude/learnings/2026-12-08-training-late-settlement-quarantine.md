# 2026-12-08 — Sen afregning satte næste træningsdato i falsk karantæne (#6470, Sentry CYCLINGZONE-A6)

## Hvad skete
7/12 blev registreret 11:02 UTC og frøs rytternes form/træthed. 6/12 blev først afregnet 13:30 (efter #9256) og skrev ny træthed. Ved 7/12's afregning kl. 19 var "nu" forskellig fra det frosne, så 3 ryttere på ét hold røg i karantæne (`unsafe_current_state`), datoen fik `needs_reconciliation`, og alarmen gik.

## Rodårsag
Frossen udgangstilstand pr. dato antog, at den forrige dato altid var afregnet før den næste blev registreret. En sen afregning brød den antagelse, og der fandtes ingen vej ud af en karantæne, som beviseligt kun skyldtes den forrige dags egen kvittering.

## Rettelse (#9282, 5683706)
- Regel 1: commit re-baseliner en senere, uberørt frosset dato i samme transaktion; commit afviser en kvittering regnet fra et forældet udgangspunkt.
- Regel 2: sweepen heler en karantæne, som kun en tidligere `complete` afregning forklarer (strenge betingelser, én gang pr. rytter/dato, arkiveret i `training_quarantine_heals`).
- Prod 8/12: helet 07:00 UTC, 7/12 `complete`, ingen dobbelt træning.

## Forebyggelse
- Frosset tilstand + forsinket forrige skridt = altid en "hvem re-baseliner?"-regel i samme transaktion.
- En karantæne skal have en automatisk, bevisbaseret vej ud, ellers koster hver tidsforskydning spillerne en dags træning.
- Tidsvindue: heling virker kun, før noget har brugt rytterne på datoen. Merge + deploy før næste afregning er en del af rettelsen.
- Opfølgning: #9287 (rækkefølge af missing_evidence), docs #9286.
