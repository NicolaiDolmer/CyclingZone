# Postmortem · 2026-12-15 · Blinde vagter (drift-monitor, kalender-audit, styringsrapport)

## Hvad skete der?
Flere automatiske vagter meldte rødt eller målte slet intet i dagevis, uden at nogen opdagede det. Drift-monitoren fejlede på lønloftet. Kalender-audit 12/12 stoppede ved første timeout. Den ugentlige styringsrapport fejlede hver søndag.

## Root cause
1. Drift-monitorens lønloft var en hårdkodet konstant, der ikke fulgte løn-formlen. Desuden læste den kun første side af rækkerne (PostgREST-loft), så tallene var ufuldstændige.
2. `verify-invariants` behandlede én RPC-timeout (57014) som fatal. Én langsom tjek dræbte dermed alle de andre invarianter.
3. Styringsrapporten prøvede at pushe til den beskyttede main (GH006).

## Fix
- #9361 (b5bf6fb4) og 7b2ea7178: lønloftet afledes af løn-formlen, og rækker hentes med `fetchAllPages`.
- #9362 (2e5be919):
  - Dublet-tjekket får ét genforsøg og står ellers som "IKKE MAALT" (rødt), mens resten stadig måles.
  - Rapporten bliver i run-artifactet, og publish-jobbet har kun `issues:write`.

## Forhindret-fremover
- Nye tests for dublet-invarianten.
- `check-workflow-checkout.mjs` er opdateret.
- En vagt, der ikke kan måle, skal sige "ikke målt" højt, aldrig tie og aldrig vælte de andre målinger.

## Læring
En vagt, der fejler på samme måde hver dag, er en blind vagt. Rodårsagen var tre gange den samme: vagten byggede på en antagelse om sine omgivelser, som senere holdt op med at være sand (en konstant, én side rækker, push-ret til main). Udled grænser fra kilden og hent alle sider. En enkelt fejl må ikke stoppe de andre målinger.
