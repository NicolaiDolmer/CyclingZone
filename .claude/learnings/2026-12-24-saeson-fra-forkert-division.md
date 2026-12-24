# Sæsonmatrixen viste en tidligere sæson fra holdets nuværende division

**Symptom:** `/planning/workbench?mode=season` for en afsluttet sæson viste den nuværende divisions løb, alle med 0 udtagne, for hold der har skiftet division.

**Rodårsag:** `GET /api/races/selection/season` filtrerede på `teams.league_division_id` uanset sæson. Kalenderen (#6875) og Formplan (#3018) slog allerede sæsonens division op, men matrixen fik aldrig samme rettelse. Fejlen var gammel; den blev tydelig, da den nye tidslinje begyndte at bruge matrixens løb i stedet for kalenderens.

**Rettelse:** `resolveSeasonMatrixPoolId` bruger `resolveTeamDivisionForSeason`. Aktuel og kommende sæson er uændret. Et hold uden slutstilling i sæsonen får den tomme besked, aldrig den nuværende divisions løb.

**Forebyggelse:** prøver for rykket op, rykket ned, uændret og nyt hold kører selve opslaget. Prøv altid en tidligere sæson på et hold, der har skiftet division, når en sæsonvisning får ny datakilde.
