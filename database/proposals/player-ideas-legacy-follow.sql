-- Local proposal. Install after player-ideas.sql, outside the migration runner.
-- Only a voluntary follow takes an existing, unshipped card out of the legacy
-- sweep. Its future LIVE fanout then shares #7792's durable recipient receipts.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS community_ideas.legacy_milestones (
  item_id uuid PRIMARY KEY REFERENCES public.roadmap_items(id) ON DELETE CASCADE,
  reserved boolean NOT NULL DEFAULT false,
  planned_seen boolean NOT NULL DEFAULT false,
  live_seen boolean NOT NULL DEFAULT false
);
REVOKE ALL ON community_ideas.legacy_milestones FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION community_ideas.legacy_dated_plan(card public.roadmap_items)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT coalesce(card.status IN ('planned','in_progress') AND card.issue_ref>0
    AND card.horizon ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND pg_input_is_valid(card.horizon,'date'),false)
$$;

-- Record the starting boundary without sending anything. Record seen milestones
-- even without a follower, so later subscriptions cannot replay a re-plan.
INSERT INTO community_ideas.legacy_milestones(item_id,planned_seen,live_seen)
SELECT r.id,community_ideas.legacy_dated_plan(r) OR r.status='shipped',r.status='shipped' FROM public.roadmap_items r
WHERE r.status IN ('planned','in_progress','shipped') AND NOT EXISTS (
  SELECT FROM community_ideas.ideas i WHERE i.item_id=r.id AND i.status IN ('voting','planned','live')
)
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION community_ideas.legacy_follow_started()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE card public.roadmap_items%ROWTYPE;
BEGIN
  SELECT * INTO STRICT card FROM public.roadmap_items
    WHERE id=NEW.item_id FOR NO KEY UPDATE;
  IF EXISTS (SELECT FROM community_ideas.ideas i WHERE i.item_id=card.id
      AND i.status IN ('voting','planned','live')) THEN RETURN NEW; END IF;

  INSERT INTO community_ideas.legacy_milestones(item_id,planned_seen,live_seen)
    VALUES(card.id,community_ideas.legacy_dated_plan(card) OR card.status='shipped',card.status='shipped')
    ON CONFLICT DO NOTHING;
  IF card.status IN ('active','planned','in_progress') AND card.delivery_notified_at IS NULL THEN
    UPDATE community_ideas.legacy_milestones SET reserved=true
      WHERE item_id=card.id AND NOT live_seen;
    IF FOUND THEN
      UPDATE public.roadmap_items SET delivery_notified_at=transaction_timestamp() WHERE id=card.id;
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Freeze recipients at the release. An unavailable inbox cannot roll back a
-- player rollout or invite a later subscriber into a historical delivery.
CREATE TABLE IF NOT EXISTS community_ideas.legacy_live_queue (
  item_id uuid NOT NULL REFERENCES public.roadmap_items(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title text NOT NULL, message text NOT NULL, metadata jsonb,
  attempts integer NOT NULL DEFAULT 0,
  PRIMARY KEY(item_id,user_id)
);
REVOKE ALL ON community_ideas.legacy_live_queue FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION community_ideas.drain_legacy_live(p_item uuid, batch_size integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE q community_ideas.legacy_live_queue; delivered integer := 0;
BEGIN
  FOR q IN SELECT * FROM community_ideas.legacy_live_queue
    WHERE p_item IS NULL OR item_id=p_item
    ORDER BY attempts,item_id,user_id LIMIT batch_size FOR UPDATE SKIP LOCKED
  LOOP
    BEGIN
      PERFORM community_ideas.notify(q.item_id,q.user_id,'live',q.title,q.message,q.metadata);
      DELETE FROM community_ideas.legacy_live_queue WHERE item_id=q.item_id AND user_id=q.user_id;
      delivered:=delivered+1;
    EXCEPTION WHEN OTHERS THEN
      UPDATE community_ideas.legacy_live_queue SET attempts=attempts+1 WHERE item_id=q.item_id AND user_id=q.user_id;
    END;
  END LOOP;
  RETURN delivered;
END $$;

CREATE OR REPLACE FUNCTION public.player_ideas_retry_live()
RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT community_ideas.drain_legacy_live(NULL,100)
$$;
REVOKE ALL ON FUNCTION community_ideas.drain_legacy_live(uuid,integer),public.player_ideas_retry_live()
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.player_ideas_retry_live() TO service_role;

-- The caller holds the canonical roadmap row lock. Failure on any inbox insert
-- rolls back the recipient claim. A failed LIVE delivery stays queued.
CREATE OR REPLACE FUNCTION community_ideas.legacy_deliver(card public.roadmap_items, milestone text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE deliver_followers boolean; recipient uuid;
BEGIN
  IF NOT card.approved OR card.category IS NOT DISTINCT FROM 'growth' THEN RETURN; END IF;
  IF milestone='planned' THEN
    UPDATE community_ideas.legacy_milestones SET planned_seen=true
      WHERE item_id=card.id AND reserved AND NOT planned_seen AND NOT live_seen;
  ELSIF milestone='live' THEN
    UPDATE community_ideas.legacy_milestones SET live_seen=true,planned_seen=true
      WHERE item_id=card.id AND reserved AND NOT live_seen;
  ELSE RAISE EXCEPTION 'Unknown milestone'; END IF;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT enabled INTO deliver_followers FROM community_ideas.settings;
  IF deliver_followers AND milestone='planned' THEN
    FOR recipient IN SELECT f.user_id FROM community_ideas.follows f
      JOIN public.users u ON u.id=f.user_id AND (u.is_beta_tester OR u.role='admin')
      WHERE f.item_id=card.id ORDER BY f.user_id
    LOOP
      PERFORM community_ideas.notify(card.id,recipient,milestone,
        'A roadmap idea you follow is planned',format('%s · #%s · %s',card.title_en,card.issue_ref,card.horizon));
    END LOOP;
  END IF;

  IF milestone='live' THEN
    WITH interested AS (
      SELECT f.user_id,true AS following FROM community_ideas.follows f JOIN public.users u ON u.id=f.user_id
        WHERE deliver_followers AND f.item_id=card.id AND (u.is_beta_tester OR u.role='admin')
      UNION ALL
      SELECT v.user_id,false FROM public.roadmap_votes v
        WHERE v.item_id=card.id AND (v.importance_score>=5 OR v.idea_score>=5)
    ), recipients AS (SELECT user_id,bool_or(following) AS following FROM interested GROUP BY user_id)
    INSERT INTO community_ideas.legacy_live_queue(item_id,user_id,title,message,metadata)
    SELECT card.id,user_id,
      CASE WHEN following THEN 'A roadmap idea you follow is live' ELSE 'Something you voted for is live' END,
      CASE WHEN following THEN card.title_en ELSE
        format('You voted high on %s, and it is live now. Thank you for helping me choose what to build.',card.title_en) END,
      CASE WHEN NOT following THEN
        jsonb_build_object('itemId',card.id,'titleCode','notif.roadmapDelivered.title','titleParams','{}'::jsonb,
          'messageCode','notif.roadmapDelivered.message','messageParams',
          jsonb_build_object('item',card.title_en,'itemDa',coalesce(nullif(card.title_da,''),card.title_en))) END
    FROM recipients ON CONFLICT DO NOTHING;
    PERFORM community_ideas.drain_legacy_live(card.id,100);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION community_ideas.legacy_status_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE tracked boolean;
BEGIN
  IF NEW.status NOT IN ('planned','in_progress','shipped') OR NOT NEW.approved
    OR NEW.category IS NOT DISTINCT FROM 'growth' THEN RETURN NEW; END IF;
  IF EXISTS (SELECT FROM community_ideas.ideas i WHERE i.item_id=NEW.id
      AND i.status IN ('voting','planned','live')) THEN RETURN NEW; END IF;

  SELECT reserved INTO tracked FROM community_ideas.legacy_milestones WHERE item_id=NEW.id;
  IF NOT coalesce(tracked,false) THEN
    INSERT INTO community_ideas.legacy_milestones(item_id,planned_seen,live_seen)
      VALUES(NEW.id,community_ideas.legacy_dated_plan(NEW) OR NEW.status='shipped',NEW.status='shipped') ON CONFLICT(item_id) DO UPDATE
      SET planned_seen=community_ideas.legacy_milestones.planned_seen OR excluded.planned_seen,
        live_seen=community_ideas.legacy_milestones.live_seen OR excluded.live_seen;
  ELSIF community_ideas.legacy_dated_plan(NEW) THEN
    PERFORM community_ideas.legacy_deliver(NEW,'planned');
  ELSIF NEW.status='shipped' AND NEW.flag_key IS NOT NULL AND EXISTS (
    SELECT FROM public.app_config WHERE key=NEW.flag_key AND value #>> '{}' IN ('on','true')
  ) THEN
    PERFORM community_ideas.legacy_deliver(NEW,'live');
  END IF;
  RETURN NEW;
END $$;

-- The existing flag-sync can skip an already-shipped item. If a card was
-- marked shipped while still beta, only the later genuine public flip counts.
CREATE OR REPLACE FUNCTION community_ideas.legacy_flag_live()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE card public.roadmap_items%ROWTYPE;
BEGIN
  IF (NEW.value #>> '{}') IN ('on','true') THEN
    FOR card IN SELECT r.* FROM public.roadmap_items r
      JOIN community_ideas.legacy_milestones m ON m.item_id=r.id
      WHERE r.flag_key=NEW.key AND r.status='shipped' AND m.reserved AND NOT m.live_seen
      ORDER BY r.id FOR NO KEY UPDATE OF r
    LOOP
      PERFORM community_ideas.legacy_deliver(card,'live');
    END LOOP;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.player_ideas_legacy_review()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';
  END IF;
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('item_id',r.id,'title',r.title_en,'status',r.status)
    ORDER BY r.title_en,r.id) FROM public.roadmap_items r JOIN community_ideas.legacy_milestones m ON m.item_id=r.id
    WHERE m.reserved AND NOT m.live_seen AND r.approved AND r.status='shipped'
      AND r.flag_key IS NULL AND r.category IS DISTINCT FROM 'growth'),'[]'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION public.player_ideas_legacy_live(p_item uuid,p_players_live boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE card public.roadmap_items%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';
  END IF;
  IF p_players_live IS NOT TRUE THEN RAISE EXCEPTION 'Confirm delivery to players'; END IF;
  SELECT * INTO STRICT card FROM public.roadmap_items WHERE id=p_item FOR NO KEY UPDATE;
  IF card.status<>'shipped' OR NOT card.approved OR card.flag_key IS NOT NULL OR card.category IS NOT DISTINCT FROM 'growth'
    OR NOT EXISTS (SELECT FROM community_ideas.legacy_milestones WHERE item_id=p_item AND reserved) THEN
    RAISE EXCEPTION 'Card is not awaiting an unflagged release confirmation';
  END IF;
  PERFORM community_ideas.legacy_deliver(card,'live');
END $$;

REVOKE ALL ON FUNCTION community_ideas.legacy_dated_plan(public.roadmap_items),community_ideas.legacy_follow_started(),community_ideas.legacy_deliver(public.roadmap_items,text),
  community_ideas.legacy_status_changed(),community_ideas.legacy_flag_live() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.player_ideas_legacy_review(),public.player_ideas_legacy_live(uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.player_ideas_legacy_review(),public.player_ideas_legacy_live(uuid,boolean) TO authenticated;

DROP TRIGGER IF EXISTS legacy_follow_started ON community_ideas.follows;
CREATE TRIGGER legacy_follow_started AFTER INSERT ON community_ideas.follows
  FOR EACH ROW EXECUTE FUNCTION community_ideas.legacy_follow_started();
DROP TRIGGER IF EXISTS legacy_follow_status ON public.roadmap_items;
CREATE TRIGGER legacy_follow_status AFTER INSERT OR UPDATE OF status,approved,horizon,issue_ref,flag_key ON public.roadmap_items
  FOR EACH ROW EXECUTE FUNCTION community_ideas.legacy_status_changed();
DROP TRIGGER IF EXISTS legacy_follow_flag_live ON public.app_config;
CREATE TRIGGER legacy_follow_flag_live AFTER INSERT OR UPDATE OF value ON public.app_config
  FOR EACH ROW EXECUTE FUNCTION community_ideas.legacy_flag_live();

COMMIT;
