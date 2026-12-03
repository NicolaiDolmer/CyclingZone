-- Local draft only. Apply inside the disposable PG17 fixture after the roadmap migrations.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE SCHEMA IF NOT EXISTS community_ideas;
REVOKE ALL ON SCHEMA community_ideas FROM PUBLIC, anon, authenticated;
CREATE TABLE IF NOT EXISTS community_ideas.settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  enabled boolean NOT NULL DEFAULT false
);
INSERT INTO community_ideas.settings DEFAULT VALUES ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS community_ideas.ideas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author uuid NOT NULL REFERENCES public.users(id),
  request_id uuid NOT NULL,
  title text NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 120),
  explanation text NOT NULL CHECK(length(trim(explanation)) BETWEEN 1 AND 600),
  category text NOT NULL CHECK(category IN ('races','tactics','selection','training','development','form','academy','market','economy','sponsors','board','club','rider_profile','calendar','social','navigation','help','tech')),
  public_name boolean NOT NULL DEFAULT false,
  handle text,
  status text NOT NULL DEFAULT 'received' CHECK(status IN ('received','needs_author_approval','voting','planned','live','duplicate','not_selected')),
  version integer NOT NULL DEFAULT 1,
  item_id uuid REFERENCES public.roadmap_items(id),
  reason text CHECK(length(trim(reason)) BETWEEN 1 AND 600),
  issue integer CHECK(issue > 0),
  date date,
  flag_key text,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(author,request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS ideas_canonical ON community_ideas.ideas(item_id)
 WHERE status IN ('voting','planned','live');
CREATE TABLE IF NOT EXISTS community_ideas.follows (
  item_id uuid NOT NULL REFERENCES public.roadmap_items(id),
  user_id uuid NOT NULL REFERENCES public.users(id),
  PRIMARY KEY(item_id,user_id)
);
CREATE TABLE IF NOT EXISTS community_ideas.receipts (
  item_id uuid NOT NULL, user_id uuid NOT NULL REFERENCES public.users(id),
  event text NOT NULL, PRIMARY KEY(item_id,user_id,event)
);

-- Upgrade earlier local drafts without inventing initial content for edited submissions.
-- A legacy row without a fingerprint is never acknowledged as an exact replay.
ALTER TABLE community_ideas.ideas ADD COLUMN IF NOT EXISTS request_fingerprint bytea;
ALTER TABLE community_ideas.ideas ALTER COLUMN author DROP NOT NULL, ALTER COLUMN request_id DROP NOT NULL;
ALTER TABLE community_ideas.ideas
  DROP CONSTRAINT IF EXISTS ideas_author_fkey,
  ADD CONSTRAINT ideas_author_fkey FOREIGN KEY(author) REFERENCES public.users(id) ON DELETE SET NULL,
  DROP CONSTRAINT IF EXISTS ideas_item_id_fkey,
  ADD CONSTRAINT ideas_item_id_fkey FOREIGN KEY(item_id) REFERENCES public.roadmap_items(id) ON DELETE SET NULL;
ALTER TABLE community_ideas.follows
  DROP CONSTRAINT IF EXISTS follows_user_id_fkey,
  ADD CONSTRAINT follows_user_id_fkey FOREIGN KEY(user_id) REFERENCES public.users(id) ON DELETE CASCADE,
  DROP CONSTRAINT IF EXISTS follows_item_id_fkey,
  ADD CONSTRAINT follows_item_id_fkey FOREIGN KEY(item_id) REFERENCES public.roadmap_items(id) ON DELETE CASCADE;
ALTER TABLE community_ideas.receipts
  DROP CONSTRAINT IF EXISTS receipts_user_id_fkey,
  ADD CONSTRAINT receipts_user_id_fkey FOREIGN KEY(user_id) REFERENCES public.users(id) ON DELETE CASCADE;

CREATE OR REPLACE FUNCTION community_ideas.erase_author()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  DELETE FROM community_ideas.ideas WHERE author=OLD.id AND status NOT IN ('voting','planned','live');
  UPDATE community_ideas.ideas
    SET author=NULL, handle=NULL, public_name=false, request_id=NULL, request_fingerprint=NULL
    WHERE author=OLD.id;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS community_ideas_erase_author ON public.users;
CREATE TRIGGER community_ideas_erase_author BEFORE DELETE ON public.users
  FOR EACH ROW EXECUTE FUNCTION community_ideas.erase_author();

CREATE OR REPLACE FUNCTION community_ideas.notify(p_item uuid,p_user uuid,p_event text,p_title text,p_message text,p_metadata jsonb DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF p_event = 'live' THEN
    INSERT INTO public.roadmap_delivery_receipts(item_id,user_id) VALUES(p_item,p_user)
      ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN; END IF;
  END IF;
  INSERT INTO community_ideas.receipts VALUES(p_item,p_user,p_event) ON CONFLICT DO NOTHING;
  IF FOUND THEN
    INSERT INTO public.notifications(user_id,type,title,message,related_id,metadata)
      VALUES(p_user,CASE WHEN p_event='live' THEN 'roadmap_delivered' ELSE 'admin_notice' END,p_title,p_message,p_item,coalesce(p_metadata,jsonb_build_object('itemId',p_item)));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION community_ideas.normalize(p_text text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT trim(regexp_replace(p_text,'[[:space:]]+',' ','g'))
$$;
-- The private source row is the authority. Direct Growth edits must respect its reviewed text
-- and explicit release decision. Flag reconciliation can safely report beta progress.
CREATE OR REPLACE FUNCTION community_ideas.guard_item()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE idea community_ideas.ideas;
BEGIN
  SELECT * INTO idea FROM community_ideas.ideas WHERE item_id=OLD.id AND status IN ('voting','planned','live');
  IF FOUND THEN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Manage this card through Community ideas'; END IF;
    IF NEW.title_en IS DISTINCT FROM idea.title OR NEW.title_da IS DISTINCT FROM idea.title
       OR NEW.category IS DISTINCT FROM idea.category OR NOT NEW.approved OR NEW.delivery_notified_at IS NULL
       OR NEW.flag_key IS DISTINCT FROM idea.flag_key
       OR NEW.issue_ref IS DISTINCT FROM idea.issue
       OR NEW.horizon IS DISTINCT FROM coalesce(idea.date::text,'unscheduled')
       THEN RAISE EXCEPTION 'Manage this card through Community ideas'; END IF;
    IF NEW.status='shipped' AND idea.status='planned' AND
       (pg_trigger_depth()>1 OR NEW.flag_key IS DISTINCT FROM OLD.flag_key) THEN
      NEW.status := CASE WHEN NEW.beta_since IS NULL THEN 'planned' ELSE 'in_progress' END;
      NEW.shipped_at := OLD.shipped_at;
    ELSIF pg_trigger_depth()>1 AND idea.status='planned' AND NEW.status='in_progress' AND NEW.beta_since IS NULL THEN
      NEW.status := 'planned';
    END IF;
    IF NEW.status NOT IN (CASE idea.status WHEN 'voting' THEN 'active' WHEN 'planned' THEN 'planned' ELSE 'shipped' END,
                          CASE WHEN idea.status='planned' AND NEW.beta_since IS NOT NULL THEN 'in_progress' ELSE '' END)
       THEN RAISE EXCEPTION 'Use the reviewed community milestone'; END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS zz_community_guard ON public.roadmap_items;
CREATE TRIGGER zz_community_guard BEFORE UPDATE OR DELETE ON public.roadmap_items
 FOR EACH ROW EXECUTE FUNCTION community_ideas.guard_item();

-- The anonymous endpoint has no action dispatcher or private columns.
CREATE OR REPLACE FUNCTION public.player_ideas_public()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('item_id',i.item_id,'title',i.title,'explanation',i.explanation,'category',i.category,
      'submitted_at',i.submitted_at,'handle',CASE WHEN i.public_name THEN i.handle END) ORDER BY i.submitted_at,i.id)
      FROM community_ideas.ideas i JOIN public.roadmap_items r ON r.id=i.item_id
      WHERE r.approved AND r.category IS DISTINCT FROM 'growth' AND r.status IN ('active','planned','in_progress','shipped') AND i.status IN ('voting','planned','live')), '[]'::jsonb)
