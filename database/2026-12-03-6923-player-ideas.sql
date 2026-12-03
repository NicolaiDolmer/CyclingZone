-- #6923 / #7796 / #7792 · Spillernes roadmap-idéer (PR #9051).
--
-- En manager indsender en idé, som er privat, indtil admin godkender den
-- praecise version i Growth. Spilleren kan foelge et eksisterende kort i stedet
-- for at lave en dublet. Offentligt navn er et aktivt tilvalg.
--
-- Kontakt: app_config.player_ideas_6923 (off|beta|on), seedet "off". Slukket
-- afviser serveren nye indsendelser og nye foelg, og spillerfladen er skjult
-- (frontend kalder ingen idé-RPC'er). Serveren tillader stadig at laese egen
-- historik og at stoppe et foelg; admin kan moderere eksisterende idéer.
--
-- Idempotent: CREATE ... IF NOT EXISTS, CREATE OR REPLACE, DROP TRIGGER IF
-- EXISTS og ON CONFLICT DO NOTHING. Genkoersel sender ingen beskeder.
-- RLS er slaaet til paa alle nye tabeller; klientroller har ingen grants.
-- Kontosletning: BEFORE DELETE paa public.users sletter private idéer og
-- anonymiserer offentliggjorte (erase_author).
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE SCHEMA IF NOT EXISTS community_ideas;
REVOKE ALL ON SCHEMA community_ideas FROM PUBLIC, anon, authenticated;

-- Feature-kontakten (off|beta|on) bor i app_config som alle andre kontakter (#4948).
-- Seedes slukket; en eksisterende raekke roeres aldrig (genkoersel er sikker).
INSERT INTO public.app_config(key,value,description)
  VALUES('player_ideas_6923','"off"'::jsonb,'#6923 Spillernes roadmap-idéer: indsendelse og følg (off|beta|on)')
  ON CONFLICT (key) DO NOTHING;
CREATE OR REPLACE FUNCTION community_ideas.intake_stage()
RETURNS text LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT coalesce((SELECT CASE WHEN c.value = 'true'::jsonb OR c.value #>> '{}' = 'on' THEN 'on'
                               WHEN c.value #>> '{}' = 'beta' THEN 'beta' ELSE 'off' END
                   FROM public.app_config c WHERE c.key='player_ideas_6923'),'off')
$$;

CREATE TABLE IF NOT EXISTS community_ideas.ideas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author uuid REFERENCES public.users(id) ON DELETE SET NULL,
  request_id uuid,
  request_fingerprint bytea,
  title text NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 120),
  explanation text NOT NULL CHECK(length(trim(explanation)) BETWEEN 1 AND 600),
  category text NOT NULL CHECK(category IN ('races','tactics','selection','training','development','form','academy','market','economy','sponsors','board','club','rider_profile','calendar','social','navigation','help','tech')),
  public_name boolean NOT NULL DEFAULT false,
  handle text,
  status text NOT NULL DEFAULT 'received' CHECK(status IN ('received','needs_author_approval','voting','planned','live','duplicate','not_selected','archived')),
  version integer NOT NULL DEFAULT 1,
  item_id uuid REFERENCES public.roadmap_items(id) ON DELETE SET NULL,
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
  item_id uuid NOT NULL REFERENCES public.roadmap_items(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  PRIMARY KEY(item_id,user_id)
);
CREATE TABLE IF NOT EXISTS community_ideas.receipts (
  item_id uuid NOT NULL, user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  event text NOT NULL, PRIMARY KEY(item_id,user_id,event)
);

-- Alt sker gennem SECURITY DEFINER-funktionerne nedenfor. Tabellerne er lukket
-- for klientroller: ingen grants, RLS slaaet til og ingen policies.
ALTER TABLE community_ideas.ideas ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_ideas.follows ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_ideas.receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA community_ideas FROM PUBLIC, anon, authenticated;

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
-- secdef-lint: allow player_ideas_public (roadmap-siden laeser kun godkendte offentlige kort; ingen private kolonner, ingen argumenter)
GRANT EXECUTE ON FUNCTION public.player_ideas_public() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.player_ideas(action text,payload jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  actor uuid := auth.uid(); adm boolean := false; eligible boolean := false; stage text;
  manager text; subject community_ideas.ideas; card public.roadmap_items;
  fingerprint bytea; previous_fingerprint bytea; submission_id uuid; share_name boolean; expected_name text;
  decision text := payload->>'decision'; response jsonb; recipient record;
  title_text text := trim(payload->>'title'); body_text text := trim(payload->>'explanation');
  category_text text := trim(payload->>'category'); item uuid; flag text; failed_table text;
BEGIN
  stage := community_ideas.intake_stage();
  SELECT u.role='admin' INTO adm FROM public.users u WHERE u.id=actor;
  adm := coalesce(adm,false);
  SELECT (stage='on' OR (stage='beta' AND (adm OR u.is_beta_tester IS TRUE))), t.manager_name INTO eligible,manager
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
    -- Serialiser alle indsendelser fra samme forfatter (uanset request_id), saa to samtidige kald
    -- ikke begge ser under 5 ventende og indsaetter hver sin (Codex P2 paa #9051).
    PERFORM pg_advisory_xact_lock(hashtextextended('player_idea_author:' || actor::text,0));
    -- Loft: hoejst 5 idéer, der venter paa gennemgang, pr. forfatter (RPC'en gaar uden om backendens rate limiter).
    IF (SELECT count(*) FROM community_ideas.ideas i WHERE i.author=actor
        AND i.status IN ('received','needs_author_approval')) >= 5 THEN
      RAISE EXCEPTION 'Too many ideas waiting for review' USING ERRCODE='P0001';
    END IF;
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
          jsonb_build_object('communityIdeaAction','review_revision','titleCode','notif.communityIdea.revisionTitle','titleParams','{}'::jsonb));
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
      PERFORM community_ideas.notify(item,subject.author,'voting','Your idea is open for voting',subject.title,
        jsonb_build_object('itemId',item,'titleCode','notif.communityIdea.votingTitle','titleParams','{}'::jsonb));
    -- #6923: et offentliggjort spillerkort kan arkiveres fra Growth. Idéen slipper kortet foerst,
    -- saa guard_item ikke laengere beskytter det; derefter arkiveres kortet som ethvert andet.
    ELSIF action='moderate' AND decision='archive' AND subject.status IN ('voting','planned') THEN
      IF nullif(trim(payload->>'reason'),'') IS NULL THEN RAISE EXCEPTION 'Private reason required'; END IF;
      item:=subject.item_id;
      UPDATE community_ideas.ideas SET status='archived',reason=trim(payload->>'reason'),version=version+1 WHERE id=subject.id;
      UPDATE public.roadmap_items SET status='archived' WHERE id=item;
      DELETE FROM community_ideas.follows WHERE item_id=item;
      IF subject.author IS NOT NULL THEN PERFORM community_ideas.notify(item,subject.author,'archived','Your idea was archived',subject.title,
        jsonb_build_object('itemId',item,'communityIdeaAction','archived','titleCode','notif.communityIdea.archivedTitle','titleParams','{}'::jsonb)); END IF;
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
          SELECT v.user_id,false FROM public.roadmap_votes v JOIN public.users vu ON vu.id=v.user_id WHERE decision='live' AND v.item_id=item AND (v.idea_score>=5 OR v.importance_score>=5)
        ) recipients GROUP BY user_id ORDER BY user_id
      LOOP
        PERFORM community_ideas.notify(item,recipient.user_id,decision,
          CASE WHEN decision='planned' THEN 'A community idea is planned' WHEN recipient.interested THEN 'A community idea is live' ELSE 'Something you voted for is live' END,
          CASE WHEN decision='planned' THEN subject.title||' · #'||subject.issue||' · '||subject.date
               WHEN recipient.interested THEN subject.title ELSE 'You voted high on '||subject.title||', and it is live now. Thank you for helping me choose what to build.' END,
          CASE WHEN decision='live' AND NOT recipient.interested THEN jsonb_build_object('itemId',item,'titleCode','notif.roadmapDelivered.title',
            'titleParams','{}'::jsonb,'messageCode','notif.roadmapDelivered.message',
            'messageParams',jsonb_build_object('item',card.title_en,'itemDa',card.title_da))
            ELSE jsonb_build_object('itemId',item,'titleCode',CASE WHEN decision='planned' THEN 'notif.communityIdea.plannedTitle' ELSE 'notif.communityIdea.liveTitle' END,
            'titleParams','{}'::jsonb) END);
      END LOOP;
    ELSE RAISE EXCEPTION 'Invalid review transition';
    END IF;
  ELSE RAISE EXCEPTION 'Unknown action';
  END IF;
  RETURN '{"ok":true}'::jsonb;
EXCEPTION WHEN check_violation OR not_null_violation OR foreign_key_violation OR unique_violation THEN
  -- Postgres constraint DETAIL can contain the entire private row, including author.
  -- Kun fejl fra idé-tabellerne maskeres; roadmap_items' egne regler (fx plan-kravet) vises som de er.
  GET STACKED DIAGNOSTICS failed_table = TABLE_NAME;
  IF failed_table IN ('ideas','follows','receipts') OR failed_table = '' THEN
    RAISE EXCEPTION 'Invalid idea fields' USING ERRCODE='22023';
  END IF;
  RAISE;
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA community_ideas FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.player_ideas(text,jsonb) FROM PUBLIC,anon,authenticated;
-- secdef-lint: allow player_ideas (spilleren og Growth kalder den som RPC; auth.uid() afgoer ejerskab, kontakten og is_beta_tester afgoer adgang, admin-handlinger afviser andre med 42501)
GRANT EXECUTE ON FUNCTION public.player_ideas(text,jsonb) TO authenticated;

-- Del 2: foelg et eksisterende kort. Only a voluntary follow takes an existing, unshipped card out of the legacy
-- sweep. Its future LIVE fanout then shares #7792's durable recipient receipts.
CREATE TABLE IF NOT EXISTS community_ideas.legacy_milestones (
  item_id uuid PRIMARY KEY REFERENCES public.roadmap_items(id) ON DELETE CASCADE,
  reserved boolean NOT NULL DEFAULT false,
  planned_seen boolean NOT NULL DEFAULT false,
  live_seen boolean NOT NULL DEFAULT false
);
ALTER TABLE community_ideas.legacy_milestones ENABLE ROW LEVEL SECURITY;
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
ALTER TABLE community_ideas.legacy_live_queue ENABLE ROW LEVEL SECURITY;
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
DECLARE stage text; recipient uuid;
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

  stage := community_ideas.intake_stage();
  IF stage<>'off' AND milestone='planned' THEN
    FOR recipient IN SELECT f.user_id FROM community_ideas.follows f
      JOIN public.users u ON u.id=f.user_id AND (stage='on' OR u.is_beta_tester IS TRUE OR u.role='admin')
      WHERE f.item_id=card.id ORDER BY f.user_id
    LOOP
      PERFORM community_ideas.notify(card.id,recipient,milestone,
        'A roadmap idea you follow is planned',format('%s · #%s · %s',card.title_en,card.issue_ref,card.horizon));
    END LOOP;
  END IF;

  IF milestone='live' THEN
    WITH interested AS (
      SELECT f.user_id,true AS following FROM community_ideas.follows f JOIN public.users u ON u.id=f.user_id
        WHERE stage<>'off' AND f.item_id=card.id AND (stage='on' OR u.is_beta_tester IS TRUE OR u.role='admin')
      UNION ALL
      -- Kun stemmegivere med en public.users-raekke (en halvt slettet konto maa ikke vaelte leveringen).
      SELECT v.user_id,false FROM public.roadmap_votes v JOIN public.users vu ON vu.id=v.user_id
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
  -- Samme regel som app_config_sync_roadmap: fejl eller laase her maa aldrig vaelte
  -- eller holde selve flippet. Et kort der springes over, leveres ved naeste flip/admin-bekraeftelse.
  IF (NEW.value #>> '{}') IN ('on','true') THEN
    BEGIN
      PERFORM set_config('lock_timeout','200ms',true);
      FOR card IN SELECT r.* FROM public.roadmap_items r
        JOIN community_ideas.legacy_milestones m ON m.item_id=r.id
        WHERE r.flag_key=NEW.key AND r.status='shipped' AND m.reserved AND NOT m.live_seen
        ORDER BY r.id FOR NO KEY UPDATE OF r SKIP LOCKED
      LOOP
        PERFORM community_ideas.legacy_deliver(card,'live');
      END LOOP;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'player ideas: live delivery for flag % skipped (%)', NEW.key, SQLSTATE;
    END;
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
-- secdef-lint: allow player_ideas_legacy_review (Growth kalder den som RPC; afviser alle andre end admin med 42501)
-- secdef-lint: allow player_ideas_legacy_live (Growth kalder den som RPC; afviser alle andre end admin med 42501)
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

NOTIFY pgrst, 'reload schema';
