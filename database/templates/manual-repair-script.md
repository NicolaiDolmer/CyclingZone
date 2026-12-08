# Skabelon og tjekliste: manuelle reparationsscripts (`database/manual/`)

Gælder ethvert script, der retter data i prod uden for en migration (fx et aflyst løb,
en fejlbogført præmie, en dobbelt indsættelse). Ejer-gated: ejeren ser tilstanden live og
godkender netop det skridt (AGENTS rule 38, `feedback_owner_reviews_live_before_destructive_ops`).

## Grundregel: ret kilden, aldrig det afledte

Mange tabeller er afledt af andre. Ret kun kilden, og lad triggerne og processorerne
gøre resten. Et afledt lag kan kun trække det fra, det selv har bogført
(#9262: ranglisten beholdt point fra et aflyst løb, fordi scriptet slettede
`ranking_race_contrib` direkte efter `race_results`).

| Afledt tabel | Kilde | Sådan ryddes den korrekt |
|---|---|---|
| `ranking_race_contrib`, `ranking_rider_season`, `ranking_youth_rider_season`, `ranking_team_season_ext`, `ranking_team_race_points` | `race_results`, `races`, `riders` | Slet/ret kilden. Triggeren lægger et delta i `ranking_dirty_log`, og `apply_ranking_deltas` trækker det fra. **Direkte DML afvises af DB-vagten (42501, #9262).** Er du i tvivl: `INSERT INTO public.ranking_dirty_log(kind) VALUES ('rebuild');` |
| Rangliste-matviews (`rider_rankings_mv` m.fl.) | samme | Refresh via coordinatoren (eller scriptets DEL D, som i #9231). Aldrig redigeret direkte. |

Andre afledte tabeller: slå deres skriver op (grep efter tabelnavnet i `backend/` og
`database/`) før scriptet skrives. Findes der en processor, går rettelsen gennem den.

## Tjekliste

1. **Dry-run (read-only) først**: tæl præcis, hvad der rammes. Kolonnenavne fra
   `database/schema-snapshot.json`, aldrig gættet.
2. **Backup** af hver tabel, der ændres, i et `backup_<issue>`-skema (DEL B), med
   rækketælling, der skal matche før apply.
3. **Én transaktion** for selve rettelsen. Ret **kun kilder**; ingen `DELETE/UPDATE/INSERT/TRUNCATE`
   på `ranking_*`-tabellerne (vagten stopper det alligevel og ruller hele transaktionen tilbage).
4. **Lad køen arbejde**: efter commit skal `ranking_dirty_log` være tom inden for få
   minutter (`SELECT public.get_ranking_shadow_metrics();` → `queue_length` 0).
5. **Verificér pariteten** (uden for 19-22 dansk tid):
   `SELECT public.check_ranking_shadow_parity(NULL, NULL, true);` skal give `equal`.
   `pending` = køen eller en refresh-version er i gang; vent og kør igen.
   `different` = læg en `rebuild`-markør (se ovenfor), vent ~10 min (målt 7/12), og tjek igen.
6. **Selvhelbredelse er et sikkerhedsnet, ikke en plan**: finder det daglige paritetstjek
   en forskel, lægger backenden selv én `rebuild` pr. døgn og alarmerer i Sentry. Et script
   må aldrig regne med det.
   **En alarm med `tags.self_heal` (`Ranking shadow parity differs from legacy matviews`) er en
   tilbagevendende fejl, der skal undersøges, også når pariteten bagefter er `equal`.** Rebuildet
   retter kun tallene; noget skrev forkert i skyggen eller i kilden, og det sker igen, til
   årsagen er fundet. Find den (seneste manuelle script, ny skriver, processorfejl i Railway-loggen),
   skriv postmortem, og luk først alarmen med en forklaring. `capped` betyder, at døgnets heal
   allerede er brugt, og at spillerne ser skyggens tal uændret til næste døgn eller en manuel `rebuild`.
7. **Postmortem** ved fejl: `.claude/learnings/<dato>-<slug>.md`.

## Break-glass (kun ejer, kun ved hændelse)

Skal en afledt tabel alligevel skrives direkte (fx en fejl i selve processoren), kræver det
ejerens go til netop det skridt, og det sker i én transaktion:

```sql
BEGIN;
ALTER TABLE public.<tabel> DISABLE TRIGGER ranking_shadow_write_guard;
-- ... den godkendte rettelse ...
ALTER TABLE public.<tabel> ENABLE TRIGGER ranking_shadow_write_guard;
COMMIT;
-- Bagefter: INSERT INTO public.ranking_dirty_log(kind) VALUES ('rebuild'); og punkt 5.
```
