# Rangliste-skyggen beholdt point fra et aflyst løb (Sentry CYCLINGZONE-BW, #9262)

**Hvad:** Efter den manuelle reparation af løb 9b53c355 (#9231) viste ungdomsranglisten (skyggetabellerne, som spillerne læser) stadig point for 6 juniorryttere. Paritetstjekket fangede det næste morgen.

**Rodårsag:** Reparationsscriptet slettede `race_results` (triggeren lagde et delta i kø) og derefter `ranking_race_contrib` direkte. Da deltaet blev behandlet, var bidragene væk, så der var intet at trække fra i aggregaterne.

**Rettelse:** `insert into ranking_dirty_log(kind) values('rebuild')` (ejer-go) → fuld genberegning → paritet 0.

**Regel fremover:** Manuelle scripts sletter aldrig afledte tabeller (`ranking_*`, `*_mv`-kilder) direkte. Slet kilden og lad triggerne arbejde, eller afslut med en `rebuild`-markør og verificér `check_ranking_shadow_parity(p_maintenance=>true)` = equal. Varig vagt: #9262.
