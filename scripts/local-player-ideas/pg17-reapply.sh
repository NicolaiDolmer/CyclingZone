#!/usr/bin/env bash
# Assert that applying the reviewed DDL again does not modify existing game or private rows.
set -euo pipefail
cd "$(dirname "$0")/../.."
container=cz-ideas-local-pg17
db=${1:?supply the tested synthetic fixture database name}
[[ "$db" =~ ^cz_ideas_[a-z0-9_]+$ && "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$container")" == none ]]
sql=(docker exec -i "$container" psql -XqAt -v ON_ERROR_STOP=1 -U postgres -d "$db")
# The workflow leaves its synthetic beta gate off. Seed one retry with recorded
# attempts so replay detects dropped, reset, or spuriously delivered queue work.
"${sql[@]}" <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS(SELECT FROM community_ideas.settings WHERE enabled=false) THEN
    RAISE EXCEPTION 'Run pg17-proof.py first: disabled gate required';
  END IF;
END $$;
INSERT INTO community_ideas.legacy_live_queue(item_id,user_id,title,message,metadata,attempts)
SELECT id,'00000000-0000-4000-8000-000000000004','Synthetic queued notice','Synthetic retry',
       '{"fixture":"reapply"}',2
FROM public.roadmap_items WHERE title_en='Historical fixture'
ON CONFLICT(item_id,user_id) DO NOTHING;
DO $$
BEGIN
  IF NOT EXISTS(SELECT FROM community_ideas.legacy_live_queue
                WHERE metadata->>'fixture'='reapply' AND attempts=2) THEN
    RAISE EXCEPTION 'Missing retry-queue fixture';
  END IF;
END $$;
SQL
snapshot() {
  "${sql[@]}" <<'SQL'
SELECT md5(jsonb_build_array(
 (SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM public.roadmap_items r),
 (SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM public.roadmap_votes r),
 (SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM public.notifications r),
 (SELECT jsonb_agg(to_jsonb(r) ORDER BY item_id,user_id) FROM public.roadmap_delivery_receipts r),
 (SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM community_ideas.ideas r),
 (SELECT jsonb_agg(to_jsonb(r) ORDER BY item_id,user_id) FROM community_ideas.follows r),
 (SELECT jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)) FROM community_ideas.receipts r),
 (SELECT jsonb_agg(to_jsonb(r) ORDER BY item_id) FROM community_ideas.legacy_milestones r),
 (SELECT jsonb_agg(to_jsonb(r) ORDER BY singleton) FROM community_ideas.settings r),
 (SELECT jsonb_agg(to_jsonb(r) ORDER BY item_id,user_id) FROM community_ideas.legacy_live_queue r)
)::text);
SQL
}
before=$(snapshot)
for proposal in player-ideas player-ideas-legacy-follow; do
  "${sql[@]}" < "database/proposals/$proposal.sql"
done
after=$(snapshot)
[[ -n "$before" && "$before" == "$after" ]]
echo "PASS reapply preserves canonical and historical cards, votes, inbox, private submissions, follows, receipts, disabled beta setting and pending retry queue ($after)"