$$;
REVOKE ALL ON FUNCTION public.player_ideas_public() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.player_ideas_public() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.player_ideas(action text,payload jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  actor uuid := auth.uid(); adm boolean := false; eligible boolean := false; enabled boolean;
  manager text; subject community_ideas.ideas; card public.roadmap_items;
  fingerprint bytea; previous_fingerprint bytea; submission_id uuid; share_name boolean; expected_name text;
  decision text := payload->>'decision'; response jsonb; recipient record;
  title_text text := trim(payload->>'title'); body_text text := trim(payload->>'explanation');
  category_text text := trim(payload->>'category'); item uuid; flag text;
BEGIN
  SELECT s.enabled INTO enabled FROM community_ideas.settings s;
  SELECT u.role='admin' INTO adm FROM public.users u WHERE u.id=actor;
  adm := coalesce(adm,false);
  SELECT enabled AND (adm OR u.is_beta_tester IS TRUE), t.manager_name INTO eligible,manager
    FROM public.users u JOIN public.teams t ON t.user_id=u.id AND t.is_ai=false AND t.is_bank IS NOT TRUE AND t.retired_at IS NULL
    WHERE u.id=actor ORDER BY t.id LIMIT 1;
  eligible := coalesce(eligible,false);
  manager:=trim(manager);
  IF manager IS NULL OR length(trim(manager)) NOT BETWEEN 1 AND 60 OR manager ~ '[@<>[:cntrl:]]'
    OR manager ~* '([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})' THEN manager:=NULL; END IF;
  IF action='gate' THEN RETURN jsonb_build_object('eligible',eligible,'admin',adm,'handle',manager); END IF;
  IF action='public' THEN RETURN public.player_ideas_public(); END IF;
  IF actor IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE='42501'; END IF;
  IF action IN ('mine','review') THEN
    IF action='review' AND NOT adm THEN RAISE EXCEPTION 'Admin required' USING ERRCODE='42501'; END IF;
    SELECT jsonb_agg(to_jsonb(i)-ARRAY['author','request_id','request_fingerprint','flag_key'] ORDER BY i.submitted_at DESC,i.id)
      INTO response FROM community_ideas.ideas i WHERE action='review' OR
        (i.author=actor AND (NOT payload ? 'request_id' OR i.request_id=(payload->>'request_id')::uuid));
    RETURN coalesce(response,'[]');
  ELSIF action='follows' THEN
    SELECT jsonb_agg(f.item_id ORDER BY f.item_id) INTO response FROM community_ideas.follows f WHERE f.user_id=actor;
    RETURN coalesce(response,'[]');
  ELSIF action IN ('follow','unfollow') THEN
    item := (payload->>'item_id')::uuid;
    SELECT * INTO card FROM public.roadmap_items WHERE id=item FOR UPDATE;
    IF action='follow' THEN
      IF NOT eligible OR card.approved IS NOT TRUE OR card.status NOT IN ('active','planned','in_progress')
         OR card.category IS NOT DISTINCT FROM 'growth' THEN RAISE EXCEPTION 'Card unavailable'; END IF;
      INSERT INTO community_ideas.follows VALUES(item,actor) ON CONFLICT DO NOTHING;
    ELSE DELETE FROM community_ideas.follows WHERE item_id=item AND user_id=actor;
    END IF;
  ELSIF action='submit' THEN
    submission_id := (payload->>'request_id')::uuid;
    IF submission_id IS NULL THEN RAISE EXCEPTION 'Submission request ID required'; END IF;
    IF payload ? 'public_name' AND jsonb_typeof(payload->'public_name') <> 'boolean' THEN
      RAISE EXCEPTION 'Choose whether to show your public name';
    END IF;
    share_name := coalesce((payload->>'public_name')::boolean,false);
    expected_name := CASE WHEN share_name THEN payload->>'expected_handle' END;
    IF share_name AND (jsonb_typeof(payload->'expected_handle') IS DISTINCT FROM 'string' OR expected_name='') THEN
      RAISE EXCEPTION 'Preview your current public name again';
    END IF;
    fingerprint := sha256(convert_to(jsonb_build_array(title_text,body_text,category_text,share_name,expected_name)::text,'UTF8'));
    -- Serialize the original intent even if the first response was lost. A lookup before
    -- rechecking the current cohort/name also handles a profile change after receipt.
    PERFORM pg_advisory_xact_lock(hashtextextended(actor::text || submission_id::text,0));
    SELECT i.request_fingerprint INTO previous_fingerprint FROM community_ideas.ideas i
      WHERE i.author=actor AND i.request_id=submission_id;
    IF FOUND THEN
      IF previous_fingerprint IS DISTINCT FROM fingerprint THEN RAISE EXCEPTION 'Submission already received with a different or unverified preview'; END IF;
      RETURN '{"ok":true}'::jsonb;
    END IF;
    IF NOT eligible THEN RAISE EXCEPTION 'Beta manager required' USING ERRCODE='42501'; END IF;
    IF share_name AND manager IS DISTINCT FROM expected_name THEN RAISE EXCEPTION 'Preview your current public name again'; END IF;
    INSERT INTO community_ideas.ideas(author,request_id,request_fingerprint,title,explanation,category,public_name,handle)
      VALUES(actor,submission_id,fingerprint,title_text,body_text,category_text,share_name,expected_name);
  ELSIF action IN ('moderate','approve_revision') THEN
    IF action='moderate' AND NOT adm THEN RAISE EXCEPTION 'Admin required' USING ERRCODE='42501'; END IF;
    SELECT * INTO subject FROM community_ideas.ideas WHERE id=(payload->>'id')::uuid AND (action='moderate' OR author=actor) FOR UPDATE;
    IF NOT FOUND OR subject.version IS DISTINCT FROM (payload->>'version')::int THEN RAISE EXCEPTION 'Unavailable or stale revision'; END IF;
    IF action='approve_revision' AND subject.status='needs_author_approval' THEN
      UPDATE community_ideas.ideas SET status='received',version=version+1 WHERE id=subject.id;
    ELSIF action='moderate' AND decision IN ('propose','correct') AND subject.status IN ('received','needs_author_approval') THEN
      IF decision='correct' AND (community_ideas.normalize(title_text) IS DISTINCT FROM community_ideas.normalize(subject.title)
        OR community_ideas.normalize(body_text) IS DISTINCT FROM community_ideas.normalize(subject.explanation))
        THEN RAISE EXCEPTION 'Material edits require author approval'; END IF;
      UPDATE community_ideas.ideas SET title=title_text,explanation=body_text,category=category_text,version=version+1,
        status=CASE WHEN decision='propose' THEN 'needs_author_approval' ELSE status END WHERE id=subject.id;
      IF decision='propose' THEN
        PERFORM community_ideas.notify(subject.id,subject.author,'revision-'||(subject.version+1),'Review your revised idea',title_text,
          jsonb_build_object('communityIdeaAction','review_revision'));
      END IF;
    ELSIF action='moderate' AND decision IN ('duplicate','not_selected') AND subject.status IN ('received','needs_author_approval') THEN
      IF nullif(trim(payload->>'reason'),'') IS NULL THEN RAISE EXCEPTION 'Private reason required'; END IF;
      IF decision='duplicate' THEN
        SELECT id INTO item FROM public.roadmap_items WHERE id=(payload->>'item_id')::uuid AND approved AND status<>'archived' AND category IS DISTINCT FROM 'growth';
        IF NOT FOUND THEN RAISE EXCEPTION 'Public canonical card required'; END IF;
      END IF;
      UPDATE community_ideas.ideas SET status=decision,reason=trim(payload->>'reason'),item_id=item,version=version+1 WHERE id=subject.id;
    ELSIF action='moderate' AND decision='voting' AND subject.status='received' THEN
      INSERT INTO public.roadmap_items(engine,horizon,title_en,title_da,approved,status,category,delivery_notified_at)
        VALUES(CASE WHEN subject.category IN ('races','tactics','selection') THEN 'races'
          WHEN subject.category IN ('training','development','form') THEN 'training' WHEN subject.category='academy' THEN 'youth'
          WHEN subject.category='market' THEN 'market' ELSE 'club' END,'unscheduled',subject.title,subject.title,true,'active',subject.category,now())
        RETURNING id INTO item;
      UPDATE community_ideas.ideas SET status='voting',item_id=item,version=version+1 WHERE id=subject.id;
      PERFORM community_ideas.notify(item,subject.author,'voting','Your idea is open for voting',subject.title);
    ELSIF action='moderate' AND ((decision='planned' AND subject.status='voting') OR (decision='live' AND subject.status='planned')) THEN
      item:=subject.item_id;
      SELECT * INTO STRICT card FROM public.roadmap_items WHERE id=item FOR UPDATE;
      IF decision='planned' THEN
        IF coalesce((payload->>'issue')::integer,0)<=0 OR coalesce(payload->>'date','') !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$'
           THEN RAISE EXCEPTION 'Issue and fixed date required'; END IF;
        flag:=nullif(trim(payload->>'flag_key'),'');
        IF flag IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.app_config WHERE key=flag) THEN RAISE EXCEPTION 'Unknown release flag'; END IF;
        UPDATE community_ideas.ideas SET status='planned',issue=(payload->>'issue')::int,date=(payload->>'date')::date,
          flag_key=flag,version=version+1 WHERE id=subject.id RETURNING * INTO subject;
        UPDATE public.roadmap_items SET status='planned',issue_ref=subject.issue,horizon=subject.date::text,flag_key=flag WHERE id=item;
      ELSE
        IF payload->'player_live' IS DISTINCT FROM 'true'::jsonb OR (card.flag_key IS NOT NULL AND NOT EXISTS(
          SELECT 1 FROM public.app_config WHERE key=card.flag_key AND value #>> '{}' IN ('on','true')))
          THEN RAISE EXCEPTION 'Confirmed player release required'; END IF;
        UPDATE community_ideas.ideas SET status='live',version=version+1 WHERE id=subject.id;
        UPDATE public.roadmap_items SET status='shipped',shipped_at=now() WHERE id=item;
      END IF;
      FOR recipient IN
        SELECT user_id,bool_or(interested) AS interested FROM (
          SELECT subject.author AS user_id,true AS interested WHERE subject.author IS NOT NULL UNION ALL
          SELECT f.user_id,true FROM community_ideas.follows f WHERE f.item_id=item UNION ALL
          SELECT v.user_id,false FROM public.roadmap_votes v WHERE decision='live' AND v.item_id=item AND (v.idea_score>=5 OR v.importance_score>=5)
        ) recipients GROUP BY user_id ORDER BY user_id
      LOOP
        PERFORM community_ideas.notify(item,recipient.user_id,decision,
          CASE WHEN decision='planned' THEN 'A community idea is planned' WHEN recipient.interested THEN 'A community idea is live' ELSE 'Something you voted for is live' END,
          CASE WHEN decision='planned' THEN subject.title||' · #'||subject.issue||' · '||subject.date
               WHEN recipient.interested THEN subject.title ELSE 'You voted high on '||subject.title||', and it is live now. Thank you for helping me choose what to build.' END,
          CASE WHEN decision='live' AND NOT recipient.interested THEN jsonb_build_object('itemId',item,'titleCode','notif.roadmapDelivered.title',
            'titleParams','{}'::jsonb,'messageCode','notif.roadmapDelivered.message',
            'messageParams',jsonb_build_object('item',card.title_en,'itemDa',card.title_da)) END);
      END LOOP;
    ELSE RAISE EXCEPTION 'Invalid review transition';
    END IF;
  ELSE RAISE EXCEPTION 'Unknown action';
  END IF;
  RETURN '{"ok":true}'::jsonb;
EXCEPTION WHEN check_violation OR not_null_violation THEN
  -- Postgres constraint DETAIL can contain the entire private row, including author.
  RAISE EXCEPTION 'Invalid idea fields' USING ERRCODE='22023';
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA community_ideas FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.player_ideas(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.player_ideas(text,jsonb) TO authenticated;
COMMIT;
