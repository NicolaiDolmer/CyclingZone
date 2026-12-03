-- Local PG17 synthetic proof. Requires the dated roadmap and team retirement baseline.
-- All fixtures and messages are rolled back on success. psql -v ON_ERROR_STOP=1.
BEGIN;
CREATE FUNCTION pg_temp.expect_rejection(op text,args jsonb,expected text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    PERFORM public.player_ideas(op,args);
  EXCEPTION WHEN OTHERS THEN
    IF position(expected IN SQLERRM)>0 THEN RETURN; END IF;
    RAISE;
  END;
  RAISE EXCEPTION 'Expected % to reject: %',op,expected;
END $$;

DO $proof$
DECLARE
  author_id constant uuid:='aa000001-0000-4000-8000-000000000001';
  owner_id constant uuid:='aa000001-0000-4000-8000-000000000002';
  voter_id constant uuid:='aa000001-0000-4000-8000-000000000003';
  original jsonb:=jsonb_build_object('request_id',gen_random_uuid(),'title','Support Polish teams','explanation','A synthetic fixture.','category','club','public_name',true,'expected_handle','Synthetic opted-in handle');
  candidate uuid; canonical uuid; legacy uuid; duplicate uuid; private_draft uuid;
  changed jsonb; c jsonb; projected jsonb;
BEGIN
  ASSERT NOT has_function_privilege('anon','public.player_ideas(text,jsonb)','execute');
  ASSERT has_function_privilege('anon','public.player_ideas_public()','execute');
  ASSERT NOT has_schema_privilege('authenticated','community_ideas','usage');
  INSERT INTO auth.users VALUES(author_id),(owner_id),(voter_id);
  INSERT INTO public.users(id,email,username,role,is_beta_tester) VALUES
    (author_id,'erasure-author@example.invalid','EraseFixtureAuthor','manager',true),
    (owner_id,'erasure-owner@example.invalid','EraseFixtureOwner','admin',true),
    (voter_id,'erasure-voter@example.invalid','EraseFixtureVoter','manager',true);
  INSERT INTO public.teams(user_id,name,manager_name) VALUES
    (author_id,'Erasure synthetic author','Synthetic opted-in handle'),
    (voter_id,'Erasure synthetic voter','Synthetic voter');
  UPDATE community_ideas.settings SET enabled=true;
  PERFORM set_config('request.jwt.claim.sub',author_id::text,true);
  PERFORM pg_temp.expect_rejection('submit',original-'request_id','Submission request ID required');
  PERFORM pg_temp.expect_rejection('submit',original-'expected_handle','Preview your current public name');
  PERFORM pg_temp.expect_rejection('submit',original || '{"expected_handle":"Other handle"}','Preview your current public name');
  PERFORM public.player_ideas('submit',original);
  PERFORM public.player_ideas('submit',original);
  c:=public.player_ideas('mine',jsonb_build_object('request_id',original->>'request_id'));
  ASSERT jsonb_array_length(c)=1 AND (c->0->>'public_name')::boolean AND c->0->>'handle'='Synthetic opted-in handle';
  candidate:=(c->0->>'id')::uuid;
  PERFORM pg_temp.expect_rejection('submit',original||'{"public_name":false}','already received');
  PERFORM set_config('request.jwt.claim.sub',voter_id::text,true);
  ASSERT public.player_ideas('mine',jsonb_build_object('request_id',original->>'request_id'))='[]'::jsonb;
  PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
  changed:=jsonb_build_object('id',candidate,'version',1,'decision','correct','title','Support polish teams','explanation',original->>'explanation','category','club');
  PERFORM pg_temp.expect_rejection('moderate',changed,'Material edits require author approval');
  PERFORM public.player_ideas('moderate',changed||'{"decision":"propose"}');
  PERFORM set_config('request.jwt.claim.sub',author_id::text,true);
  PERFORM public.player_ideas('approve_revision',jsonb_build_object('id',candidate,'version',2));
  PERFORM public.player_ideas('submit',original);
  PERFORM pg_temp.expect_rejection('submit',original||'{"title":"Support polish teams"}','already received');
  PERFORM public.player_ideas('submit',original||jsonb_build_object('request_id',gen_random_uuid(),'title','Private draft for erasure','public_name',false));
  SELECT id INTO STRICT private_draft FROM community_ideas.ideas WHERE author=author_id AND title='Private draft for erasure';
  PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
  PERFORM public.player_ideas('moderate',jsonb_build_object('id',candidate,'version',3,'decision','voting'));
  SELECT item_id INTO STRICT canonical FROM community_ideas.ideas WHERE id=candidate;
  -- An independent public card can be deleted even if it has a duplicate and a follower.
  INSERT INTO public.roadmap_items(engine,horizon,title_en,title_da,category,approved)
    VALUES('club','unscheduled','Legacy synthetic','Legacy synthetic','club',true) RETURNING id INTO legacy;
  PERFORM set_config('request.jwt.claim.sub',voter_id::text,true);
  PERFORM public.player_ideas('submit',original || jsonb_build_object('request_id',gen_random_uuid(),'title','Legacy duplicate','public_name',false));
  SELECT id INTO STRICT duplicate FROM community_ideas.ideas WHERE author=voter_id AND title='Legacy duplicate';
  PERFORM public.player_ideas('follow',jsonb_build_object('item_id',legacy));
  PERFORM public.player_ideas('follow',jsonb_build_object('item_id',canonical));
  INSERT INTO public.roadmap_votes(user_id,item_id,idea_score,importance_score) VALUES(voter_id,canonical,5,5);
  PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
  PERFORM public.player_ideas('moderate',jsonb_build_object('id',duplicate,'version',1,'decision','duplicate','reason','Covered by the original','item_id',legacy));
  DELETE FROM public.roadmap_items WHERE id=legacy;
  ASSERT EXISTS(SELECT FROM community_ideas.ideas WHERE id=duplicate AND item_id IS NULL AND status='duplicate');
  ASSERT NOT EXISTS(SELECT FROM community_ideas.follows WHERE item_id=legacy);

  PERFORM set_config('request.jwt.claim.sub',author_id::text,true);
  PERFORM public.player_ideas('follow',jsonb_build_object('item_id',canonical));
  -- The existing admin route deletes public.users first, then auth.users.
  DELETE FROM public.users WHERE id=author_id;
  DELETE FROM auth.users WHERE id=author_id;
  ASSERT NOT EXISTS(SELECT FROM community_ideas.ideas WHERE author=author_id OR id=private_draft);
  ASSERT NOT EXISTS(SELECT FROM community_ideas.follows WHERE user_id=author_id);
  ASSERT NOT EXISTS(SELECT FROM community_ideas.receipts WHERE user_id=author_id);
  ASSERT NOT EXISTS(SELECT FROM public.notifications WHERE user_id=author_id);
  ASSERT EXISTS(SELECT FROM community_ideas.ideas WHERE id=candidate AND author IS NULL AND handle IS NULL
    AND NOT public_name AND request_id IS NULL AND request_fingerprint IS NULL);
  SELECT value INTO STRICT projected FROM jsonb_array_elements(public.player_ideas_public()) WHERE value->>'item_id'=canonical::text;
  ASSERT projected->>'title'='Support polish teams' AND projected->'handle'='null'::jsonb;
  ASSERT EXISTS(SELECT FROM public.roadmap_votes WHERE item_id=canonical AND user_id=voter_id AND idea_score=5);
  PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
  PERFORM public.player_ideas('moderate',jsonb_build_object('id',candidate,'version',4,'decision','planned','issue',42,'date','2027-01-02'));
  PERFORM public.player_ideas('moderate',jsonb_build_object('id',candidate,'version',5,'decision','live','player_live',true));
  ASSERT (SELECT count(*) FROM community_ideas.receipts WHERE item_id=canonical AND user_id=voter_id AND event IN ('planned','live'))=2;
END $proof$;
ROLLBACK;
\echo PASS erasure, active canonical continuity, changed-intent detection, exact approval, anonymous projection and legacy deletion
