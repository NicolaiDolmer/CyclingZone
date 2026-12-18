-- #9561 · Sæsonmarkør for gældsbrud-tælleren: den sæson, hvor teams.debt_breach_streak
-- sidst blev talt op. En genkørsel af sæsonstarten i samme sæson tæller ikke igen.
-- Additiv og idempotent. Lægges på efter merge (auto-migrate, #2642).
ALTER TABLE teams ADD COLUMN IF NOT EXISTS debt_breach_season_id uuid;
