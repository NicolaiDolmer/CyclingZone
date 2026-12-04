-- #9108 · Bevislog for roadmappets rangliste (kun trigger og tabeller, intet spillervendt).
--
-- Ejer 4/12: "Ja, lav PR'en". Loggen skal i prod, foer spilleridéer (#9051) taendes for beta
-- (#9107): kun stemmer, der aendres efter loggen er taendt, kan bevise "leveret og stoettet".
--
-- Hvorfor: public.roadmap_votes er en "seneste stemme"-upsert, og klienten saetter selv
-- updated_at (frontend/src/lib/roadmapVoting.js). Den kan ikke bevise, hvad en stemme var foer live.
--   * vote_observation : hver stemmeaendring med servertid og aktiv saeson (seasons.status='active').
--   * launch/launch_vote/launch_author : fryses ved foerste spiller-live (shipped + godkendt + flag
--     taendt for alle). Beta, planlagt og arkiveret giver intet. Gen-udgivelse bevarer foerste.
--   * history_rating : talbedoemmelser, der findes ved udrulning (servertid = udrulningen).
-- Beviser er uforanderlige; kontosletning fjerner managerens raekker.
-- En fejl i logningen vaelter aldrig en stemme, en udgivelse eller et flagflip (kun undertaelling).
-- Ingen laesere, routes eller UI her. Ranglistens laesere: database/proposals/roadmap-leaderboard/.
-- Ikke destruktivt: nyt skema, nye triggere, ingen aendring af eksisterende raekker.
-- Idempotent. APPLY IKKE her: auto-migrate.yml applier post-merge (#2642).
-- Rollback: DROP TRIGGER IF EXISTS roadmap_contrib_observe ON public.roadmap_votes; DROP TRIGGER IF EXISTS
--   zzz_roadmap_contrib_live ON public.roadmap_items; DROP TRIGGER IF EXISTS roadmap_contrib_flag_live ON public.app_config;
--   DROP TRIGGER IF EXISTS roadmap_contrib_erase ON public.users; DROP SCHEMA IF EXISTS roadmap_contrib CASCADE;
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE SCHEMA IF NOT EXISTS roadmap_contrib;
REVOKE ALL ON SCHEMA roadmap_contrib FROM PUBLIC, anon, authenticated;

-- Al tid i loggen kommer herfra (AGENTS 16: tid injiceres). Testen erstatter de to funktioner
-- med et styret ur; i prod er de servertid.
CREATE OR REPLACE FUNCTION roadmap_contrib.clock()
RETURNS timestamptz LANGUAGE sql VOLATILE SET search_path = '' AS $$ SELECT clock_timestamp() $$;
CREATE OR REPLACE FUNCTION roadmap_contrib.today()
RETURNS date LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT current_date $$;

-- Kanonisk saeson: den ene seasons-raekke med status='active' (samme regel som resten af spillet).
-- Mellem to saesoner (ingen aktiv) bruges den senest startede: bedoemmelser og leveringer i pausen
-- krediteres den afsluttede saeson, ikke den kommende.
CREATE OR REPLACE FUNCTION roadmap_contrib.current_season()
RETURNS integer LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(
    (SELECT s.number FROM public.seasons s WHERE s.status = 'active' ORDER BY s.number DESC LIMIT 1),
    (SELECT s.number FROM public.seasons s WHERE s.start_date <= roadmap_contrib.today() ORDER BY s.number DESC LIMIT 1))
$$;

CREATE TABLE IF NOT EXISTS roadmap_contrib.vote_observation (
  id bigserial PRIMARY KEY,
  item_id uuid NOT NULL,
  user_id uuid NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT roadmap_contrib.clock(),
  season integer,
  idea_score smallint CHECK (idea_score BETWEEN 1 AND 6),
  importance_score smallint CHECK (importance_score BETWEEN 1 AND 6)
);
CREATE INDEX IF NOT EXISTS vote_observation_lookup ON roadmap_contrib.vote_observation(item_id, user_id, observed_at);
CREATE INDEX IF NOT EXISTS vote_observation_user ON roadmap_contrib.vote_observation(user_id);

-- Talbedoemmelser, der fandtes ved udrulning. Servertid = udrulningen. Ingen saeson.
CREATE TABLE IF NOT EXISTS roadmap_contrib.history_rating (
  item_id uuid NOT NULL, user_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT roadmap_contrib.clock(),
  PRIMARY KEY (item_id, user_id)
);

CREATE TABLE IF NOT EXISTS roadmap_contrib.launch (
  item_id uuid PRIMARY KEY,
  live_at timestamptz NOT NULL,
  season integer,
  -- true = kortet var allerede hos spillerne foer loggen. Ingen snapshot og ingen kredit; raekken
  -- findes kun, saa en senere redigering eller gen-udgivelse ikke ligner en foerste levering.
  pre_log boolean NOT NULL DEFAULT false
);
ALTER TABLE roadmap_contrib.launch ADD COLUMN IF NOT EXISTS pre_log boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS roadmap_contrib.launch_vote (
  item_id uuid NOT NULL REFERENCES roadmap_contrib.launch,
  user_id uuid NOT NULL,
  idea_score smallint,
  rated_before_live boolean NOT NULL,
  supported_before_live boolean NOT NULL,
  PRIMARY KEY (item_id, user_id)
);
CREATE TABLE IF NOT EXISTS roadmap_contrib.launch_author (
  item_id uuid PRIMARY KEY REFERENCES roadmap_contrib.launch,
  author uuid NOT NULL,
  public_name boolean NOT NULL
);
DO $$
DECLARE rel text;
BEGIN
  FOREACH rel IN ARRAY ARRAY['vote_observation','history_rating','launch','launch_vote','launch_author'] LOOP
    EXECUTE format('ALTER TABLE roadmap_contrib.%I ENABLE ROW LEVEL SECURITY', rel);
  END LOOP;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA roadmap_contrib FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA roadmap_contrib FROM PUBLIC, anon, authenticated;

-- Beviser er uforanderlige. Kontosletning er den eneste undtagelse (se erase nedenfor).
CREATE OR REPLACE FUNCTION roadmap_contrib.reject_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_setting('roadmap_contrib.erasing', true) = 'on' AND TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Verified evidence is immutable';
END $$;
DO $$
DECLARE rel text;
BEGIN
  FOREACH rel IN ARRAY ARRAY['vote_observation','history_rating','launch','launch_vote','launch_author'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS immutable ON roadmap_contrib.%I', rel);
    EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON roadmap_contrib.%I FOR EACH ROW EXECUTE FUNCTION roadmap_contrib.reject_mutation()', rel);
    EXECUTE format('DROP TRIGGER IF EXISTS immutable_truncate ON roadmap_contrib.%I', rel);
    EXECUTE format('CREATE TRIGGER immutable_truncate BEFORE TRUNCATE ON roadmap_contrib.%I FOR EACH STATEMENT EXECUTE FUNCTION roadmap_contrib.reject_mutation()', rel);
  END LOOP;
END $$;

-- 1. Hver stemmeaendring logges med servertid og aktiv saeson. Sletning = tilbagetraekning.
CREATE OR REPLACE FUNCTION roadmap_contrib.observe_vote()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE prev_lock text := current_setting('lock_timeout');
BEGIN
  -- Kort ventetid paa begge skrivestier: en laast logtabel maa ikke ende i statement_timeout,
  -- som WHEN OTHERS ikke fanger, og som ville vaelte spillerens stemme.
  IF TG_OP = 'DELETE' THEN
    -- Kontosletning (cascade): ingen ny raekke for en konto, der er ved at forsvinde.
    IF current_setting('roadmap_contrib.erasing', true) = 'on' THEN RETURN OLD; END IF;
    BEGIN
      PERFORM set_config('lock_timeout', '200ms', true);
      IF EXISTS (SELECT FROM public.users u WHERE u.id = OLD.user_id) THEN
        INSERT INTO roadmap_contrib.vote_observation(item_id,user_id,season)
          VALUES (OLD.item_id, OLD.user_id, roadmap_contrib.current_season());
      END IF;
      PERFORM set_config('lock_timeout', prev_lock, true);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'roadmap contributions: vote observation skipped (%)', SQLSTATE;
    END;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.idea_score IS NOT DISTINCT FROM OLD.idea_score
     AND NEW.importance_score IS NOT DISTINCT FROM OLD.importance_score THEN RETURN NEW; END IF;
  BEGIN
    PERFORM set_config('lock_timeout', '200ms', true);
    INSERT INTO roadmap_contrib.vote_observation(item_id,user_id,season,idea_score,importance_score)
      VALUES (NEW.item_id, NEW.user_id, roadmap_contrib.current_season(), NEW.idea_score, NEW.importance_score);
    PERFORM set_config('lock_timeout', prev_lock, true);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'roadmap contributions: vote observation skipped (%)', SQLSTATE;
  END;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS roadmap_contrib_observe ON public.roadmap_votes;
CREATE TRIGGER roadmap_contrib_observe AFTER INSERT OR UPDATE OR DELETE ON public.roadmap_votes
  FOR EACH ROW EXECUTE FUNCTION roadmap_contrib.observe_vote();

-- 2. Foerste spiller-live fryser snapshot, bevis og ophav i samme transaktion.
CREATE OR REPLACE FUNCTION roadmap_contrib.capture_launch(p_item uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE live timestamptz := roadmap_contrib.clock();
BEGIN
  INSERT INTO roadmap_contrib.launch(item_id, live_at, season) VALUES (p_item, live, roadmap_contrib.current_season())
    ON CONFLICT (item_id) DO NOTHING;
  IF NOT FOUND THEN RETURN; END IF;  -- gen-udgivelse bevarer den oprindelige levering
  INSERT INTO roadmap_contrib.launch_vote
  SELECT v.item_id, v.user_id, v.idea_score,
         -- Bedoemt foer live: den seneste loggede aendring foer live er en talbedoemmelse,
         -- eller (uden log) en talbedoemmelse, der fandtes ved udrulning.
         v.idea_score IS NOT NULL AND (
           last_vote.idea_score IS NOT NULL
           OR (last_vote.logged IS NULL AND EXISTS (SELECT FROM roadmap_contrib.history_rating h
                                                    WHERE h.item_id = v.item_id AND h.user_id = v.user_id))),
         -- Stoette: 5-6 nu, og den seneste loggede aendring foer live er praecis denne vaerdi.
         -- Uden log (aendret foer udrulning) er stoetten ikke bevist.
         coalesce(v.idea_score BETWEEN 5 AND 6 AND last_vote.idea_score = v.idea_score, false)
  FROM public.roadmap_votes v
  JOIN public.users u ON u.id = v.user_id
  LEFT JOIN LATERAL (
    SELECT true AS logged, o.idea_score FROM roadmap_contrib.vote_observation o
    WHERE o.item_id = v.item_id AND o.user_id = v.user_id AND o.observed_at < live
    ORDER BY o.id DESC LIMIT 1) last_vote ON true
  WHERE v.item_id = p_item;
  INSERT INTO roadmap_contrib.launch_author
  SELECT i.item_id, i.author, i.public_name FROM community_ideas.ideas i
  WHERE i.item_id = p_item AND i.status = 'live' AND i.author IS NOT NULL;
END $$;

CREATE OR REPLACE FUNCTION roadmap_contrib.flag_is_on(p_key text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p_key IS NULL OR EXISTS (SELECT FROM public.app_config c WHERE c.key = p_key AND c.value #>> '{}' IN ('on','true'))
$$;

-- Et kort er spiller-live, naar det staar som leveret, er offentligt godkendt og dets flag
-- (hvis det har et) er taendt for alle. Beta, planlagt og arkiveret taeller ikke.
-- Kun en overgang til live taeller (nyt kort, eller et kort der ikke var live foer opdateringen).
-- En redigering af et kort, der allerede er live, giver aldrig en "foerste levering".
CREATE OR REPLACE FUNCTION roadmap_contrib.item_shipped()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE prev_lock text := current_setting('lock_timeout');
BEGIN
  -- Hele kroppen er beskyttet, ogsaa betingelsen (den laeser app_config). Kort ventetid: en laas maa
  -- ikke ende i statement_timeout, som WHEN OTHERS ikke fanger. En fejl betyder kun undertaelling.
  BEGIN
    PERFORM set_config('lock_timeout', '200ms', true);
    IF NEW.status = 'shipped' AND NEW.approved AND NEW.category IS DISTINCT FROM 'growth'
       AND roadmap_contrib.flag_is_on(NEW.flag_key)
       AND (TG_OP = 'INSERT' OR NOT (OLD.status = 'shipped' AND OLD.approved AND OLD.category IS DISTINCT FROM 'growth'
                                     AND roadmap_contrib.flag_is_on(OLD.flag_key))) THEN
      PERFORM roadmap_contrib.capture_launch(NEW.id);
    END IF;
    PERFORM set_config('lock_timeout', prev_lock, true);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'roadmap contributions: launch capture skipped for % (%)', NEW.id, SQLSTATE;
  END;
  RETURN NEW;
END $$;
-- Alle UPDATEs: BEFORE-triggere (fx publish_on_beta) kan saette approved/status uden at kolonnen staar
-- i SET-listen, og UPDATE OF ville da ikke fyre. Overgangstjekket forhindrer falske leveringer.
DROP TRIGGER IF EXISTS zzz_roadmap_contrib_live ON public.roadmap_items;
CREATE TRIGGER zzz_roadmap_contrib_live AFTER INSERT OR UPDATE ON public.roadmap_items
  FOR EACH ROW EXECUTE FUNCTION roadmap_contrib.item_shipped();

-- Kun overgangen slukket -> taendt. At gemme et flag, der allerede er taendt, giver intet.
CREATE OR REPLACE FUNCTION roadmap_contrib.flag_live()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE card record; prev_lock text := current_setting('lock_timeout');
BEGIN
  IF (NEW.value #>> '{}') IN ('on','true')
     AND (TG_OP = 'INSERT' OR (OLD.value #>> '{}') IS NULL OR (OLD.value #>> '{}') NOT IN ('on','true')) THEN
    BEGIN
      PERFORM set_config('lock_timeout', '200ms', true);
      FOR card IN SELECT r.id FROM public.roadmap_items r
        WHERE r.flag_key = NEW.key AND r.status = 'shipped' AND r.approved AND r.category IS DISTINCT FROM 'growth'
          AND NOT EXISTS (SELECT FROM roadmap_contrib.launch l WHERE l.item_id = r.id)
        ORDER BY r.id
      LOOP
        BEGIN
          PERFORM roadmap_contrib.capture_launch(card.id);
        EXCEPTION WHEN OTHERS THEN
          RAISE WARNING 'roadmap contributions: launch capture skipped for % (%)', card.id, SQLSTATE;
        END;
      END LOOP;
      PERFORM set_config('lock_timeout', prev_lock, true);
    EXCEPTION WHEN OTHERS THEN
      -- Et flagflip vaeltes aldrig af kvitteringen.
      RAISE WARNING 'roadmap contributions: flag capture skipped for % (%)', NEW.key, SQLSTATE;
    END;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS roadmap_contrib_flag_live ON public.app_config;
CREATE TRIGGER roadmap_contrib_flag_live AFTER INSERT OR UPDATE OF value ON public.app_config
  FOR EACH ROW EXECUTE FUNCTION roadmap_contrib.flag_live();

-- 3. Kontosletning fjerner managerens beviser (samme princip som community_ideas.erase_author).
CREATE OR REPLACE FUNCTION roadmap_contrib.erase_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM set_config('roadmap_contrib.erasing', 'on', true);
  DELETE FROM roadmap_contrib.vote_observation WHERE user_id = OLD.id;
  DELETE FROM roadmap_contrib.history_rating WHERE user_id = OLD.id;
  DELETE FROM roadmap_contrib.launch_vote WHERE user_id = OLD.id;
  DELETE FROM roadmap_contrib.launch_author WHERE author = OLD.id;
  PERFORM set_config('roadmap_contrib.erasing', 'off', true);
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS roadmap_contrib_erase ON public.users;
CREATE TRIGGER roadmap_contrib_erase BEFORE DELETE ON public.users
  FOR EACH ROW EXECUTE FUNCTION roadmap_contrib.erase_user();

-- 4. Udgangspunkt ved udrulning. Koeres efter CREATE TRIGGER, som holder laasen paa roadmap_items
-- og app_config til COMMIT, saa intet kort kan blive live mellem seed og trigger.
-- Kort, der allerede er hos spillerne (eller har vaeret leveret og siden arkiveret), faar en pre_log-
-- raekke: ingen kredit, og en senere redigering eller gen-udgivelse er ikke en foerste levering.
-- Et kort med status 'shipped' bag et slukket flag har ikke vaeret hos spillerne; det krediteres ved flagflip.
INSERT INTO roadmap_contrib.launch(item_id, live_at, season, pre_log)
SELECT r.id, coalesce(r.shipped_at, roadmap_contrib.clock()), NULL, true FROM public.roadmap_items r
WHERE (r.status = 'shipped' AND r.approved AND r.category IS DISTINCT FROM 'growth' AND roadmap_contrib.flag_is_on(r.flag_key))
   OR (r.status <> 'shipped' AND r.shipped_at IS NOT NULL)
ON CONFLICT DO NOTHING;
-- Historik: kun talbedoemmelser, der findes nu, og kun foer loggen har set dem (idempotent ved gen-koersel).
INSERT INTO roadmap_contrib.history_rating(item_id, user_id)
SELECT v.item_id, v.user_id FROM public.roadmap_votes v WHERE v.idea_score IS NOT NULL
  AND NOT EXISTS (SELECT FROM roadmap_contrib.vote_observation o WHERE o.item_id = v.item_id AND o.user_id = v.user_id)
ON CONFLICT DO NOTHING;
-- Ingen funktion i skemaet maa kaldes af klienter (CREATE FUNCTION giver PUBLIC EXECUTE som standard).
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA roadmap_contrib FROM PUBLIC, anon, authenticated;
COMMIT;
