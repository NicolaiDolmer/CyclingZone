# Én tilkøbt rytter stoppede hele holdets træning (#9700)

**Symptom:** Træningsafslutningen fejlede for nogle nye hold fra 20/12 og blev ved. Den købte rytter fik ingen træning, og holdets datoer blev ikke gjort færdige.

**Rodårsag:** En pulje, der åbner midt i sæsonen, kopierede de resterende løb, men talte løbsdagene forfra fra 0 (#9307). Kvitteringer har nøglen (rytter, sæson, løbsdag). En rytter købt fra en anden pulje havde derfor allerede brugt numrene i starten af sæsonen.

**Følgefejl, som aldrig nåede at ske:** Puljens akse var kortere end sæsonens 140 løbsdage, så dens sidste dato ville have fået 4 i stedet for 5 træningsdage. Samme rettelse fjerner den.

**Første forsøg var forkert:** Vi satte rytteren i karantæne, så resten af holdet kunne gøres færdigt. Det skjulte fejlen og lod rytteren stå uden træning. Ejeren afviste det med rette.

**Rettelse:** Nye puljer beholder sæsonens numre, både i koden og i databasens kontrol. De puljer, der allerede var åbnet, rettes én gang med `scripts/ops/9700-align-extra-pool-race-days.sql` efter ejerens ja.

**Forebyggelse:**
- `assertOverflowCalendarFits` og `smart_signup` afviser en pulje, der tæller fra 0.
- `extraPoolRaceDays9700.pglite.test.js` køber en rytter ind i en ekstra pulje og kører den rigtige træning.
- Spørg altid "hvorfor er numrene ens?", før en rytter eller et hold tages ud af en beregning.
- Et nummer, der indgår i en nøgle på tværs af puljer, skal betyde det samme i alle puljer.
