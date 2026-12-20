# Postmortem · 2026-12-18 · Ryddet-mærket blev skrevet uden for holdudtagelsens transaktion (#9504)

## Hvad skete der?
En manager der ryddede et løbs hold kunne få det fyldt automatisk igen. Mærket i `race_entry_clears` blev skrevet af backend i et separat kald, før eller efter RPC'en `replace_manager_race_selections`. Det gav tre huller. En afvist eller delvis gemning efterlod et mærke uden et tomt hold. To faner kunne ende med et tomt hold uden mærke. Oprydningen efter en gemning kunne også slette et nyere mærke fra "Ryd dag/alt".

## Root cause
Hold og mærke var to skrivninger uden fælles transaktion og lås. Holdet blev skrevet under RPC'ens teamlås (`pg_try_advisory_xact_lock`) og den deferrede constraint. Mærket blev skrevet bagefter med almindelige PostgREST-kald, som ingen af delene dækkede.

## Fix
- #9533 (`5e876b1c`, migration `database/2026-12-17-9504-clear-mark-in-selection-rpc.sql`): RPC'en sletter mærket, når et løb får ryttere. Den sætter mærket ved `cleared: true` på et tomt hold. Alt sker i samme transaktion som holdet. Signatur og rettigheder er uændrede, og migrationen har `lock_timeout = 3s`.
- #9506 (`65b8cd90`): enkelt- og bulk-PUT sender `cleared: true` i stedet for at skrive mærket selv. Flettet ind i #9507 (`e3a25d9f`).

## Forhindret-fremover
- `backend/lib/testdb/clearMarkInSelection9504.pg.test.js` kører mod rigtig PostgreSQL med flere forbindelser. Den dækker to faner i begge rækkefølger, rollback, sen fejl og lås på løbsrækken. I CI kører den på PG17 i backend shard 2. PGlite har kun én forbindelse og kan ikke vise låse.
- `backend/lib/clearedSquad9504.test.js` dækker afvist gemning, tabt svar og to faner på route-niveau.

## Læring
- To skrivninger der skal være enige, hører hjemme i samme transaktion. Det gælder her holdet og dets markør. Kan den ene ikke flyttes ind i den andens RPC, skal den have samme lås.
- Når en PG-testklynge ikke starter i CI, skal fejlbeskeden indeholde `pg_ctl`-output og slutningen af server.log. Loggen forsvinder med runneren. Første CI-kørsel fejlede med "pg_ctl exited 1", og grunden kunne ikke ses (rettet i `b76b052a`).
- Brug ikke faste testporte i det flygtige portområde (32768-60999). Lad OS'et vælge med port 0 (`CZ9504_PG_PORT=auto`, `611ee32b`). #9302 (54834) og #9258 (54835) bruger stadig faste porte i det område.
