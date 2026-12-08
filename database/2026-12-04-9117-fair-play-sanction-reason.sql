-- #9117 · Systemfrigivelser fra en fair play-sanktion får deres egen årsag.
--
-- Rytterens historik (karrierevej) skal kunne sige HVORFOR en rytter forlod
-- et hold. Frigivelserne 9/11 (sagen #7927) blev skrevet som reason 'admin'
-- uden årsag. Ejer 4/12: de skyldtes brud på Financial Fair Play, og rækken
-- skal sige det. Fremover sætter en sanktions-sti årsagen selv:
--   SELECT set_config('cz.ownership_reason', 'fair_play_sanction', true);
-- (drejebog: docs/runbooks/fair-play-sanction-release.md).
--
-- 1) CHECK-constrainten udvides additivt med 'fair_play_sanction'.
-- 2) record_rider_team_exit() accepterer den nye årsag (ellers uændret fra #7246).
-- 3) Backfill af de 101 rækker fra 9/11. Verificeret read-only 4/12: alle
--    reason='admin', actor_type='system', to_team_id IS NULL den dag kommer
--    fra præcis de 6 hold i #7927. Gamle værdier gemmes i en backup-tabel
--    først (rule 38), og backfillen er låst til de 6 hold og den dato.
--
-- IDEMPOTENT: DROP/ADD constraint (superset), CREATE OR REPLACE FUNCTION,
-- CREATE TABLE IF NOT EXISTS + INSERT ... ON CONFLICT DO NOTHING, og UPDATE'en
-- rammer kun rækker der stadig står som 'admin'.
-- Applies af auto-migrate.yml ved merge (#2642); Claude post-verificerer.
--
-- Post-verify:
--   SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'rider_ownership_events_reason_check';
--   SELECT reason, count(*) FROM rider_ownership_events
--    WHERE occurred_at >= '2026-11-09' AND occurred_at < '2026-11-10' AND to_team_id IS NULL GROUP BY 1;
--   -- forventet: fair_play_sanction = 101, admin = 0
--   SELECT count(*) FROM backup_9117_ownership_reason_20261204;  -- forventet 101

SET lock_timeout = '3s';

ALTER TABLE public.rider_ownership_events
  DROP CONSTRAINT IF EXISTS rider_ownership_events_reason_check;
ALTER TABLE public.rider_ownership_events
  ADD CONSTRAINT rider_ownership_events_reason_check CHECK (reason IN (
    'auction_win',
    'guaranteed_bank_sale',
    'trade',
    'swap',
    'release',
    'free_agent_signing',
    'academy_promotion',
    'season_transition',
    'admin',
    'stage_race_deferred_flush',
    'retirement',
    'fair_play_sanction'
  ));

CREATE OR REPLACE FUNCTION public.record_rider_team_exit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_reason text := NULLIF(current_setting('cz.ownership_reason', true), '');
BEGIN
  IF v_reason IS NULL OR v_reason NOT IN ('release', 'retirement', 'admin', 'fair_play_sanction') THEN
    v_reason := CASE WHEN NEW.is_retired IS TRUE THEN 'retirement' ELSE 'release' END;
  END IF;
  BEGIN
    INSERT INTO public.rider_ownership_events(
      rider_id, rider_firstname, rider_lastname, from_team_id, to_team_id, reason, actor_type, meta)
    VALUES (NEW.id, NEW.firstname, NEW.lastname, OLD.team_id, NULL, v_reason, 'system',
      jsonb_build_object('contract_end_season', OLD.contract_end_season,
                         'contract_length', OLD.contract_length));
  EXCEPTION WHEN OTHERS THEN
    -- Preserve #6504's best-effort policy: audit failures cannot roll back release.
    RAISE WARNING 'record_rider_team_exit: % (rider %)', SQLERRM, NEW.id;
  END;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.record_rider_team_exit() FROM PUBLIC, anon, authenticated;

-- Backfill (9/11, sagen #7927). Backup først.
-- data-api-access: {"table":"public.backup_9117_ownership_reason_20261204","roles":{"anon":[],"authenticated":[],"service_role":["SELECT"]},"reason":"Rule 38 backup of the old reason values; only read by operators via service role"}
CREATE TABLE IF NOT EXISTS public.backup_9117_ownership_reason_20261204 (
  event_id uuid PRIMARY KEY,
  old_reason text NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.backup_9117_ownership_reason_20261204 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.backup_9117_ownership_reason_20261204 FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.backup_9117_ownership_reason_20261204 TO service_role;

INSERT INTO public.backup_9117_ownership_reason_20261204(event_id, old_reason)
SELECT e.id, e.reason
  FROM public.rider_ownership_events e
 WHERE e.reason = 'admin'
   AND e.actor_type = 'system'
   AND e.to_team_id IS NULL
   AND e.occurred_at >= '2026-11-09T00:00:00Z' AND e.occurred_at < '2026-11-10T00:00:00Z'
   AND e.from_team_id IN (
     'fe6d3f40-2318-4f7d-a8dc-34bebf4c437c',
     'c89e6365-239b-40ac-b87a-82d1e62d5cb2',
     '1a1b71e2-ddd2-4c5c-8f7b-9fb84a10a3aa',
     '09cad6b5-2c4d-47da-bdd9-0c87b9db78b0',
     '432bbf76-852d-4b2a-937b-2e20f72a5e19',
     'e48d1703-b7f4-47bb-8cd7-27156ae38567')
ON CONFLICT (event_id) DO NOTHING;

UPDATE public.rider_ownership_events e
   SET reason = 'fair_play_sanction'
  FROM public.backup_9117_ownership_reason_20261204 b
 WHERE e.id = b.event_id
   AND e.reason = 'admin';

NOTIFY pgrst, 'reload schema';
