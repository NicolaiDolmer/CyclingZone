#!/usr/bin/env bash
# Run only against our network-isolated synthetic fixture container.
set -euo pipefail
cd "$(dirname "$0")/../.."
container=cz-ideas-local-pg17
db=${1:?supply a new cz_ideas_ fixture database name}
[[ "$db" =~ ^cz_ideas_[a-z0-9_]+$ && "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$container")" == none ]]
run=(docker exec -i "$container" psql -Xq -v ON_ERROR_STOP=1 -U postgres)
"${run[@]}" -d postgres <<EOF_ROLE
SELECT 'CREATE ROLE ' || quote_ident(r) FROM unnest(ARRAY['anon','authenticated','service_role']) r WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname=r) \gexec
CREATE DATABASE $db;
EOF_ROLE
sql=("${run[@]}" -d "$db")
"${sql[@]}" <<'DDL'
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid primary key);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role',current_user::text) $$;
GRANT USAGE ON SCHEMA auth TO authenticated, anon, service_role;
DDL
"${sql[@]}" < database/schema.sql
"${sql[@]}" <<'DDL'
CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$ SELECT EXISTS(SELECT FROM public.users WHERE id=auth.uid() AND role='admin') $$;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;
DDL
for migration in 2026-05-16-app-config 2026-05-26-backend-message-codes 2026-06-11-roadmap-items-votes 2026-06-13-beta-access 2026-06-20-roadmap-shipped-history 2026-09-04-4753-team-retired-at 2026-09-07-3457-roadmap-anon-read; do
  "${sql[@]}" < "database/$migration.sql"
done
"${sql[@]}" <<'DDL'
GRANT ALL ON public.roadmap_items,public.roadmap_votes,public.roadmap_item_scores TO authenticated, anon;
GRANT SELECT ON public.app_config,public.notifications TO authenticated;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated;
DDL
for migration in 2026-10-05-5387-roadmap-hub 2026-10-06-6221-roadmap-service-rpcs 2026-10-15-6693-roadmap-sync-owner-gate 2026-11-04-7666-roadmap-horizons 2026-11-06-7788-roadmap-dont-know 2026-11-07-7789-roadmap-item-category 2026-11-07-7792-roadmap-delivered-notification-type 2026-11-07-7792-roadmap-delivered-receipts 2026-11-08-7895-roadmap-saesonnumre 2026-11-23-8584-roadmap-model 2026-12-01-8719-roadmap-kategorier; do
  "${sql[@]}" < "database/$migration.sql"
done
"${sql[@]}" <<'DDL'
INSERT INTO auth.users SELECT ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid FROM generate_series(1,4) i;
INSERT INTO public.users(id,email,username,role,is_beta_tester) SELECT id,'fixture'||right(id::text,1)||'@example.invalid','SyntheticManager'||right(id::text,1),CASE WHEN right(id::text,1)='1' THEN 'admin' ELSE 'manager' END,right(id::text,1) IN ('2','3') FROM auth.users;
INSERT INTO public.teams(user_id,name,manager_name) SELECT id,'Synthetic team '||right(id::text,1),'PublicManager'||right(id::text,1) FROM public.users;
INSERT INTO public.roadmap_items(engine,title_en,title_da,approved,status) VALUES('club','Historical fixture','Historical fixture',true,'shipped');
SELECT current_setting('server_version') AS pg_version,(SELECT count(*) FROM public.roadmap_items) AS historical_cards,(SELECT count(*) FROM public.roadmap_votes) AS votes,(SELECT count(*) FROM public.notifications) AS messages,to_regprocedure('public.player_ideas(text,jsonb)') AS baseline_rpc;
SELECT tgname FROM pg_trigger WHERE tgrelid='public.roadmap_items'::regclass AND NOT tgisinternal ORDER BY tgname;
SELECT has_table_privilege('authenticated','public.roadmap_delivery_receipts','SELECT') AS player_receipt_read, has_table_privilege('authenticated','public.roadmap_delivery_receipts','INSERT') AS player_receipt_write;
EXPLAIN (ANALYZE, BUFFERS) SELECT id,title_en FROM public.roadmap_items WHERE approved AND category IS DISTINCT FROM 'growth';
DDL
