# Drejebog: frigiv ryttere ved en fair play-sanktion (#9117)

Når et hold lukkes eller mister ryttere, fordi det har brudt reglerne for Financial Fair Play, skal årsagen stå i ejerskabsloggen. Rytterens historik viser den derefter som "Released: <hold> broke the Financial Fair Play rules". Uden årsagen ser frigivelsen ud som en almindelig udgang, og årsagen må udledes bagefter (sket 9/11, sagen #7927).

## Sådan

Sæt årsagen i SAMME transaktion som opdateringen. Triggeren `trg_record_rider_team_exit` læser den:

```sql
BEGIN;
SELECT set_config('cz.ownership_reason', 'fair_play_sanction', true);
UPDATE riders SET team_id = NULL /* , kontraktfelter som ved en normal frigivelse */
 WHERE team_id = '<hold-id>';
COMMIT;
```

`true` gør indstillingen lokal for transaktionen, så den ikke smitter af på andre opdateringer.

## Tjek bagefter

```sql
SELECT reason, count(*) FROM rider_ownership_events
 WHERE from_team_id = '<hold-id>' AND to_team_id IS NULL AND occurred_at > now() - interval '1 hour'
 GROUP BY 1;
```

Forventet: kun `fair_play_sanction`. Står der `release` eller `admin`, kørte opdateringen uden for transaktionen. Ret rækkerne med en backup først (rule 38), som i `database/2026-12-04-9117-fair-play-sanction-reason.sql`.

Spillertal og kontonavne hører ikke hjemme på GitHub. Sagen dokumenteres privat.
