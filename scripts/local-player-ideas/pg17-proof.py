"""Exercise the approved local database proposal, using only deterministic synthetic accounts."""
import json
import re
import subprocess
import sys
from uuid import NAMESPACE_URL, uuid5
from concurrent.futures import ThreadPoolExecutor

DATABASE = sys.argv[1]
assert re.fullmatch(r'cz_ideas_[a-z0-9_]+', DATABASE)
CONTAINER = 'cz-ideas-local-pg17'
assert subprocess.check_output(['docker', 'inspect', '-f', '{{.HostConfig.NetworkMode}}', CONTAINER], text=True).strip() == 'none'
ADMIN, AUTHOR, FOLLOWER, ORDINARY = [f'00000000-0000-4000-8000-{i:012d}' for i in range(1, 5)]
checks = []


def sql(statement, actor=None, deny=False):
    role = 'anon' if actor == 'anonymous' else 'authenticated'
    if actor:
        claims = json.dumps(({'role': role} if actor == 'anonymous' else {'role': role, 'sub': actor}))
        statement = f"""BEGIN;
SET LOCAL ROLE {role};
SET LOCAL "request.jwt.claims" = '{claims}';
{statement};
COMMIT;"""
    proc = subprocess.run(['docker', 'exec', '-i', CONTAINER, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-U', 'postgres', '-d', DATABASE], input=statement, capture_output=True, text=True)
    if deny:
        assert proc.returncode and re.search(r'ERROR:\s+(?:42501|P000[12]|22023|23514|40001):', proc.stderr), (statement, proc.stdout, proc.stderr)
        return proc.stderr.splitlines()[0]
    assert proc.returncode == 0, (statement, proc.stderr)
    return proc.stdout.strip()


def rpc(actor, action, deny=False, **payload):
    encoded = json.dumps(payload).replace("'", "''")
    result = sql(f"SELECT public.player_ideas('{action}', '{encoded}'::jsonb)", actor, deny)
    return result if deny else json.loads(result or 'null')


def check(label, condition):
    assert condition, label
    checks.append(label)
    print(f'PASS {label}', flush=True)


def one(actor, title):
    return next(row for row in rpc(actor, 'mine') if row['title'] == title)


def fresh(actor, title, public_name=False):
    payload = dict(request_id=str(uuid5(NAMESPACE_URL, actor + title)), title=title,
                   explanation='Synthetic explanation for this test idea.', category='training',
                   public_name=public_name)
    if public_name:
        payload['expected_handle'] = rpc(actor, 'gate')['handle']
    rpc(actor, 'submit', **payload)
    return one(actor, title)


def moderate(row, decision, **payload):
    return rpc(ADMIN, 'moderate', id=row['id'], version=row['version'], decision=decision, **payload)


def latest(actor, idea_id):
    return next(row for row in rpc(actor, 'mine') if row['id'] == idea_id)


def count(actor=None):
    condition = f" WHERE user_id='{actor}'" if actor else ''
    return int(sql(f'SELECT count(*) FROM public.notifications{condition}'))


check('historical rows did not generate inbox content', count() == 0)
ineligible_idea = dict(request_id='aaaaaaaa-0000-4000-8000-000000000004',
                       title='Hidden draft', explanation='Synthetic fixture.', category='training')
check('beta is off by default', not rpc(AUTHOR, 'gate')['eligible'])
rpc(AUTHOR, 'submit', deny=True, **ineligible_idea)
sql('INSERT INTO community_ideas.settings(enabled) VALUES(true) ON CONFLICT(singleton) DO UPDATE SET enabled=true')
check('eligible beta manager', rpc(AUTHOR, 'gate')['eligible'])
sql(f"UPDATE public.teams SET retired_at='2026-12-02T12:00:00Z' WHERE user_id='{AUTHOR}'")
retired = rpc(AUTHOR, 'gate')
check('retired team cannot confer beta eligibility or provide a public handle',
      not retired['eligible'] and retired['handle'] is None)
rpc(AUTHOR, 'submit', deny=True, **ineligible_idea)
check('retired manager cannot write a submission', not rpc(AUTHOR, 'mine'))
sql(f"UPDATE public.teams SET retired_at=NULL WHERE user_id='{AUTHOR}'")
check('ordinary manager stays gated', not rpc(ORDINARY, 'gate')['eligible'])
rpc(ORDINARY, 'submit', deny=True, **ineligible_idea)
check('anon has execute only on the narrow public projection',
      sql("SELECT has_function_privilege('anon','public.player_ideas_public()','EXECUTE') AND NOT has_function_privilege('anon','public.player_ideas(text,jsonb)','EXECUTE')")=='t')
rpc('anonymous', 'public', deny=True)
rpc('anonymous', 'mine', deny=True)
for table in ('roadmap_delivery_receipts','community_ideas.settings'):
    path = table if '.' in table else 'public.' + table
    sql(f'SELECT * FROM {path}', FOLLOWER, deny=True)
check('player has no raw settings or receipt access', True)
rpc(FOLLOWER, 'review', deny=True)
rpc(AUTHOR, 'submit', deny=True, title='Missing request identifier',
    explanation='Synthetic', category='training')
submission = dict(request_id='aaaaaaaa-0000-4000-8000-000000000001', title='Synthetic pacing chart', explanation='Synthetic explanation for this test idea.', category='training')
rpc(AUTHOR,'submit',**submission)
rpc(AUTHOR,'submit',**submission)
row = one(AUTHOR,submission['title'])
rpc(AUTHOR, 'submit', deny=True, **dict(submission, title='Different contents'))
check('submit replay creates one private idea', len(rpc(AUTHOR,'mine'))==1)
rpc(ADMIN,'moderate',deny=True,id=row['id'],version=row['version'],decision='correct',title='Completely unrelated',explanation=row['explanation'],category='training')
moderate(row,'correct',title=row['title'],explanation=row['explanation'],category='tactics')
row = latest(AUTHOR,row['id'])
rpc(AUTHOR, 'submit', **submission)
check('original request replays after editorial correction without reverting it',
      len(rpc(AUTHOR, 'mine'))==1 and latest(AUTHOR, row['id'])['category']=='tactics')
rpc(ADMIN, 'moderate', deny=True, id=row['id'], version=row['version'], decision='correct',
    title=row['title'].upper(), explanation=row['explanation'], category=row['category'])
check('editorial category correction stays private', row['category']=='tactics' and count(AUTHOR)==0)
check('draft title absent from raw public items', sql("SELECT count(*) FROM public.roadmap_items WHERE title_en='Synthetic pacing chart'",'anonymous')=='0')
check('submitted privately', row['status'] == 'received' and not rpc(FOLLOWER, 'mine') and not rpc(AUTHOR, 'public'))
rpc(FOLLOWER, 'moderate', deny=True, id=row['id'], version=row['version'], decision='voting')
moderate(row, 'propose', title='Revised pacing chart', explanation='Compare pacing after each stage.', category='training')
pending = latest(AUTHOR, row['id'])
rpc(FOLLOWER, 'approve_revision', deny=True, id=row['id'], version=pending['version'])
rpc(AUTHOR, 'approve_revision', deny=True, id=row['id'], version=row['version'])
rpc(ADMIN, 'moderate', deny=True, id=row['id'], version=pending['version'], decision='voting')
check('material change is locked by author and exact version', count(AUTHOR) == 1 and not rpc(AUTHOR, 'public'))
rpc(AUTHOR, 'approve_revision', id=row['id'], version=pending['version'])
row = latest(AUTHOR, row['id'])
check('author accepts revised title', row['title'] == 'Revised pacing chart')

# Fail the real transaction after the receipt claim to check rollback and retry.
sql("""CREATE FUNCTION public.fixture_inbox_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic inbox failure'; END $$;
CREATE TRIGGER fixture_inbox_failure BEFORE INSERT ON public.notifications FOR EACH ROW EXECUTE FUNCTION public.fixture_inbox_failure()""")
failure = rpc(ADMIN, 'moderate', deny=True, id=row['id'], version=row['version'], decision='voting')
check('injected inbox failure fired', 'synthetic inbox failure' in failure)
check('failed publication rolled back', not rpc(AUTHOR, 'public') and count(AUTHOR) == 1)
sql('DROP TRIGGER fixture_inbox_failure ON public.notifications')
def publish_once(_):
    try:
        moderate(row, 'voting')
        return 'applied'
    except AssertionError as failure:
        return str(failure)


with ThreadPoolExecutor(max_workers=2) as pool:
    results = list(pool.map(publish_once, range(2)))
check('concurrent same-version publication serializes', results.count('applied')==1 and 'ERROR:' in next(r for r in results if r!='applied'))
row = latest(AUTHOR, row['id'])
item = row['item_id']
check('retry publishes once and sends one voting message', len(rpc(AUTHOR, 'public')) == 1 and count(AUTHOR) == 2)
sql(f"UPDATE public.roadmap_items SET title_en='Unapproved replacement' WHERE id='{item}'", ADMIN, deny=True)
sql(f"UPDATE public.roadmap_items SET status='shipped' WHERE id='{item}'", ADMIN, deny=True)
check('raw Growth writes cannot bypass moderation or confirm LIVE', count(AUTHOR)==2 and latest(AUTHOR,row['id'])['status']=='voting')
public = rpc(AUTHOR, 'public')[0]
check('anonymous projection matches approved opt-out card',
      json.loads(sql('SELECT public.player_ideas_public()', 'anonymous'))==[public])
check('allowlisted public projection and opt-out', set(public) <= {'item_id','title','explanation','category','submitted_at','handle'} and not public.get('handle') and AUTHOR not in json.dumps(public))
check('no automatic votes or follows', not rpc(AUTHOR, 'follows') and sql('SELECT count(*) FROM public.roadmap_votes') == '0')
check('existing sweep excludes new canonical card', sql(f"SELECT delivery_notified_at IS NOT NULL FROM public.roadmap_items WHERE id='{item}'") == 't')

duplicate = fresh(FOLLOWER, 'Similar pacing chart')
moderate(duplicate, 'duplicate', item_id=item, reason='The pacing chart already covers this request.')
duplicate = latest(FOLLOWER, duplicate['id'])
check('duplicate and reason remain private without following or notifying', duplicate['status']=='duplicate' and bool(duplicate['reason']) and count(FOLLOWER)==0 and not rpc(FOLLOWER,'follows'))
rejected = fresh(FOLLOWER, 'Another synthetic idea')
moderate(rejected, 'not_selected', reason='Outside the current roadmap.')
check('private rejection reason without inbox content', bool(latest(FOLLOWER,rejected['id'])['reason']) and count(FOLLOWER)==0)
rpc(FOLLOWER, 'follow', item_id=item)
rpc(FOLLOWER, 'follow', item_id=item)
check('voluntary follow idempotent, without historical delivery', rpc(FOLLOWER,'follows')==[item] and count(FOLLOWER)==0)
rpc(AUTHOR, 'follow', item_id=item)
rpc(ADMIN, 'moderate', deny=True, id=row['id'], version=row['version'], decision='planned')
sql("INSERT INTO public.app_config(key,value) VALUES ('fixture_ideas_rollout',to_jsonb('off'::text))")
moderate(row,'planned',issue=55123,date='2027-01-04',flag_key='fixture_ideas_rollout')
row=latest(AUTHOR,row['id'])
check('plan recorded on existing canonical card', sql(f"SELECT issue_ref = 55123 AND horizon = '2027-01-04' AND status='planned' FROM public.roadmap_items WHERE id='{item}'")=='t')
check('genuine plan issue/date; author also following receives once', row['status']=='planned' and count(AUTHOR)==3 and count(FOLLOWER)==1)
rpc(FOLLOWER,'unfollow',item_id=item)
check('unsubscribe', not rpc(FOLLOWER,'follows'))
for actor,score in [(AUTHOR,6),(ORDINARY,5),(FOLLOWER,2)]:
    sql(f"INSERT INTO public.roadmap_votes(user_id,item_id,idea_score,importance_score) VALUES ('{actor}','{item}',{score},{score})",actor)
check('cross-account raw vote access is scoped', sql(f"SELECT count(*) FROM public.roadmap_votes WHERE item_id='{item}'", FOLLOWER)=='1')
# A beta deployment is real evidence of beta availability only.
sql("UPDATE public.app_config SET value=to_jsonb('beta'::text) WHERE key='fixture_ideas_rollout'")
before = count()
rpc(ADMIN, 'moderate', deny=True, id=row['id'], version=row['version'], decision='live', merged=True)
rpc(ADMIN, 'moderate', deny=True, id=row['id'], version=row['version'], decision='live', player_live=True)
check('beta does not complete or notify', count()==before and latest(AUTHOR,row['id'])['status']!='live')

# Complete only from explicit player-facing release evidence.
sql("UPDATE public.app_config SET value=to_jsonb('on'::text) WHERE key='fixture_ideas_rollout'")
check('flag availability alone does not announce completion', count()==before and sql(f"SELECT status!='shipped' FROM public.roadmap_items WHERE id='{item}'")=='t')
# Fail the last recipient so all earlier author/follower receipts and inbox rows
# must roll back as well. The legacy high-voter receipt is in the same transaction.
sql(f"""CREATE OR REPLACE FUNCTION public.fixture_inbox_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
IF NEW.user_id='{ORDINARY}' THEN RAISE EXCEPTION 'injected late LIVE failure'; END IF; RETURN NEW; END $$;
CREATE TRIGGER fixture_inbox_failure BEFORE INSERT ON public.notifications FOR EACH ROW EXECUTE FUNCTION public.fixture_inbox_failure()""")
failure = rpc(ADMIN,'moderate',deny=True,id=row['id'],version=row['version'],decision='live',player_live=True)
check('late LIVE failure rolls back all recipients and both receipt paths', 'injected late LIVE failure' in failure and count()==before and sql(f"SELECT count(*) FROM public.roadmap_delivery_receipts WHERE item_id='{item}'")=='0' and latest(AUTHOR,row['id'])['status']=='planned')
sql('DROP TRIGGER fixture_inbox_failure ON public.notifications')
moderate(row, 'live', player_live=True)
row = latest(AUTHOR, row['id'])
check('author and unrelated high voter receive one LIVE each', row['status']=='live' and count(AUTHOR)==4 and count(ORDINARY)==1)
check('unsubscribed low voter receives no LIVE', count(FOLLOWER)==1)
check('shared LIVE receipts for overlapping high voter, author and follower', sql(f"SELECT count(*) FROM public.roadmap_delivery_receipts WHERE item_id='{item}'")=='2')
check('legacy high voter has localized #7792 metadata', sql(f"SELECT metadata->>'messageCode' FROM public.notifications WHERE user_id='{ORDINARY}'") == 'notif.roadmapDelivered.message')
check('vote history remains intact', sql(f"SELECT count(*) FROM public.roadmap_votes WHERE item_id='{item}'")=='3')
rpc(ADMIN, 'moderate', deny=True, id=row['id'], version=row['version'], decision='live', player_live=True)
check('LIVE retry cannot deliver twice', count(AUTHOR)==4 and count(ORDINARY)==1)

# Approval checks have their own revision compared to the original submission.
rpc(FOLLOWER,'submit',deny=True,request_id='aaaaaaaa-0000-4000-8000-000000000030',title='Missing preview',explanation='Synthetic',category='club',public_name=True)
rpc(FOLLOWER,'submit',deny=True,request_id='aaaaaaaa-0000-4000-8000-000000000031',title='Stale name',explanation='Synthetic',category='club',public_name=True,expected_handle='Old public name')
check('stale opted-in handle requires another preview', all(r['title']!='Stale name' for r in rpc(FOLLOWER,'mine')))
attributed = fresh(FOLLOWER, 'Opted-in public handle', public_name=True)
moderate(attributed, 'voting')
named_item = latest(FOLLOWER,attributed['id'])['item_id']
named = next(card for card in rpc(AUTHOR,'public') if card['item_id'] == named_item)
check('only public team manager handle is disclosed with consent', named.get('handle') == 'PublicManager3' and 'SyntheticManager3' not in json.dumps(named))

revision = fresh(FOLLOWER,'Original version')
moderate(revision,'propose',title='First revision',explanation='First material request.',category='training')
first = latest(FOLLOWER,revision['id'])
moderate(first,'propose',title='Second revision',explanation='Second material request.',category='training')
second = latest(FOLLOWER,revision['id'])
rpc(FOLLOWER,'approve_revision', deny=True,id=first['id'],version=first['version'])
check('approving obsolete proposed text leaves new version pending', latest(FOLLOWER,revision['id'])['status']=='needs_author_approval')
rpc(FOLLOWER,'approve_revision',id=second['id'],version=second['version'])
check('author accepted exact second proposal',latest(FOLLOWER,revision['id'])['title']=='Second revision' and latest(FOLLOWER,revision['id'])['status']=='received')

rpc(AUTHOR,'follow',item_id=named_item)
sql('UPDATE community_ideas.settings SET enabled=false')
rpc(AUTHOR,'unfollow',item_id=named_item)
check('unenrollment still allows unsubscribe', named_item not in rpc(AUTHOR,'follows'))
print(f'{len(checks)} PG17 checks passed.')
