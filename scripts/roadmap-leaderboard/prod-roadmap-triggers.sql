-- #9108 · Testfixture: prods public-triggere paa roadmap_items, app_config og roadmap_votes, ordret fra
-- pg_get_functiondef/pg_get_triggerdef (read-only, 4/12-2026). Kilder: 2026-10-05-5387, 2026-10-15-6693,
-- 2026-11-12-8051, 2026-11-13-8129, 2026-11-23-8584, 2026-11-27-8719, 2026-12-17-9136. community_ideas-triggerne kommer fra
-- 2026-12-03-6923-player-ideas.sql, som testen koerer uaendret. Opdatér fixturen, hvis de aendres i prod.
CREATE OR REPLACE FUNCTION public.roadmap_has_fixed_horizon(value text)
 RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN value ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$' THEN pg_input_is_valid(value, 'date')
    WHEN value ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' THEN true
    WHEN value ~ '^20[0-9]{2}-W(0[1-9]|[1-4][0-9]|5[0-3])$' THEN
      right(value, 2)::integer <= extract(week FROM make_date(left(value, 4)::integer, 12, 28))
    ELSE coalesce(value ~ '^(season_[1-9][0-9]?(_start)?|q[1-4]_20[0-9]{2})$', false)
  END
$function$;

CREATE OR REPLACE FUNCTION public.app_config_sync_roadmap()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_stage TEXT;
  v_lock_timeout TEXT := current_setting('lock_timeout');
BEGIN
  BEGIN
    PERFORM set_config('lock_timeout', '200ms', true);
    v_stage := NEW.value #>> '{}';
    IF v_stage = 'beta' THEN
      UPDATE public.roadmap_items
        SET status = 'in_progress', beta_since = COALESCE(beta_since, NOW()), beta_soon = FALSE, updated_at = NOW()
        WHERE id IN (
          SELECT id FROM public.roadmap_items
          WHERE flag_key = NEW.key AND status NOT IN ('shipped', 'archived')
          FOR UPDATE SKIP LOCKED
        );
    ELSIF v_stage IN ('on', 'true') THEN
      UPDATE public.roadmap_items
        SET status = 'shipped', shipped_at = COALESCE(shipped_at, NOW()), beta_soon = FALSE, live_soon = FALSE, updated_at = NOW()
        WHERE id IN (
          SELECT id FROM public.roadmap_items
          WHERE flag_key = NEW.key AND status NOT IN ('shipped', 'archived')
          FOR UPDATE SKIP LOCKED
        );
    ELSIF v_stage IN ('off', 'false') THEN
      UPDATE public.roadmap_items
        SET beta_since = NULL, live_soon = FALSE, updated_at = NOW()
        WHERE id IN (
          SELECT id FROM public.roadmap_items
          WHERE flag_key = NEW.key AND status = 'in_progress' AND beta_since IS NOT NULL
          FOR UPDATE SKIP LOCKED
        );
    END IF;
    PERFORM set_config('lock_timeout', v_lock_timeout, true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('lock_timeout', v_lock_timeout, true);
    RAISE WARNING 'roadmap sync failed for flag % (run public.roadmap_resync_flags()): %', NEW.key, SQLERRM;
  END;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.roadmap_items_check_plan()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.category = 'growth' THEN
    NEW.approved := false;
    NEW.publish_on_beta := false;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.horizon IS DISTINCT FROM OLD.horizon THEN
    IF NEW.horizon IS DISTINCT FROM 'unscheduled' AND NOT public.roadmap_has_fixed_horizon(NEW.horizon) THEN
      RAISE EXCEPTION 'A roadmap item requires a valid fixed horizon or unscheduled' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.status = 'planned' AND (
    TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status OR NEW.horizon IS DISTINCT FROM OLD.horizon
    OR NEW.issue_ref IS DISTINCT FROM OLD.issue_ref OR (NEW.approved AND NOT OLD.approved)
  ) AND (NEW.issue_ref IS NULL OR NEW.issue_ref <= 0 OR NOT public.roadmap_has_fixed_horizon(NEW.horizon)) THEN
    RAISE EXCEPTION 'A planned roadmap item requires an issue and a fixed horizon' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.roadmap_items_publish_on_beta()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_stage TEXT;
BEGIN
  IF NOT NEW.publish_on_beta THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND (
       NEW.title_en IS DISTINCT FROM OLD.title_en
    OR NEW.title_da IS DISTINCT FROM OLD.title_da
    OR NEW.approved IS DISTINCT FROM OLD.approved
    OR NEW.flag_key IS DISTINCT FROM OLD.flag_key
    OR (NEW.status = 'archived' AND OLD.status IS DISTINCT FROM 'archived')
  ) THEN
    NEW.publish_on_beta := FALSE;
    RETURN NEW;
  END IF;
  IF NEW.flag_key IS NULL OR NEW.status = 'archived' THEN
    RETURN NEW;
  END IF;
  SELECT value #>> '{}' INTO v_stage FROM public.app_config WHERE key = NEW.flag_key;
  IF v_stage IN ('beta', 'on', 'true') THEN
    NEW.approved := TRUE;
    NEW.publish_on_beta := FALSE;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.roadmap_items_sync_flag()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_stage TEXT;
BEGIN
  IF NEW.flag_key IS NULL OR NEW.status IN ('shipped', 'archived') THEN
    RETURN NEW;
  END IF;
  SELECT value #>> '{}' INTO v_stage FROM public.app_config WHERE key = NEW.flag_key;
  IF v_stage = 'beta' THEN
    NEW.status := 'in_progress';
    NEW.beta_since := COALESCE(NEW.beta_since, NOW());
    NEW.beta_soon := FALSE;
  ELSIF v_stage IN ('on', 'true') THEN
    NEW.status := 'shipped';
    NEW.shipped_at := COALESCE(NEW.shipped_at, NOW());
    NEW.beta_soon := FALSE;
    NEW.live_soon := FALSE;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.roadmap_votes_lock_identity()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.item_id IS DISTINCT FROM OLD.item_id OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'roadmap vote item_id/user_id cannot be changed' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER app_config_sync_roadmap AFTER INSERT OR UPDATE OF value ON public.app_config FOR EACH ROW EXECUTE FUNCTION app_config_sync_roadmap();
CREATE TRIGGER roadmap_items_check_plan BEFORE INSERT OR UPDATE ON public.roadmap_items FOR EACH ROW EXECUTE FUNCTION roadmap_items_check_plan();
CREATE TRIGGER roadmap_items_sync_flag BEFORE INSERT OR UPDATE OF flag_key ON public.roadmap_items FOR EACH ROW EXECUTE FUNCTION roadmap_items_sync_flag();
CREATE TRIGGER roadmap_items_sync_publish BEFORE INSERT OR UPDATE ON public.roadmap_items FOR EACH ROW EXECUTE FUNCTION roadmap_items_publish_on_beta();
CREATE TRIGGER roadmap_votes_lock_identity BEFORE UPDATE ON public.roadmap_votes FOR EACH ROW EXECUTE FUNCTION roadmap_votes_lock_identity();
