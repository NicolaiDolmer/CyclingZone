-- #9561 · Sæsonmarkør for gældsbrud-tælleren: den sæson, hvor teams.debt_breach_streak
-- sidst blev talt op. En genkørsel af sæsonstarten i samme sæson tæller ikke igen.
-- Additiv og idempotent. Lægges på efter merge (auto-migrate, #2642).
SET lock_timeout = '3s';
ALTER TABLE teams ADD COLUMN IF NOT EXISTS debt_breach_season_id uuid;

-- Codex-P1 18/12: hold, hvis brud blev talt FØR kolonnen fandtes (streak > 0,
-- markør tom), får markøren sat til den sæson, bruddet sidst blev talt i. Ellers
-- ville en genkørsel af samme sæson efter migrationen tælle bruddet igen og kunne
-- udløse tvangssalg. Streak > 0 betyder, at holdets seneste lønkørsel var et brud
-- (under loftet nulstilles tælleren). Den kørsel bogfører lønnen med samme
-- sæson-id (idempotency salary:<hold>:<sæson>). Uden lønpost (hold uden løn)
-- sættes ingen markør: holdet tæller som før, frem for at gætte en sæson og
-- risikere at et ægte brud ikke tælles.
-- Idempotent: rører kun hold med tom markør.
UPDATE teams t
SET debt_breach_season_id = (
  SELECT ft.season_id FROM finance_transactions ft
  WHERE ft.team_id = t.id AND ft.type = 'salary' AND ft.season_id IS NOT NULL
  ORDER BY ft.created_at DESC NULLS LAST LIMIT 1
)
WHERE t.debt_breach_streak > 0
  AND t.debt_breach_season_id IS NULL
  AND EXISTS (
    SELECT 1 FROM finance_transactions ft
    WHERE ft.team_id = t.id AND ft.type = 'salary' AND ft.season_id IS NOT NULL
  );
