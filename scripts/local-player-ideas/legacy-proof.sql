-- Role and integration assertions for a fresh synthetic DB from pg17-baseline.sh.
-- Requires both local proposal files. Roll back every fixture mutation.
\set ON_ERROR_STOP on
BEGIN;
DO $$BEGIN
  IF current_database() !~ '^cz_ideas_[a-z0-9_]+$' THEN RAISE EXCEPTION 'Local fixture only'; END IF;
END$$;
CREATE FUNCTION pg_temp.check_ok(ok boolean,reason text) RETURNS void
LANGUAGE plpgsql AS $$BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION '%',reason; END IF; END$$;
UPDATE community_ideas.settings SET enabled=true;
INSERT INTO public.roadmap_items(id,engine,title_en,title_da,approved,status)
 SELECT ('10000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'club','Synthetic legacy '||i,'Synthetic legacy '||i,true,'active'
 FROM generate_series(1,3) i;
-- Card 2 is already genuinely planned when somebody follows.
UPDATE public.roadmap_items SET status='planned',issue_ref=10,horizon='2027-01-03'
 WHERE id='10000000-0000-4000-8000-000000000002';
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims"='{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000002"}';
SELECT public.player_ideas('follow',jsonb_build_object('item_id',id)) FROM public.roadmap_items WHERE id::text LIKE '10000000-%';
RESET ROLE;
SELECT pg_temp.check_ok((SELECT count(*) FROM public.notifications)=0,'following does not replay a plan');
UPDATE public.roadmap_items SET status='active' WHERE id='10000000-0000-4000-8000-000000000002';
UPDATE public.roadmap_items SET status='planned',issue_ref=11,horizon='2027-02-03' WHERE id::text LIKE '10000000-%';
SELECT pg_temp.check_ok((SELECT count(*) FROM public.notifications)=2,'only future first plans reach followers');
UPDATE public.roadmap_items SET issue_ref=12 WHERE id::text LIKE '10000000-%';
SELECT pg_temp.check_ok((SELECT count(*) FROM public.notifications)=2,'editing a plan cannot replay inbox messages');
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims"='{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000002"}';
SELECT public.player_ideas('unfollow','{"item_id":"10000000-0000-4000-8000-000000000003"}');
RESET ROLE;
INSERT INTO public.roadmap_votes(item_id,user_id,idea_score,importance_score)
 SELECT '10000000-0000-4000-8000-000000000001',id,5,5 FROM public.users
 WHERE id::text IN ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000004');
-- Card 3 lost its only subscriber. An unrelated high voter still has the existing #7792 entitlement.
INSERT INTO public.roadmap_votes(item_id,user_id,idea_score,importance_score)
 VALUES('10000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004',6,2);
INSERT INTO public.app_config(key,value) VALUES ('fixture_legacy_release','"beta"');
UPDATE public.roadmap_items SET flag_key='fixture_legacy_release' WHERE id='10000000-0000-4000-8000-000000000001';
UPDATE public.roadmap_items SET status='shipped' WHERE id::text LIKE '10000000-%';
SELECT pg_temp.check_ok((SELECT count(*) FROM public.notifications)=2,'beta or a shipped mark alone cannot send LIVE');
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims"='{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000002"}';
DO $$BEGIN
  PERFORM public.player_ideas_legacy_live('10000000-0000-4000-8000-000000000002',true);
  RAISE EXCEPTION 'unprivileged attestation succeeded';
EXCEPTION WHEN insufficient_privilege THEN NULL; END$$;
SET LOCAL "request.jwt.claims"='{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000001"}';
SELECT pg_temp.check_ok(jsonb_array_length(public.player_ideas_legacy_review())=2,'only unflagged shipped cards wait for confirmation');
SELECT public.player_ideas_legacy_live('10000000-0000-4000-8000-000000000002',true);
SELECT public.player_ideas_legacy_live('10000000-0000-4000-8000-000000000002',true);
SELECT public.player_ideas_legacy_live('10000000-0000-4000-8000-000000000003',true);
RESET ROLE;
SELECT pg_temp.check_ok((SELECT count(*) FROM public.notifications)=4,'unflagged confirmation is once only and preserves remaining high voters');
SELECT pg_temp.check_ok(NOT EXISTS(SELECT FROM public.notifications WHERE related_id='10000000-0000-4000-8000-000000000003'
 AND type='roadmap_delivered' AND user_id='00000000-0000-4000-8000-000000000002'),'unsubscribe suppresses future LIVE');
CREATE FUNCTION pg_temp.fail_delivery() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN
 RAISE EXCEPTION 'fixture inbox unavailable' USING ERRCODE='XX999'; END$$;
CREATE TRIGGER fixture_fail_delivery BEFORE INSERT ON public.notifications FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_delivery();
UPDATE public.app_config SET value='"on"' WHERE key='fixture_legacy_release';
SELECT pg_temp.check_ok((SELECT value='"on"' FROM public.app_config WHERE key='fixture_legacy_release'),'inbox failure cannot roll back a player release');
SELECT pg_temp.check_ok((SELECT count(*) FROM community_ideas.legacy_live_queue)=2,'pending recipients survive failed inbox inserts');
SELECT pg_temp.check_ok((SELECT count(*) FROM public.roadmap_delivery_receipts WHERE item_id='10000000-0000-4000-8000-000000000001')=0,
 'inbox error rolls back LIVE receipt');
DROP TRIGGER fixture_fail_delivery ON public.notifications;
SET LOCAL ROLE service_role;
SELECT pg_temp.check_ok(public.player_ideas_retry_live()=2,'service retry delivered pending recipients');
SELECT pg_temp.check_ok(public.player_ideas_retry_live()=0,'repeat retry has no work');
RESET ROLE;
UPDATE public.app_config SET value='"on"' WHERE key='fixture_legacy_release';
UPDATE public.app_config SET value='"on"' WHERE key='fixture_legacy_release';
SELECT pg_temp.check_ok((SELECT count(*) FROM public.roadmap_delivery_receipts WHERE item_id='10000000-0000-4000-8000-000000000001')=2,
 'overlapping follower and high-voter share one LIVE receipt');
SELECT pg_temp.check_ok((SELECT count(*) FROM public.notifications WHERE type='roadmap_delivered')=4,'LIVE inboxes complete exactly once');
SELECT pg_temp.check_ok((SELECT count(*) FROM public.notifications WHERE metadata->>'titleCode'='notif.roadmapDelivered.title')=2,
 'high-voter-only recipient gets localized #7792 notice');
SELECT pg_temp.check_ok((SELECT count(*) FROM public.roadmap_votes)=3,'legacy votes retained');
ROLLBACK;
\echo Legacy plan, LIVE, overlap, opt-out, roles, failure/retry and history checks passed.
